// Pure ES5 backup Google VOT player: YouTube captions + Google Translate + Microsoft Edge Neural TTS.

import { lunaAsk, Refusal } from '../core/luna.js';
import { base64ToBytes } from './crypto.js';
import {
    CaptionTrackRef,
    fetchTranscriptForVideo,
    GoogleSegment,
    translateBatchGoogle
} from './google-transcript.js';
import { hasVotService } from './protocol.js';

var BATCH_SIZE = 12;
var MAX_CACHE = 12;
var SYNC_MS = 200;
var PREFETCH_AHEAD = 2;

export interface GoogleStartOpts {
    videoId: string;
    captions: CaptionTrackRef[];
    targetLang: string;
    audioLang: string;
    voice: string;
    video?: HTMLVideoElement | null;
    getPosition(): number;
    getRate(): number;
    isPaused(): boolean;
    isBusy(): boolean;
    onStatus?: (stage: 'loading' | 'translating') => void;
    onPlaybackStart?: () => void;
}

export function requestEdgeTts(text: string, voice: string, lang: string): Promise<Uint8Array> {
    if (!hasVotService()) {
        return Promise.reject(new Error('VOT service unavailable'));
    }
    return lunaAsk('luna://org.bolli.youtube.vot/edgeTts', {
        text: text,
        voice: voice,
        lang: lang
    }, 20000).then(function (reply) {
        var b64 = typeof reply.audioBase64 === 'string' ? reply.audioBase64 : '';
        if (!b64) {
            throw new Error('Empty Edge TTS audio');
        }
        return base64ToBytes(b64);
    }, function (err) {
        var msg = (err && (err as Refusal).said) || (err && err.message) || 'edgeTts failed';
        throw new Error(msg);
    });
}

function decodeAudio(ctx: AudioContext, bytes: Uint8Array): Promise<AudioBuffer> {
    var ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return new Promise<AudioBuffer>(function (resolve, reject) {
        var settled = false;
        try {
            var maybe = ctx.decodeAudioData(ab, function (buf) {
                if (!settled) { settled = true; resolve(buf); }
            }, function (err) {
                if (!settled) { settled = true; reject(err || new Error('decode failed')); }
            });
            if (maybe && typeof (maybe as Promise<AudioBuffer>).then === 'function') {
                (maybe as Promise<AudioBuffer>).then(function (buf) {
                    if (!settled) { settled = true; resolve(buf); }
                }, function (err) {
                    if (!settled) { settled = true; reject(err || new Error('decode failed')); }
                });
            }
        } catch (e) {
            if (!settled) { settled = true; reject(e); }
        }
    });
}

function findSegmentAt(segments: GoogleSegment[], posSec: number): number {
    for (var i = 0; i < segments.length; i++) {
        if (posSec >= segments[i].startSec && posSec < segments[i].endSec) {
            return i;
        }
        if (segments[i].startSec > posSec) {
            return i;
        }
    }
    return -1;
}

export class GoogleVotPlayer {
    private ctx: AudioContext | null = null;
    private source: AudioBufferSourceNode | null = null;
    private gen = 0;
    private syncTimer = 0;
    private opts: GoogleStartOpts | null = null;
    private segments: GoogleSegment[] = [];
    private batchDone: { [batchIdx: number]: boolean } = {};
    private batchInFlight: { [batchIdx: number]: Promise<void> | undefined } = {};
    private bufCache: { [idx: number]: AudioBuffer } = {};
    private bufOrder: number[] = [];
    private synthInFlight: { [idx: number]: Promise<AudioBuffer | null> | undefined } = {};
    private activeIdx = -1;
    private lastSpokenIdx = -1;
    private lastError = '';
    private started = false;
    private bgRunning = false;
    private videoListeners: { target: HTMLVideoElement; ev: string; fn: () => void }[] = [];

