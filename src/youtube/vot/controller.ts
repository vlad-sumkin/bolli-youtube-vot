// Yandex VOT translation orchestrator with manual trigger, Russian skip, auto-pause wait, and instant cleanup.

import { toast, hideToast, PROBLEM } from '../ui/toast.js';
import { getValidOAuthToken, resolveGoogleVoice, votPrefs } from './config.js';
import { GoogleVotPlayer } from './google.js';
import { CaptionTrackRef } from './google-transcript.js';
import { vt } from './i18n.js';
import { VotAudioPlayer } from './player.js';
import {
    normalizeLangCode,
    requestTranslation,
    STATUS_AUDIO_REQUESTED,
    STATUS_FINISHED
} from './protocol.js';
import { uploadAudioForTranslation } from './upload.js';
import { HardwareVolumeResult, setHardwareVideoVolume } from './volume.js';

export interface VotPlayerContext {
    open: boolean;
    peek: boolean;
    videoId: string;
    title: string;
    audioLang: string;
    captions?: CaptionTrackRef[];
    audioUrl: string;
    audioSize: number;
    duration: number;
    video?: HTMLVideoElement | null;
    isPaused(): boolean;
    isBusy(): boolean;
    getPosition(): number;
    getRate(): number;
    setDuckVolume(linear0to1: number, muted: boolean): void;
    restoreVolume(): void;
    pause(): void;
    play(): void;
}

var POLL_DELAY_MS = 3500;
var MAX_POLLS = 25;

var audioPlayer: VotAudioPlayer | null = null;
var googlePlayer: GoogleVotPlayer | null = null;

function getAudioPlayer(): VotAudioPlayer {
    if (!audioPlayer) {
        audioPlayer = new VotAudioPlayer();
    }
    return audioPlayer;
}

function getGooglePlayer(): GoogleVotPlayer {
    if (!googlePlayer) {
        googlePlayer = new GoogleVotPlayer();
    }
    return googlePlayer;
}
var ctxProvider: (() => VotPlayerContext | null) | null = null;
var active = false;
var gen = 0;
var pollTimer = 0;
var duckTimer = 0;
var pausedByVot = false;
var ducked = false;
var hwDucked = false;
var lastHwDuckAt = 0;
var lastPlayedUrl = '';

export function setVotContextProvider(provider: () => VotPlayerContext | null): void {
    ctxProvider = provider;
}

export function votIsActive(): boolean {
    return active;
}

function restorePlayerAudio(): void {
    var ctx = ctxProvider ? ctxProvider() : null;
    if (ducked && ctx) {
        ctx.restoreVolume();
    }
    ducked = false;
    if (hwDucked) {
        hwDucked = false;
        setHardwareVideoVolume(100);
    }
}

function resumeIfPausedByVot(ctx: VotPlayerContext | null): void {
    if (pausedByVot && ctx && ctx.open && !ctx.peek) {
        ctx.play();
    }
    pausedByVot = false;
}

function stopInternal(silentToast: boolean, hideAnyToast: boolean): void {
    gen++;
    if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = 0;
    }
    if (duckTimer) {
        clearTimeout(duckTimer);
        duckTimer = 0;
    }
    if (audioPlayer) { audioPlayer.stop(); }
    if (googlePlayer) { googlePlayer.stop(); }
    lastPlayedUrl = '';
    var wasActive = active;
    active = false;
    var ctx = ctxProvider ? ctxProvider() : null;
    resumeIfPausedByVot(ctx);
    restorePlayerAudio();
    if (hideAnyToast) {
        hideToast();
    } else if (!silentToast && wasActive) {
        toast(vt('statusStopped'), 'volume');
    }
}

export function votOnVideoChange(): void {
    if (active || pausedByVot || ducked || hwDucked || pollTimer || duckTimer) {
        pausedByVot = false;
        stopInternal(true, true);
    }
}

function sameLangToastKey(targetBase: string): string {
    return targetBase === 'ru' ? 'statusAlreadyRussian' : 'statusAlreadyTargetLang';
}

function raceTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
    return new Promise<T>(function (resolve) {
        var settled = false;
        var timer = setTimeout(function () {
            if (!settled) {
                settled = true;
                resolve(fallback);
            }
        }, ms);
        p.then(function (val) {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(val);
            }
        }, function () {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(fallback);
            }
        });
    });
}

function applyDucking(ctx: VotPlayerContext, myGen: number): Promise<HardwareVolumeResult> {
    if (!active || gen !== myGen) {
        return Promise.resolve({ ok: false, applied: 0 });
    }
    lastHwDuckAt = Date.now();
    var pct = votPrefs().videoVolume;
    var linear = Math.max(0, Math.min(1, pct / 100));
    return setHardwareVideoVolume(pct).then(function (res) {
        if (!active || gen !== myGen) {
            if (res.applied > 0) {
                hwDucked = false;
                setHardwareVideoVolume(100);
            }
            return { ok: false, applied: 0 };
        }
        if (res.ok && res.applied > 0) {
            hwDucked = true;
            if (ducked) {
                var cur = ctxProvider ? ctxProvider() : ctx;
                if (cur) {
                    cur.restoreVolume();
                }
                ducked = false;
            }
        } else {
            var cur2 = ctxProvider ? ctxProvider() : ctx;
            if (cur2) {
                cur2.setDuckVolume(linear, pct <= 0);
                ducked = true;
            }
        }
        return res;
    });
}

function showStatusToast(msg: string, stay: boolean, edge?: string): void {
    toast(msg, 'volume', edge, stay);
}

function playingMessage(isLively: boolean, fallback: boolean): string {
    if (fallback && !isLively) {
        return vt('statusPlayingFallback');
    }
    return isLively ? vt('statusPlayingLive') : vt('statusPlayingStandard');
}

