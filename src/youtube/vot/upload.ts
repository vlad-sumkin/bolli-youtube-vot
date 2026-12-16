// YouTube audio track inspection & Yandex VOT audio uploader (for STATUS_AUDIO_REQUESTED).

import { lunaAsk } from '../core/luna.js';
import { AudioTrack, Caption, Translations } from '../api/streams.js';
import {
    COMPONENT_VERSION,
    encodeEmptyAudioRequest,
    encodePartialAudioRequest,
    ensureVotSession,
    hasVotService,
    hmacHex,
    normalizeLangCode,
    xhrBinary,
    YANDEX_ORIGIN
} from './protocol.js';

var CHUNK_SIZE = 4 * 1024 * 1024;
var MAX_UPLOAD_BYTES = 60 * 1024 * 1024;
var VISITOR_TTL_MS = 30 * 60 * 1000;
var CPN_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';

interface VisionClient {
    name: string;
    ctx: { [k: string]: unknown };
}

var VISIONOS_CLIENTS: VisionClient[] = [
    { name: 'VISIONOS_1_03', ctx: { clientName: 'VISIONOS', clientVersion: '1.03', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.6.1', hl: 'en', gl: 'US' } },
    { name: 'VISIONOS_1_02', ctx: { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice14,1', osName: 'visionOS', osVersion: '26.6.1', hl: 'en', gl: 'US' } },
    { name: 'VISIONOS_1_06', ctx: { clientName: 'VISIONOS', clientVersion: '1.06', deviceMake: 'Apple', deviceModel: 'RealityDevice14,1', osName: 'visionOS', osVersion: '27.2', hl: 'en', gl: 'US' } }
];

var visitorCache: { [name: string]: { id: string; ts: number } } = {};
var langCache: { [videoId: string]: { lang: string; ts: number } } = {};

/** Extract original audio language code from player AudioTrack + Caption + Translations metadata. */
export function detectAudioLangFromTracks(audios: AudioTrack[], captions: Caption[], translations?: Translations | null): string {
    if (audios && audios.length) {
        var orig: AudioTrack | null = null;
        for (var i = 0; i < audios.length; i++) {
            var a = audios[i];
            if (a && a.id && (a.original || /\.4$/i.test(a.id))) {
                orig = a;
                break;
            }
        }
        if (!orig && audios.length === 1 && audios[0] && audios[0].id) {
            orig = audios[0];
        }
        if (orig && orig.id) {
            return normalizeLangCode(orig.id);
        }
    }
    if (translations && translations.heard) {
        var heard = normalizeLangCode(translations.heard);
        if (heard) {
            return heard;
        }
    }
    if (captions && captions.length) {
        var seen: { [code: string]: boolean } = {};
        var only = '';
        var count = 0;
        for (var j = 0; j < captions.length; j++) {
            var c = captions[j];
            if (c && c.kind === 'asr' && c.language) {
                var code = normalizeLangCode(c.language);
                if (code && !seen[code]) {
                    seen[code] = true;
                    only = code;
                    count++;
                }
            }
        }
        if (count === 1) {
            return only;
        }
    }
    return '';
}

function addCpn(rawUrl: string): string {
    if (!rawUrl || /[?&]cpn=/i.test(rawUrl)) {
        return rawUrl;
    }
    var cpn = '';
    for (var i = 0; i < 16; i++) {
        cpn += CPN_CHARS.charAt(Math.floor(Math.random() * 64));
    }
    return rawUrl + (rawUrl.indexOf('?') !== -1 ? '&' : '?') + 'cpn=' + cpn;
}

function parseClen(rawUrl: string): number {
    var m = /[?&]clen=(\d+)/i.exec(rawUrl || '');
    return m ? Number(m[1]) : 0;
}

function postJsonYT(reqPath: string, payloadObj: { [k: string]: unknown }): Promise<{ [k: string]: unknown }> {
    return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open('POST', 'https://www.youtube.com' + reqPath, true);
        xhr.timeout = 12000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            if (xhr.status < 200 || xhr.status >= 300) {
                return reject(new Error('Innertube HTTP ' + xhr.status));
            }
            try {
                resolve(JSON.parse(xhr.responseText || '{}'));
            } catch (e) {
                reject(new Error('Invalid Innertube JSON'));
            }
        };
        xhr.onerror = function () { reject(new Error('Innertube network error')); };
        xhr.ontimeout = function () { reject(new Error('Innertube timeout')); };
        xhr.send(JSON.stringify(payloadObj));
    });
}

function fetchVisitorId(client: VisionClient, force: boolean): Promise<string> {
    var cached = !force ? visitorCache[client.name] : null;
    if (cached && Date.now() - cached.ts < VISITOR_TTL_MS) {
        return Promise.resolve(cached.id);
    }
    return postJsonYT('/youtubei/v1/visitor_id?prettyPrint=false', {
        context: { client: client.ctx }
    }).then(function (data) {
        var rc = data.responseContext as { visitorData?: string } | undefined;
        var id = rc && typeof rc.visitorData === 'string' ? rc.visitorData : '';
        if (id) {
            visitorCache[client.name] = { id: id, ts: Date.now() };
        }
        return id;
    });
}

interface AdaptiveFormat {
    url?: string;
    mimeType?: string;
    bitrate?: number;
    contentLength?: string | number;
    isDrc?: boolean;
    audioTrack?: { id?: string; displayName?: string; audioIsDefault?: boolean; isAutoDubbed?: boolean };
}

function cloneObj(src: { [k: string]: unknown }): { [k: string]: unknown } {
    var out: { [k: string]: unknown } = {};
    for (var k in src) {
        out[k] = src[k];
    }
    return out;
}

function fetchInnertubePlayer(videoId: string, client: VisionClient): Promise<{ [k: string]: unknown }> {
    var attempt = function (vd: string, pass: number): Promise<{ [k: string]: unknown }> {
        var ctx = cloneObj(client.ctx);
        if (vd) {
            ctx.visitorData = vd;
        }
        return postJsonYT('/youtubei/v1/player?prettyPrint=false', {
            videoId: videoId,
            context: { client: ctx },
            contentCheckOk: true,
            racyCheckOk: true
        }).then(function (data) {
            var ps = data.playabilityStatus as { status?: string } | undefined;
            if (ps && ps.status === 'LOGIN_REQUIRED' && pass === 0) {
                return fetchVisitorId(client, true).then(function (freshVd) {
                    return attempt(freshVd, 1);
                }, function () { return data; });
            }
            return data;
        });
    };
    return fetchVisitorId(client, false).then(function (vd) {
        return attempt(vd, 0);
    }, function () {
        return attempt('', 0);
    });
}

function pickAudioFormats(formats: AdaptiveFormat[]): { url: string; size: number }[] {
    var valid = formats.filter(function (f) {
        var mime = String(f && f.mimeType || '').toLowerCase();
        return f && typeof f.url === 'string' && f.url.indexOf('https://') === 0 && mime.indexOf('audio/') === 0;
    });
    if (!valid.length) {
        return [];
    }
    var hasNonDub = valid.some(function (f) { return !(f.audioTrack && f.audioTrack.isAutoDubbed); });
    var pool = hasNonDub ? valid.filter(function (f) { return !(f.audioTrack && f.audioTrack.isAutoDubbed); }) : valid;
    var score = function (f: AdaptiveFormat): number[] {
        var mime = String(f.mimeType || '').toLowerCase();
        var id = String(f.audioTrack && f.audioTrack.id || '');
        var name = String(f.audioTrack && f.audioTrack.displayName || '');
        var orig = !f.audioTrack || /\.4$/i.test(id) || /original/i.test(name) ? 0 : 1;
        var drc = f.isDrc ? 1 : 0;
        var cont = mime.indexOf('audio/webm') === 0 || mime.indexOf('opus') !== -1 ? 0 : (mime.indexOf('audio/mp4') === 0 ? 1 : 2);
        var br = Number(f.bitrate) > 0 ? Number(f.bitrate) : 999999999;
        var lowBr = br >= 40000 ? 0 : 1;
        return [orig, drc, cont, lowBr, br];
    };
    pool.sort(function (a, b) {
        var sa = score(a), sb = score(b);
        for (var i = 0; i < sa.length; i++) {
            if (sa[i] !== sb[i]) { return sa[i] - sb[i]; }
        }
        return 0;
    });
    var seen: { [u: string]: boolean } = {};
    var out: { url: string; size: number }[] = [];
    for (var i = 0; i < pool.length && out.length < 3; i++) {
        var u = String(pool[i].url || '');
        if (!seen[u]) {
            seen[u] = true;
            out.push({ url: u, size: Number(pool[i].contentLength) || parseClen(u) });
        }
    }
    return out;
}

function downloadRange(url: string, start: number, end: number): Promise<Uint8Array> {
    return new Promise(function (resolve, reject) {
        var u = addCpn(url);
        var sep = u.indexOf('?') !== -1 ? '&' : '?';
        var xhr = new XMLHttpRequest();
        xhr.open('GET', u + sep + 'range=' + start + '-' + end, true);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = 45000;
        xhr.onload = function () {
            if (xhr.status < 200 || xhr.status >= 300) {
                return reject(new Error('Audio download HTTP ' + xhr.status));
            }
            var ab = xhr.response as ArrayBuffer | null;
            resolve(ab ? new Uint8Array(ab) : new Uint8Array(0));
        };
        xhr.onerror = function () { reject(new Error('Audio download network error')); };
        xhr.ontimeout = function () { reject(new Error('Audio download timeout')); };
        xhr.send(null);
    });
}

function resolveSize(url: string, hinted: number): Promise<number> {
    var byUrl = parseClen(url);
    if (byUrl > 0) { return Promise.resolve(byUrl); }
    if (hinted > 0) { return Promise.resolve(hinted); }
    return Promise.resolve(0);
}

function sendAudioPutOnce(body: Uint8Array): Promise<void> {
    return ensureVotSession().then(function (s) {
        var reqPath = '/video-translation/audio';
        var td = s.uuid + ':' + reqPath + ':' + COMPONENT_VERSION;
        var hdrs: { [name: string]: string } = {
            Accept: 'application/x-protobuf',
            'Accept-Language': 'en',
            'Content-Type': 'application/x-protobuf',
            Pragma: 'no-cache',
            'Cache-Control': 'no-cache',
            'Vtrans-Signature': hmacHex(body),
            'Sec-Vtrans-Token': hmacHex(td) + ':' + td,
            'Sec-Vtrans-Sk': s.secretKey
        };
        return xhrBinary('PUT', YANDEX_ORIGIN + reqPath, body, hdrs, 45000).then(function () { return undefined; });
    });
}

function sendAudioPut(body: Uint8Array, attempt: number): Promise<void> {
    return sendAudioPutOnce(body).catch(function (err) {
        if (attempt >= 2) { throw err; }
        return new Promise<void>(function (resolve) {
            setTimeout(resolve, 1500);
        }).then(function () {
            return sendAudioPut(body, attempt + 1);
        });
    });
}

function streamChunksToYandex(url: string, size: number, translationId: string, videoId: string): Promise<void> {
    var videoUrl = 'https://youtu.be/' + videoId;
    var fileId = 'random-web_mse_proxy-' + String(Math.random()).slice(2, 12);
    var parts = Math.ceil(size / CHUNK_SIZE);
    var step = function (i: number): Promise<void> {
        if (i >= parts) {
            return Promise.resolve();
        }
        var start = i * CHUNK_SIZE;
        var end = Math.min(size - 1, start + CHUNK_SIZE - 1);
        return downloadRange(url, start, end).then(function (chunk) {
            var amount = i === parts - 1 ? parts : 0;
            var body = encodePartialAudioRequest(translationId, videoUrl, fileId, amount, 1, i, chunk);
            return sendAudioPut(body, 0);
        }).then(function () {
            return step(i + 1);
        });
    };
    return step(0);
}

function tryUploadCandidate(list: { url: string; size: number }[], idx: number, translationId: string, videoId: string): Promise<boolean> {
    if (idx >= list.length) {
        return Promise.resolve(false);
    }
    var item = list[idx];
    return resolveSize(item.url, item.size).then(function (size) {
        if (!size || size <= 0 || size > MAX_UPLOAD_BYTES) {
            return tryUploadCandidate(list, idx + 1, translationId, videoId);
        }
        return streamChunksToYandex(item.url, size, translationId, videoId).then(function () {
            return true;
        }, function () {
            return tryUploadCandidate(list, idx + 1, translationId, videoId);
        });
    });
}

function tryVisionClients(videoId: string, idx: number, translationId: string): Promise<boolean> {
    if (idx >= VISIONOS_CLIENTS.length) {
        return Promise.resolve(false);
    }
    return fetchInnertubePlayer(videoId, VISIONOS_CLIENTS[idx]).then(function (data) {
        var sd = data.streamingData as { adaptiveFormats?: AdaptiveFormat[] } | undefined;
        var list = sd && sd.adaptiveFormats ? pickAudioFormats(sd.adaptiveFormats) : [];
        if (!list.length) {
            return tryVisionClients(videoId, idx + 1, translationId);
        }
        return tryUploadCandidate(list, 0, translationId, videoId).then(function (ok) {
            return ok ? true : tryVisionClients(videoId, idx + 1, translationId);
        });
    }, function () {
        return tryVisionClients(videoId, idx + 1, translationId);
    });
}

/** Uploads full audio stream for STATUS_AUDIO_REQUESTED, falling back across VISIONOS clients and empty marker. */
export function uploadAudioForTranslation(opts: {
    videoId: string;
    translationId: string;
    audioUrl?: string;
    audioSize?: number;
}): Promise<{ ok: boolean }> {
    if (hasVotService()) {
        return ensureVotSession().then(function (s) {
            return lunaAsk('luna://org.bolli.youtube.vot/uploadAudio', {
                videoId: opts.videoId,
                translationId: opts.translationId,
                audioUrl: opts.audioUrl || '',
                audioSize: opts.audioSize || 0,
                sessionUuid: s.uuid,
                sessionSecretKey: s.secretKey
            }, 180000);
        }).then(function (reply) {
            return { ok: !!(reply && reply.ok) };
        }, function () {
            return { ok: false };
        });
    }
    var nativeList: { url: string; size: number }[] = [];
    if (opts.audioUrl && opts.audioUrl.indexOf('https://') === 0) {
        nativeList.push({ url: opts.audioUrl, size: opts.audioSize || parseClen(opts.audioUrl) });
    }
    return tryUploadCandidate(nativeList, 0, opts.translationId, opts.videoId).then(function (ok) {
        return ok ? true : tryVisionClients(opts.videoId, 0, opts.translationId);
    }).then(function (ok): Promise<{ ok: boolean }> {
        if (ok) {
            return Promise.resolve({ ok: true });
        }
        var emptyBody = encodeEmptyAudioRequest(opts.translationId, 'https://youtu.be/' + opts.videoId);
        return sendAudioPut(emptyBody, 0).then(function () {
            return { ok: false };
        }, function () {
            return { ok: false };
        });
    });
}

/** Detects original language from Innertube VISIONOS player metadata when player tracks were insufficient. */
export function detectVideoAudioLanguage(videoId: string): Promise<string> {
    var cached = langCache[videoId];
    if (cached && Date.now() - cached.ts < VISITOR_TTL_MS) {
        return Promise.resolve(cached.lang);
    }
    var probe = function (idx: number): Promise<string> {
        if (idx >= VISIONOS_CLIENTS.length) {
            return Promise.resolve('');
        }
        return fetchInnertubePlayer(videoId, VISIONOS_CLIENTS[idx]).then(function (data) {
            var sd = data.streamingData as { adaptiveFormats?: AdaptiveFormat[] } | undefined;
            var af = (sd && sd.adaptiveFormats) || [];
            for (var i = 0; i < af.length; i++) {
                var trk = af[i] && af[i].audioTrack;
                if (trk && trk.id && (/\.4$/i.test(trk.id) || /original/i.test(String(trk.displayName || '')))) {
                    var lang = normalizeLangCode(trk.id);
                    if (lang) {
                        langCache[videoId] = { lang: lang, ts: Date.now() };
                        return lang;
                    }
                }
            }
            return '';
        }, function () {
            return probe(idx + 1);
        });
    };
    return probe(0);
}
