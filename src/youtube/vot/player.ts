// Pure ES5 chunked MP3 Web Audio player for Yandex VOT with frame-aligned Range streaming.

import { xhrBinary } from './protocol.js';

var FIRST_CHUNK_BYTES = 131072; // ~8s at 128 kbps for instant start
var CHUNK_BYTES = 262144; // ~16.4s at 128 kbps
var PREFETCH_AHEAD_SEC = 7;
var SYNC_INTERVAL_MS = 500;
var DRIFT_THRESHOLD_S = 1.5;
var DEFAULT_BYTE_RATE = 16000;

var BR_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
var BR_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
var SR_V1 = [44100, 48000, 32000];
var SR_V2 = [22050, 24000, 16000];
var SR_V25 = [11025, 12000, 8000];

export interface VotPlaybackHooks {
    video?: HTMLVideoElement | null;
    getPosition(): number;
    getRate(): number;
    isPaused(): boolean;
    isBusy?: () => boolean;
    onEnded?: () => void;
    onPlaybackStart?: () => void;
}

interface AudioChunk {
    startSec: number;
    endSec: number;
    byteStart: number;
    byteEnd: number;
    eof: boolean;
    buffer: AudioBuffer;
    duration: number;
}

interface RangeResult {
    status: number;
    bytes: Uint8Array;
    totalBytes: number;
    eof: boolean;
}

export function parseMp3Frame(buf: Uint8Array, pos: number): { len: number; br: number; sr: number } | null {
    if (pos < 0 || pos + 4 > buf.length) {
        return null;
    }
    if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) {
        return null;
    }
    var ver = (buf[pos + 1] >> 3) & 3;
    var layer = (buf[pos + 1] >> 1) & 3;
    var brIdx = (buf[pos + 2] >> 4) & 15;
    var srIdx = (buf[pos + 2] >> 2) & 3;
    var pad = (buf[pos + 2] >> 1) & 1;
    if (ver === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) {
        return null;
    }
    var br = ver === 3 ? BR_V1[brIdx] : BR_V2[brIdx];
    var sr = ver === 3 ? SR_V1[srIdx] : (ver === 2 ? SR_V2[srIdx] : SR_V25[srIdx]);
    var len = Math.floor(((ver === 3 ? 144000 : 72000) * br) / sr) + pad;
    if (len < 24) {
        return null;
    }
    return { len: len, br: br, sr: sr };
}

export function findMp3Sync(buf: Uint8Array, from: number): { pos: number; br: number; sr: number; len: number } | null {
    var start = from > 0 ? from : 0;
    for (var i = start; i <= buf.length - 8; i++) {
        var f1 = parseMp3Frame(buf, i);
        if (!f1) {
            continue;
        }
        var f2 = parseMp3Frame(buf, i + f1.len);
        if (f2) {
            return { pos: i, br: f1.br, sr: f1.sr, len: f1.len };
        }
    }
    return null;
}

export function walkMp3Frames(buf: Uint8Array, startPos: number): { end: number; frames: number } {
    var pos = startPos > 0 ? startPos : 0;
    var frames = 0;
    while (pos + 4 <= buf.length) {
        var f = parseMp3Frame(buf, pos);
        if (!f || pos + f.len > buf.length) {
            break;
        }
        pos += f.len;
        frames++;
    }
    return { end: pos, frames: frames };
}

export function hasXingTag(buf: Uint8Array, framePos: number, frameLen: number): boolean {
    var end = Math.min(buf.length, framePos + frameLen) - 4;
    for (var i = Math.max(0, framePos); i <= end; i++) {
        var b0 = buf[i];
        if ((b0 === 0x58 && buf[i + 1] === 0x69 && buf[i + 2] === 0x6e && buf[i + 3] === 0x67) ||
            (b0 === 0x49 && buf[i + 1] === 0x6e && buf[i + 2] === 0x66 && buf[i + 3] === 0x6f)) {
            return true;
        }
    }
    return false;
}

function id3TagSize(buf: Uint8Array): number {
    if (buf.length >= 10 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
        return 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f));
    }
    return 0;
}