    private ensureContext(): AudioContext {
        if (!this.ctx) {
            var win = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
            var Ctor = win.AudioContext || win.webkitAudioContext;
            if (!Ctor) {
                throw new Error('Web Audio API unsupported');
            }
            this.ctx = new Ctor();
        }
        if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') {
            try { this.ctx.resume(); } catch (e) { /* ignore */ }
        }
        return this.ctx;
    }

    private stopSource(): void {
        if (this.source) {
            var old = this.source;
            this.source = null;
            this.activeIdx = -1;
            try { old.onended = null; } catch (e) { /* ignore */ }
            try { old.stop(0); } catch (e) { /* ignore */ }
            try { old.disconnect(); } catch (e) { /* ignore */ }
        }
    }

    private bindVideo(video: HTMLVideoElement | null): void {
        this.unbindVideo();
        if (!video) { return; }
        var self = this;
        var add = function (ev: string, fn: () => void): void {
            video.addEventListener(ev, fn);
            self.videoListeners.push({ target: video, ev: ev, fn: fn });
        };
        var onPause = function (): void { self.stopSource(); };
        var onSeek = function (): void {
            self.stopSource();
            self.lastSpokenIdx = -1;
            self.tick();
        };
        var onTick = function (): void { self.tick(); };
        add('pause', onPause);
        add('waiting', onPause);
        add('ended', onPause);
        add('seeking', onSeek);
        add('seeked', onSeek);
        add('playing', onTick);
        add('ratechange', onTick);
    }

    private unbindVideo(): void {
        while (this.videoListeners.length > 0) {
            var item = this.videoListeners.pop()!;
            try { item.target.removeEventListener(item.ev, item.fn); } catch (e) { /* ignore */ }
        }
    }

    private putCache(idx: number, buf: AudioBuffer): void {
        if (!this.bufCache[idx]) {
            this.bufOrder.push(idx);
        }
        this.bufCache[idx] = buf;
        while (this.bufOrder.length > MAX_CACHE) {
            var oldest = this.bufOrder.shift();
            if (oldest !== undefined && oldest !== this.activeIdx) {
                delete this.bufCache[oldest];
            }
        }
    }

    private ensureBatchTranslated(batchIdx: number, myGen: number): Promise<void> {
        var self = this;
        var opts = this.opts;
        if (!opts || this.gen !== myGen || batchIdx < 0) {
            return Promise.resolve();
        }
        var start = batchIdx * BATCH_SIZE;
        if (start >= this.segments.length || this.batchDone[batchIdx]) {
            return Promise.resolve();
        }
        var existingBatch = this.batchInFlight[batchIdx];
        if (existingBatch) {
            return existingBatch;
        }
        var end = Math.min(this.segments.length, start + BATCH_SIZE);
        var texts: string[] = [];
        for (var i = start; i < end; i++) {
            texts.push(this.segments[i].origText);
        }
        var p = translateBatchGoogle(texts, opts.targetLang).then(function (lines) {
            delete self.batchInFlight[batchIdx];
            if (self.gen !== myGen) { return; }
            for (var k = 0; k < end - start; k++) {
                var seg = self.segments[start + k];
                seg.text = lines[k] || seg.origText;
                seg.translated = true;
            }
            self.batchDone[batchIdx] = true;
        }, function () {
            delete self.batchInFlight[batchIdx];
            if (self.gen !== myGen) { return; }
            for (var k = 0; k < end - start; k++) {
                self.segments[start + k].translated = true;
            }
            self.batchDone[batchIdx] = true;
        });
        this.batchInFlight[batchIdx] = p;
        return p;
    }

    private pumpBackgroundTranslations(myGen: number): void {
        if (this.bgRunning || this.gen !== myGen || !this.opts) { return; }
        var total = Math.ceil(this.segments.length / BATCH_SIZE);
        var curPos = this.opts.getPosition();
        var curSeg = findSegmentAt(this.segments, curPos);
        var curBatch = curSeg >= 0 ? Math.floor(curSeg / BATCH_SIZE) : 0;
        var nextBatch = -1;
        var b: number;
        for (b = curBatch; b < total; b++) {
            if (!this.batchDone[b]) { nextBatch = b; break; }
        }
        if (nextBatch < 0) {
            for (b = curBatch - 1; b >= 0; b--) {
                if (!this.batchDone[b]) { nextBatch = b; break; }
            }
        }
        if (nextBatch < 0) { return; }
        var self = this;
        this.bgRunning = true;
        this.ensureBatchTranslated(nextBatch, myGen).then(function () {
            self.bgRunning = false;
            if (self.gen === myGen) {
                self.pumpBackgroundTranslations(myGen);
            }
        }, function () {
            self.bgRunning = false;
        });
    }

    private ensureSegmentAudio(idx: number, myGen: number): Promise<AudioBuffer | null> {
        var self = this;
        var opts = this.opts;
        if (!opts || this.gen !== myGen || idx < 0 || idx >= this.segments.length) {
            return Promise.resolve(null);
        }
        if (this.bufCache[idx]) {
            return Promise.resolve(this.bufCache[idx]);
        }
        var existingSynth = this.synthInFlight[idx];
        if (existingSynth) {
            return existingSynth;
        }
        var seg = this.segments[idx];
        if (!seg.translated) {
            var batchIdx = Math.floor(idx / BATCH_SIZE);
            return this.ensureBatchTranslated(batchIdx, myGen).then(function () {
                return self.ensureSegmentAudio(idx, myGen);
            });
        }
        var text = String(seg.text || '').replace(/^\s+|\s+$/g, '');
        if (!text) {
            return Promise.resolve(null);
        }
        var voiceParts = opts.voice.split('-');
        var voiceLang = voiceParts.length >= 2 ? (voiceParts[0] + '-' + voiceParts[1]) : 'ru-RU';
        var p = requestEdgeTts(text, opts.voice, voiceLang).then(function (bytes) {
            if (self.gen !== myGen) { return null; }
            var ctx = self.ensureContext();
            return decodeAudio(ctx, bytes);
        }).then(function (buf) {
            delete self.synthInFlight[idx];
            if (!buf || self.gen !== myGen) { return null; }
            self.lastError = '';
            self.putCache(idx, buf);
            return buf;
        }, function (err) {
            delete self.synthInFlight[idx];
            self.lastError = err && err.message ? String(err.message) : 'edgeTts failed';
            return null;
        });
        this.synthInFlight[idx] = p;
        return p;
    }

    private playBuffer(idx: number, buf: AudioBuffer, posSec: number): void {
        var opts = this.opts;
        if (!opts) { return; }
        var seg = this.segments[idx];
        var ctx = this.ensureContext();
        var availSec = Math.max(0.25, seg.endSec - posSec);
        var fitRate = Math.max(1.0, Math.min(1.45, buf.duration / availSec));
        var vidRate = Math.max(0.5, Math.min(2.0, opts.getRate() || 1));
        var offsetSec = Math.max(0, (posSec - seg.startSec) * fitRate);
        if (offsetSec >= buf.duration - 0.08) {
            this.lastSpokenIdx = idx;
            return;
        }
        this.stopSource();
        var src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = fitRate * vidRate;
        src.connect(ctx.destination);
        var self = this;
        src.onended = function () {
            if (self.source === src) {
                self.source = null;
                self.activeIdx = -1;
            }
        };
        this.source = src;
        this.activeIdx = idx;
        this.lastSpokenIdx = idx;
        try {
            src.start(0, offsetSec);
            if (opts.onPlaybackStart) {
                opts.onPlaybackStart();
            }
        } catch (e) {
            this.stopSource();
        }
    }

    private tick(): void {
        var opts = this.opts;
        if (!this.started || !opts || !this.segments.length) { return; }
        if (opts.isPaused() || opts.isBusy()) {
            this.stopSource();
            return;
        }
        var myGen = this.gen;
        var pos = opts.getPosition();
        var idx = findSegmentAt(this.segments, pos);
        if (idx < 0) { return; }

        for (var k = 0; k <= PREFETCH_AHEAD; k++) {
            if (idx + k < this.segments.length) {
                this.ensureSegmentAudio(idx + k, myGen);
            }
        }
        this.pumpBackgroundTranslations(myGen);

        var seg = this.segments[idx];
        if (pos >= seg.startSec && pos < seg.endSec && idx !== this.lastSpokenIdx && this.activeIdx !== idx) {
            var cached = this.bufCache[idx];
            if (cached) {
                this.playBuffer(idx, cached, pos);
            }
        }
    }

    start(opts: GoogleStartOpts): Promise<void> {
        this.stop();
        var self = this;
        var myGen = ++this.gen;
        this.opts = opts;
        if (opts.onStatus) { opts.onStatus('loading'); }
        this.ensureContext();
        return fetchTranscriptForVideo(opts.videoId, opts.captions, opts.targetLang, opts.audioLang).then(function (res) {
            if (self.gen !== myGen) { throw new Error('aborted'); }
            if (!res.segments.length) {
                throw new Error('no_captions');
            }
            self.segments = res.segments;
            var totalBatches = Math.ceil(res.segments.length / BATCH_SIZE);
            if (!res.needsTranslation) {
                for (var b = 0; b < totalBatches; b++) {
                    self.batchDone[b] = true;
                }
            }
            var pos = opts.getPosition();
            var idx = Math.max(0, findSegmentAt(self.segments, pos));
            var firstBatch = Math.floor(idx / BATCH_SIZE);
            if (res.needsTranslation) {
                if (opts.onStatus) { opts.onStatus('translating'); }
                return self.ensureBatchTranslated(firstBatch, myGen).then(function () { return idx; });
            }
            return idx;
        }).then(function (idx) {
            if (self.gen !== myGen) { throw new Error('aborted'); }
            self.pumpBackgroundTranslations(myGen);
            return self.ensureSegmentAudio(idx, myGen).then(function (buf) {
                if (self.gen !== myGen) { throw new Error('aborted'); }
                if (!buf && self.lastError) {
                    throw new Error(self.lastError);
                }
                self.started = true;
                self.bindVideo(opts.video || null);
                if (idx + 1 < self.segments.length) {
                    self.ensureSegmentAudio(idx + 1, myGen);
                }
                self.syncTimer = setInterval(function () { self.tick(); }, SYNC_MS) as unknown as number;
                self.tick();
            });
        });
    }

    stop(): void {
        this.gen++;
        this.started = false;
        this.bgRunning = false;
        this.opts = null;
        if (this.syncTimer) {
            clearInterval(this.syncTimer);
            this.syncTimer = 0;
        }
        this.unbindVideo();
        this.stopSource();
        this.segments = [];
        this.batchDone = {};
        this.batchInFlight = {};
        this.bufCache = {};
        this.bufOrder = [];
        this.synthInFlight = {};
        this.lastSpokenIdx = -1;
        this.lastError = '';
    }
}