function pollLoop(videoId: string, myGen: number, attempt: number, firstReq: boolean, clientLang: string, uploadedAudio: boolean): void {
    var stillValid = function (): VotPlayerContext | null {
        if (!active || gen !== myGen) {
            return null;
        }
        var c = ctxProvider ? ctxProvider() : null;
        if (!c || !c.open || c.peek || c.videoId !== videoId) {
            return null;
        }
        return c;
    };

    var ctx = stillValid();
    if (!ctx) {
        if (active && gen === myGen) {
            stopInternal(true, true);
        }
        return;
    }

    var p = votPrefs();
    var targetBase = normalizeLangCode(p.targetLang || 'ru');
    var liveVoices = !!p.liveVoices;
    var oauthToken = liveVoices ? getValidOAuthToken() : '';

    requestTranslation({
        videoId: videoId,
        lang: p.targetLang || 'ru',
        audioLang: clientLang,
        liveVoices: liveVoices,
        oauthToken: oauthToken,
        duration: ctx.duration > 0 ? ctx.duration : 310,
        videoTitle: ctx.title || '',
        firstRequest: firstReq
    }).then(function (res) {
        var nowCtx = stillValid();
        if (!nowCtx) {
            if (active && gen === myGen) { stopInternal(true, true); }
            return;
        }
        if (res.status === 'same_language') {
            stopInternal(true, false);
            toast(vt(sameLangToastKey(targetBase)), 'volume');
            return;
        }
        if (res.status === 'finished' && res.url) {
            showStatusToast(vt('statusLoadingAudio'), true);
            lastPlayedUrl = res.url;
            var duckPromise = applyDucking(nowCtx, myGen);
            getAudioPlayer().loadAndStart(res.url, res.duration > 0 ? res.duration : nowCtx.duration, {
                video: nowCtx.video || null,
                getPosition: function () {
                    var cur = ctxProvider ? ctxProvider() : null;
                    return cur ? cur.getPosition() : 0;
                },
                getRate: function () {
                    var cur = ctxProvider ? ctxProvider() : null;
                    return cur ? cur.getRate() : 1;
                },
                isPaused: function () {
                    var cur = ctxProvider ? ctxProvider() : null;
                    return !cur || cur.isPaused();
                },
                isBusy: function () {
                    var cur = ctxProvider ? ctxProvider() : null;
                    return !!(cur && cur.isBusy());
                },
                onPlaybackStart: function () {
                    if (!active || gen !== myGen || hwDucked || ducked || Date.now() - lastHwDuckAt < 600) {
                        return;
                    }
                    var cur = ctxProvider ? ctxProvider() : null;
                    if (cur && cur.open && !cur.peek) {
                        applyDucking(cur, myGen);
                    }
                }
            }).then(function () {
                return raceTimeout(duckPromise, 1200, { ok: false, applied: 0 }).then(function () {
                    var readyCtx = stillValid();
                    if (!readyCtx) {
                        if (active && gen === myGen) { stopInternal(true, true); }
                        return;
                    }
                    resumeIfPausedByVot(readyCtx);
                    if (duckTimer) {
                        clearTimeout(duckTimer);
                    }
                    duckTimer = setTimeout(function () {
                        duckTimer = 0;
                        var laterCtx = stillValid();
                        if (laterCtx) {
                            applyDucking(laterCtx, myGen);
                        }
                    }, 150) as unknown as number;
                    toast(playingMessage(res.isLivelyVoice, res.fallbackToStandard), 'volume');
                });
            }, function (err) {
                if (!active || gen !== myGen) { return; }
                stopInternal(true, true);
                if (err && err.message === 'aborted') { return; }
                var cur = ctxProvider ? ctxProvider() : null;
                if (cur && cur.open && !cur.peek) {
                    toast(vt('statusError', err && err.message ? String(err.message) : 'audio'), 'volume', PROBLEM);
                }
            });
            return;
        }
        if (res.statusCode === STATUS_AUDIO_REQUESTED && !uploadedAudio && res.translationId) {
            showStatusToast(vt('statusUploadingAudio'), true);
            uploadAudioForTranslation({
                videoId: videoId,
                translationId: res.translationId,
                audioUrl: nowCtx.audioUrl,
                audioSize: nowCtx.audioSize
            }).then(function () {
                if (!stillValid()) {
                    if (active && gen === myGen) { stopInternal(true, true); }
                    return;
                }
                if (attempt + 1 < MAX_POLLS) {
                    pollTimer = setTimeout(function () {
                        pollLoop(videoId, myGen, attempt + 1, false, clientLang, true);
                    }, POLL_DELAY_MS) as unknown as number;
                } else {
                    stopInternal(true, false);
                    toast(vt('statusError', 'timeout'), 'volume', PROBLEM);
                }
            });
            return;
        }
        if (res.status === 'waiting' && attempt + 1 < MAX_POLLS) {
            var mins = res.remainingTime > 0 ? Math.max(1, Math.ceil(res.remainingTime / 60)) : 0;
            showStatusToast(mins > 0 ? vt('statusWaitingMin', mins) : vt('statusWaiting'), true);
            pollTimer = setTimeout(function () {
                pollLoop(videoId, myGen, attempt + 1, false, clientLang, uploadedAudio);
            }, POLL_DELAY_MS) as unknown as number;
            return;
        }
        stopInternal(true, false);
        toast(vt('statusError', res.message || res.status || String(STATUS_FINISHED)), 'volume', PROBLEM);
    }, function (err) {
        if (!active || gen !== myGen) { return; }
        stopInternal(true, true);
        var cur = ctxProvider ? ctxProvider() : null;
        if (cur && cur.open && !cur.peek) {
            toast(vt('statusError', err && err.message ? String(err.message) : 'network'), 'volume', PROBLEM);
        }
    });
}