function parseContentRange(hdr: string | null): { end: number; total: number } {
    if (!hdr) {
        return { end: -1, total: 0 };
    }
    var m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(hdr);
    if (!m) {
        return { end: -1, total: 0 };
    }
    return {
        end: Number(m[2]) || 0,
        total: m[3] === '*' ? 0 : (Number(m[3]) || 0)
    };
}

function xhrRange(url: string, startByte: number, endByte: number, timeoutMs: number): Promise<RangeResult> {
    var reqLen = Math.max(1, endByte - startByte + 1);
    return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = timeoutMs || 20000;
        xhr.setRequestHeader('Range', 'bytes=' + startByte + '-' + endByte);
        xhr.onload = function () {
            if (xhr.status === 416) {
                return resolve({ status: 416, bytes: new Uint8Array(0), totalBytes: 0, eof: true });
            }
            if (xhr.status < 200 || xhr.status >= 300) {
                return reject(new Error('VOT HTTP ' + xhr.status));
            }
            var ab = xhr.response as ArrayBuffer | null;
            var bytes = ab ? new Uint8Array(ab) : new Uint8Array(0);
            var crHdr = '';
            try { crHdr = xhr.getResponseHeader('Content-Range') || ''; } catch (e) { crHdr = ''; }
            var cr = parseContentRange(crHdr);
            var eof = xhr.status === 200 ||
                (cr.total > 0 && (cr.end >= cr.total - 1 || startByte + bytes.length >= cr.total)) ||
                bytes.length < reqLen;
            resolve({ status: xhr.status, bytes: bytes, totalBytes: cr.total, eof: eof });
        };
        xhr.onerror = function () { reject(new Error('VOT network error')); };
        xhr.ontimeout = function () { reject(new Error('VOT request timeout')); };
        xhr.send(null);
    });
}

export class VotAudioPlayer {
    private ctx: AudioContext | null = null;
    private source: AudioBufferSourceNode | null = null;
    private syncTimer = 0;
    private playing = false;
    private startOffset = 0;
    private startWallMs = 0;
    private currentRate = 1;
    private driftStrikes = 0;
    private lastPos = -1;
    private lastPosWallMs = 0;
    private loadGen = 0;
    private hooks: VotPlaybackHooks | null = null;
    private mp3Url = '';
    private mp3Duration = 0;
    private totalBytes = 0;
    private byteRate = DEFAULT_BYTE_RATE;
    private headerBytes = 0;
    private fullMode = false;
    private currentChunk: AudioChunk | null = null;
    private nextChunk: AudioChunk | null = null;
    private loadingChunk = false;
    private prefetching = false;
    private lastLoadByte = -1;
    private lastLoadAt = 0;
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

    private bindVideoEvents(video: HTMLVideoElement | null): void {
        this.unbindVideoEvents();
        if (!video) {
            return;
        }
        var self = this;
        var add = function (ev: string, fn: () => void): void {
            video.addEventListener(ev, fn);
            self.videoListeners.push({ target: video, ev: ev, fn: fn });
        };
        var onStop = function (): void {
            self.stopSource();
            self.driftStrikes = 0;
            self.lastPosWallMs = Date.now();
        };
        var onTick = function (): void {
            self.lastPosWallMs = Date.now();
            self.syncTick();
        };
        add('pause', onStop);
        add('waiting', onStop);
        add('seeking', onStop);
        add('ended', onStop);
        add('playing', onTick);
        add('seeked', onTick);
        add('ratechange', onTick);
    }

    private unbindVideoEvents(): void {
        while (this.videoListeners.length > 0) {
            var item = this.videoListeners.pop()!;
            try { item.target.removeEventListener(item.ev, item.fn); } catch (e) { /* ignore */ }
        }
    }