export function votToggle(): void {
    if (active) {
        stopInternal(false, false);
        return;
    }
    var ctx = ctxProvider ? ctxProvider() : null;
    if (!ctx || !ctx.open || ctx.peek || !ctx.videoId) {
        toast(vt('statusNoVideo'), 'volume', PROBLEM);
        return;
    }
    var videoId = ctx.videoId;
    var p = votPrefs();
    var targetBase = normalizeLangCode(p.targetLang || 'ru');
    var directLang = normalizeLangCode(ctx.audioLang);
    if (directLang && targetBase && directLang === targetBase) {
        toast(vt(sameLangToastKey(targetBase)), 'volume');
        return;
    }

    active = true;
    var myGen = ++gen;
    pausedByVot = false;
    if (!ctx.isPaused()) {
        ctx.pause();
        pausedByVot = true;
    }
    showStatusToast(vt('statusRequesting'), true);
    if (p.provider === 'google') {
        startGoogleFlow(ctx, myGen, directLang);
        return;
    }
    pollLoop(videoId, myGen, 0, true, directLang, false);
}

function startGoogleFlow(ctx: VotPlayerContext, myGen: number, clientLang: string): void {
    var p = votPrefs();
    var targetLang = p.targetLang || 'ru';
    var voice = resolveGoogleVoice(targetLang, p.googleVoice);
    var videoId = ctx.videoId;
    var stillValid = function (): VotPlayerContext | null {
        if (!active || gen !== myGen) { return null; }
        var c = ctxProvider ? ctxProvider() : null;
        if (!c || !c.open || c.peek || c.videoId !== videoId) { return null; }
        return c;
    };
    var duckPromise: Promise<HardwareVolumeResult> | null = null;
    getGooglePlayer().start({
        videoId: videoId,
        captions: ctx.captions || [],
        targetLang: targetLang,
        audioLang: clientLang,
        voice: voice,
        video: ctx.video || null,
        getPosition: function () {
            var cur = ctxProvider ? ctxProvider() : null;
            return cur ? cur.getPosition() : 0;
        },
        getRate: function () {
            var cur = ctxProvider ? ctxProvider() : null;
            return cur ? cur.getRate() : 1;
        },
        isPaused: function () {
            var cur = ctxProvider ? ctxProvider() : null;
            return !cur || cur.isPaused();
        },
        isBusy: function () {
            var cur = ctxProvider ? ctxProvider() : null;
            return !!(cur && cur.isBusy());
        },
        onStatus: function (stage) {
            if (!stillValid()) { return; }
            showStatusToast(stage === 'loading' ? vt('statusGoogleLoading') : vt('statusGoogleTranslating'), true);
        },
        onPlaybackStart: function () {
            if (!active || gen !== myGen || hwDucked || ducked || Date.now() - lastHwDuckAt < 600) {
                return;
            }
            var cur = ctxProvider ? ctxProvider() : null;
            if (cur && cur.open && !cur.peek) {
                applyDucking(cur, myGen);
            }
        }
    }).then(function () {
        var nowCtx = stillValid();
        if (!nowCtx) {
            if (active && gen === myGen) { stopInternal(true, true); }
            return;
        }
        duckPromise = applyDucking(nowCtx, myGen);
        return raceTimeout(duckPromise, 1200, { ok: false, applied: 0 }).then(function () {
            var readyCtx = stillValid();
            if (!readyCtx) {
                if (active && gen === myGen) { stopInternal(true, true); }
                return;
            }
            resumeIfPausedByVot(readyCtx);
            var shortVoice = voice.split('-')[2] ? voice.split('-')[2].replace('Neural', '') : voice;
            toast(vt('statusGooglePlaying', shortVoice), 'volume');
        });
    }, function (err) {
        if (!active || gen !== myGen) { return; }
        stopInternal(true, true);
        if (err && err.message === 'aborted') { return; }
        var cur = ctxProvider ? ctxProvider() : null;
        if (!cur || !cur.open || cur.peek) { return; }
        if (err && err.message === 'no_captions') {
            toast(vt('statusGoogleNoCaptions'), 'volume', PROBLEM);
        } else {
            toast(vt('statusError', err && err.message ? String(err.message) : 'google'), 'volume', PROBLEM);
        }
    });
}

export function votLastUrl(): string {
    return lastPlayedUrl;
}