    private fetchAndDecodeChunk(reqStart: number, isHead: boolean, forcedStartSec: number, chunkBytes?: number): Promise<AudioChunk | null> {
        var self = this;
        var ctx = this.ensureContext();
        var myGen = this.loadGen;
        var span = chunkBytes || CHUNK_BYTES;
        var fetchRange = function (): Promise<RangeResult> {
            return xhrRange(self.mp3Url, reqStart, reqStart + span - 1, 20000).catch(function (err) {
                if (reqStart === 0 && !self.fullMode && err && /network|timeout/i.test(String(err.message || ''))) {
                    self.fullMode = true;
                    return xhrBinary('GET', self.mp3Url, null, undefined, 45000).then(function (fullBytes) {
                        return { status: 200, bytes: fullBytes, totalBytes: fullBytes.length, eof: true };
                    });
                }
                throw err;
            });
        };

        return fetchRange().then(function (res): Promise<AudioChunk | null> {
            if (myGen !== self.loadGen) {
                throw new Error('aborted');
            }
            if (res.status === 416 || !res.bytes.length) {
                if (reqStart === 0) {
                    throw new Error('Empty audio stream');
                }
                return Promise.resolve(null);
            }
            var bytes = res.bytes;
            var eof = res.eof;
            var sliceStart = 0;
            if (isHead) {
                var id3End = id3TagSize(bytes);
                var firstSync = findMp3Sync(bytes, id3End);
                sliceStart = firstSync ? firstSync.pos : id3End;
                if (firstSync && firstSync.br > 0) {
                    self.byteRate = (firstSync.br * 1000) / 8;
                }
                if (firstSync && hasXingTag(bytes, firstSync.pos, firstSync.len)) {
                    sliceStart = firstSync.pos + firstSync.len;
                }
                self.headerBytes = sliceStart;
            } else {
                var sync = findMp3Sync(bytes, 0);
                if (!sync) {
                    if (eof) {
                        return Promise.resolve(null);
                    }
                    throw new Error('MP3 sync not found');
                }
                sliceStart = sync.pos;
                if (sync.br > 0) {
                    self.byteRate = (sync.br * 1000) / 8;
                }
            }
            var walked = walkMp3Frames(bytes, sliceStart);
            var sliceEnd = walked.frames > 0 ? walked.end : bytes.length;
            if (sliceEnd <= sliceStart) {
                if (eof && reqStart > 0) {
                    return Promise.resolve(null);
                }
                throw new Error('Empty MP3 slice');
            }
            var sub = bytes.subarray(sliceStart, sliceEnd);
            var ab = sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength) as ArrayBuffer;
            return new Promise<AudioBuffer>(function (resolve, reject) {
                ctx.decodeAudioData(ab, function (decoded) {
                    resolve(decoded);
                }, function (err) {
                    reject(err || new Error('MP3 decode failed'));
                });
            }).then(function (decoded) {
                if (myGen !== self.loadGen) {
                    throw new Error('aborted');
                }
                if (res.totalBytes > 0) {
                    self.totalBytes = res.totalBytes;
                }
                if (res.status === 200) {
                    self.fullMode = true;
                }
                var dur = decoded.duration > 0 ? decoded.duration : 0;
                var byteStart = reqStart + sliceStart;
                var byteEnd = reqStart + sliceEnd;
                var effRate = (self.totalBytes > 0 && self.mp3Duration > 0)
                    ? ((self.totalBytes - self.headerBytes) / self.mp3Duration)
                    : self.byteRate;
                var safeRate = effRate > 0 ? effRate : self.byteRate;
                var startSec = forcedStartSec >= 0
                    ? forcedStartSec
                    : (reqStart === 0 ? 0 : Math.max(0, (byteStart - self.headerBytes) / safeRate));
                return {
                    startSec: startSec,
                    endSec: startSec + dur,
                    byteStart: byteStart,
                    byteEnd: byteEnd,
                    eof: eof,
                    buffer: decoded,
                    duration: dur
                };
            });
        });
    }

    loadAndStart(mp3Url: string, mp3Duration: number, hooks: VotPlaybackHooks): Promise<void> {
        var self = this;
        this.stop(true);
        var gen = ++this.loadGen;
        this.hooks = hooks;
        this.mp3Url = mp3Url;
        this.mp3Duration = mp3Duration > 0 ? mp3Duration : 0;
        this.totalBytes = 0;
        this.byteRate = DEFAULT_BYTE_RATE;
        this.headerBytes = 0;
        this.fullMode = false;
        this.lastLoadByte = -1;
        this.lastLoadAt = 0;
        this.lastPos = -1;
        this.lastPosWallMs = Date.now();
        this.ensureContext();
        this.bindVideoEvents(hooks.video || null);

        var initPos = Math.max(0, Number(hooks.getPosition()) || 0);
        var reqStart = initPos <= 1 ? 0 : Math.max(0, Math.floor(initPos * this.byteRate) - 8192);
        return this.fetchAndDecodeChunk(reqStart, reqStart === 0, -1, FIRST_CHUNK_BYTES).then(function (chunk) {
            if (gen !== self.loadGen) {
                throw new Error('aborted');
            }
            if (!chunk) {
                throw new Error('Empty audio stream');
            }
            self.currentChunk = chunk;
            self.nextChunk = null;
            self.lastPos = -1;
            self.lastPosWallMs = Date.now();
            self.startSyncTimer();
        });
    }

    private loadChunkAt(posSec: number): void {
        if (this.loadingChunk || !this.mp3Url) {
            return;
        }
        if (this.mp3Duration > 0 && posSec >= this.mp3Duration - 0.1) {
            return;
        }
        var effRate = (this.totalBytes > 0 && this.mp3Duration > 0)
            ? ((this.totalBytes - this.headerBytes) / this.mp3Duration)
            : this.byteRate;
        var safeRate = effRate > 0 ? effRate : this.byteRate;
        var reqStart = posSec <= 1 ? 0 : Math.max(0, this.headerBytes + Math.floor(posSec * safeRate) - 8192);
        var now = Date.now();
        if (reqStart === this.lastLoadByte && now - this.lastLoadAt < 2000) {
            return;
        }
        this.lastLoadByte = reqStart;
        this.lastLoadAt = now;
        var self = this;
        var myGen = this.loadGen;
        this.loadingChunk = true;
        this.nextChunk = null;
        this.fetchAndDecodeChunk(reqStart, reqStart === 0, -1).then(function (chunk) {
            self.loadingChunk = false;
            if (myGen !== self.loadGen) {
                return;
            }
            if (chunk) {
                self.currentChunk = chunk;
                self.syncTick();
            } else if (self.currentChunk) {
                self.currentChunk.eof = true;
            }
        }, function () {
            self.loadingChunk = false;
        });
    }

    private prefetchIfNeeded(posSec: number): void {
        var c = this.currentChunk;
        if (!c || c.eof || this.nextChunk || this.prefetching || this.loadingChunk) {
            return;
        }
        if (c.endSec - posSec > PREFETCH_AHEAD_SEC) {
            return;
        }
        var self = this;
        var expectedEnd = c.byteEnd;
        var myGen = this.loadGen;
        this.prefetching = true;
        this.fetchAndDecodeChunk(expectedEnd, false, c.endSec).then(function (chunk) {
            self.prefetching = false;
            if (myGen !== self.loadGen || !self.currentChunk || self.currentChunk.byteEnd !== expectedEnd) {
                return;
            }
            if (!chunk) {
                self.currentChunk.eof = true;
            } else {
                self.nextChunk = chunk;
            }
        }, function () {
            self.prefetching = false;
        });
    }

    private stopSource(): void {
        if (this.source) {
            try { this.source.onended = null; } catch (e) { /* ignore */ }
            try { this.source.stop(0); } catch (e) { /* ignore */ }
            try { this.source.disconnect(); } catch (e) { /* ignore */ }
            this.source = null;
        }
        this.playing = false;
    }

    private startFrom(offsetSec: number, rate: number): void {
        var c = this.currentChunk;
        if (!c) {
            return;
        }
        var ctx = this.ensureContext();
        this.stopSource();
        if (offsetSec < 0) { offsetSec = 0; }
        if (offsetSec >= c.duration - 0.05) {
            return;
        }
        var src = ctx.createBufferSource();
        src.buffer = c.buffer;
        if (src.playbackRate) {
            src.playbackRate.value = rate > 0 ? rate : 1;
        }
        src.connect(ctx.destination);
        var self = this;
        var myGen = this.loadGen;
        src.onended = function () {
            if (self.source === src && myGen === self.loadGen) {
                self.source = null;
                self.playing = false;
                if (self.nextChunk && self.hooks && !self.hooks.isPaused() &&
                    !(self.hooks.isBusy && self.hooks.isBusy())) {
                    self.currentChunk = self.nextChunk;
                    self.nextChunk = null;
                    var curPos = Math.max(0, Number(self.hooks.getPosition()) || 0);
                    var r = Number(self.hooks.getRate()) || 1;
                    self.startFrom(Math.max(0, curPos - self.currentChunk.startSec), r);
                }
            }
        };
        src.start(0, offsetSec);
        this.source = src;
        this.playing = true;
        this.startOffset = offsetSec;
        this.startWallMs = Date.now();
        this.currentRate = rate > 0 ? rate : 1;
        this.driftStrikes = 0;
        if (this.hooks && this.hooks.onPlaybackStart) {
            this.hooks.onPlaybackStart();
        }
    }

    private estimatedVideoPos(): number {
        var c = this.currentChunk;
        var base = c ? c.startSec : 0;
        return base + this.startOffset + ((Date.now() - this.startWallMs) / 1000) * this.currentRate;
    }

    private syncTick(): void {
        var h = this.hooks;
        var c = this.currentChunk;
        if (!h || !c) {
            return;
        }
        if (h.isPaused() || (h.isBusy && h.isBusy())) {
            if (this.playing) {
                this.stopSource();
            }
            this.driftStrikes = 0;
            this.lastPosWallMs = Date.now();
            return;
        }
        var pos = Math.max(0, Number(h.getPosition()) || 0);
        var now = Date.now();
        if (this.lastPos >= 0 && Math.abs(pos - this.lastPos) < 0.04) {
            if (now - this.lastPosWallMs >= 900) {
                if (this.playing) {
                    this.stopSource();
                }
                this.driftStrikes = 0;
                return;
            }
        } else {
            this.lastPos = pos;
            this.lastPosWallMs = now;
        }

        var rate = Number(h.getRate()) || 1;
        if (c.eof && pos >= c.endSec - 0.08) {
            if (this.playing) {
                this.stopSource();
            }
            return;
        }
        if (pos < c.startSec - 0.7 || pos >= c.endSec - 0.05) {
            var n = this.nextChunk;
            if (n && pos >= n.startSec - 0.5 && pos < n.endSec - 0.05) {
                c = this.currentChunk = n;
                this.nextChunk = null;
                this.startFrom(Math.max(0, pos - c.startSec), rate);
                this.prefetchIfNeeded(pos);
                return;
            }
            this.stopSource();
            this.loadChunkAt(pos);
            return;
        }
        this.prefetchIfNeeded(pos);
        if (!this.playing || Math.abs(rate - this.currentRate) > 0.01) {
            this.startFrom(Math.max(0, pos - c.startSec), rate);
            return;
        }
        if (Math.abs(pos - this.estimatedVideoPos()) > DRIFT_THRESHOLD_S) {
            this.driftStrikes++;
            if (this.driftStrikes >= 2) {
                this.startFrom(Math.max(0, pos - c.startSec), rate);
            }
        } else {
            this.driftStrikes = 0;
        }
    }

    private startSyncTimer(): void {
        var self = this;
        if (this.syncTimer) {
            clearInterval(this.syncTimer);
        }
        this.syncTick();
        this.syncTimer = setInterval(function () { self.syncTick(); }, SYNC_INTERVAL_MS) as unknown as number;
    }

    stop(keepGen?: boolean): void {
        if (!keepGen) {
            this.loadGen++;
        }
        if (this.syncTimer) {
            clearInterval(this.syncTimer);
            this.syncTimer = 0;
        }
        this.unbindVideoEvents();
        this.stopSource();
        this.currentChunk = null;
        this.nextChunk = null;
        this.loadingChunk = false;
        this.prefetching = false;
        this.totalBytes = 0;
        this.lastLoadByte = -1;
        this.lastLoadAt = 0;
        this.driftStrikes = 0;
        this.lastPos = -1;
        this.hooks = null;
        this.mp3Url = '';
    }
}
