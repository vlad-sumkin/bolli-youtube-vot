// Pure ES5 Yandex VOT protobuf codec, session manager, and XHR client.

import { Bridge, lunaAsk, lunaCall, Refusal } from '../core/luna.js';
import { base64ToBytes, bytesToBase64, bytesToUtf8, hmacSha256Hex, randomHex, utf8Bytes } from './crypto.js';

export var YANDEX_ORIGIN = 'https://api.browser.yandex.ru';
export var COMPONENT_VERSION = '26.8.1.1024';
export var VOT_MODULE = 'video-translation';

export var STATUS_FAILED = 0;
export var STATUS_FINISHED = 1;
export var STATUS_WAITING = 2;
export var STATUS_LONG_WAITING = 3;
export var STATUS_PART_CONTENT = 5;
export var STATUS_AUDIO_REQUESTED = 6;
export var STATUS_SESSION_REQUIRED = 7;

var CACHE_TTL_MS = 30 * 60 * 1000;
var DEFAULT_DURATION = 310;
var hmacKeyBytes: Uint8Array | null = null;

export interface VotSession {
    uuid: string;
    secretKey: string;
    expiresAt: number;
}

export interface TranslateOpts {
    videoId: string;
    lang: string;
    audioLang?: string;
    liveVoices?: boolean;
    oauthToken?: string;
    duration?: number;
    videoTitle?: string;
    firstRequest?: boolean;
}

export interface TranslateResult {
    status: string;
    statusCode: number;
    url: string;
    duration: number;
    isLivelyVoice: boolean;
    remainingTime: number;
    translationId: string;
    language: string;
    message: string;
    fallbackToStandard: boolean;
}

interface RawDecoded {
    secretKey: string;
    expires: number;
    url: string;
    duration: number;
    status: number;
    remainingTime: number;
    translationId: string;
    language: string;
    message: string;
    isLivelyVoice: boolean;
}

var session: VotSession = { uuid: '', secretKey: '', expiresAt: 0 };
var sessionPromise: Promise<VotSession> | null = null;
var translationCache: { [key: string]: { data: TranslateResult; ts: number } } = {};
var cacheOrder: string[] = [];

export function hmacHex(data: Uint8Array | string): string {
    if (!hmacKeyBytes) {
        hmacKeyBytes = utf8Bytes('bt8xH3VOlb4mqf0nqAibnDOoiPlXsisf');
    }
    var bytes = typeof data === 'string' ? utf8Bytes(data) : data;
    return hmacSha256Hex(hmacKeyBytes, bytes);
}

export function normalizeLangCode(code: string): string {
    var s = String(code || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    if (!s) {
        return '';
    }
    var base = s.split('.')[0].split('-')[0].split('_')[0];
    if (base === 'iw') { return 'he'; }
    if (base === 'in') { return 'id'; }
    if (base === 'jw') { return 'jv'; }
    return base;
}

function writeVarint(out: number[], value: number): void {
    var v = value >>> 0;
    while (v > 0x7f) {
        out.push((v & 0x7f) | 0x80);
        v >>>= 7;
    }
    out.push(v);
}

function writeBytes(out: number[], field: number, bytes: Uint8Array | number[]): void {
    writeVarint(out, (field << 3) | 2);
    writeVarint(out, bytes.length);
    for (var i = 0; i < bytes.length; i++) {
        out.push(bytes[i]);
    }
}

function writeString(out: number[], field: number, str: string): void {
    writeBytes(out, field, utf8Bytes(str));
}

function writeInt(out: number[], field: number, value: number): void {
    writeVarint(out, field << 3);
    writeVarint(out, value);
}

function writeDouble(out: number[], field: number, value: number): void {
    writeVarint(out, (field << 3) | 1);
    var ab = new ArrayBuffer(8);
    var dv = new DataView(ab);
    dv.setFloat64(0, Number(value) || 0, true);
    var view = new Uint8Array(ab);
    for (var i = 0; i < 8; i++) {
        out.push(view[i]);
    }
}

function readVarint(buf: Uint8Array, pos: number): [number, number] {
    var result = 0;
    var shift = 0;
    var p = pos;
    while (p < buf.length && shift < 64) {
        var b = buf[p++];
        if (shift < 32) {
            result = (result | ((b & 0x7f) << shift)) >>> 0;
        }
        if ((b & 0x80) === 0) {
            return [result, p];
        }
        shift += 7;
    }
    throw new Error('Truncated protobuf varint');
}

function readDoubleLE(buf: Uint8Array, pos: number): number {
    var ab = new ArrayBuffer(8);
    var u8 = new Uint8Array(ab);
    for (var i = 0; i < 8; i++) {
        u8[i] = buf[pos + i];
    }
    return new DataView(ab).getFloat64(0, true);
}

export function encodeSessionRequest(uuid: string, moduleName: string): Uint8Array {
    var out: number[] = [];
    writeString(out, 1, uuid);
    writeString(out, 2, moduleName);
    return new Uint8Array(out);
}

export function encodeTranslationRequest(opts: {
    url: string;
    firstRequest: boolean;
    duration: number;
    language: string;
    responseLanguage: string;
    videoTitle: string;
    useLiveVoices: boolean;
}): Uint8Array {
    var out: number[] = [];
    writeString(out, 3, opts.url);
    writeInt(out, 5, opts.firstRequest ? 1 : 0);
    writeDouble(out, 6, opts.duration);
    writeInt(out, 7, 1);
    writeString(out, 8, opts.language || '');
    writeInt(out, 9, 0);
    writeInt(out, 10, 0);
    writeString(out, 14, opts.responseLanguage || 'ru');
    writeInt(out, 15, 1);
    writeInt(out, 16, 2);
    writeInt(out, 18, opts.useLiveVoices ? 1 : 0);
    if (opts.videoTitle) {
        writeString(out, 19, opts.videoTitle);
    }
    return new Uint8Array(out);
}

export function encodeEmptyAudioRequest(translationId: string, url: string): Uint8Array {
    var audioInfo: number[] = [];
    writeString(audioInfo, 1, 'web_api_get_all_generating_urls_data_from_iframe');
    var out: number[] = [];
    writeString(out, 1, translationId);
    writeString(out, 2, url);
    writeBytes(out, 6, audioInfo);
    return new Uint8Array(out);
}

export function encodePartialAudioRequest(
    translationId: string,
    url: string,
    fileId: string,
    audioPartsLength: number,
    version: number,
    chunkId: number,
    audioData: Uint8Array | null
): Uint8Array {
    var partialBuf: number[] = [];
    writeInt(partialBuf, 1, chunkId);
    if (audioData && audioData.length > 0) {
        writeBytes(partialBuf, 2, audioData);
    }
    var partialInfo: number[] = [];
    writeBytes(partialInfo, 1, partialBuf);
    writeInt(partialInfo, 2, audioPartsLength);
    writeString(partialInfo, 3, fileId);
    writeInt(partialInfo, 4, version);
    var out: number[] = [];
    writeString(out, 1, translationId);
    writeString(out, 2, url);
    writeBytes(out, 4, partialInfo);
    return new Uint8Array(out);
}

export function decodeProto(buf: Uint8Array, isSession: boolean): RawDecoded {
    var res: RawDecoded = {
        secretKey: '', expires: 0, url: '', duration: 0, status: 0,
        remainingTime: -1, translationId: '', language: '', message: '', isLivelyVoice: false
    };
    var p = 0;
    while (p < buf.length) {
        var tr = readVarint(buf, p);
        p = tr[1];
        var fn = tr[0] >>> 3;
        var wt = tr[0] & 7;
        if (wt === 2) {
            var lr = readVarint(buf, p);
            p = lr[1];
            var str = bytesToUtf8(buf.subarray(p, p + lr[0]));
            p += lr[0];
            if (isSession && fn === 1) { res.secretKey = str; }
            else if (!isSession && fn === 1) { res.url = str; }
            else if (!isSession && fn === 7) { res.translationId = str; }
            else if (!isSession && fn === 8) { res.language = str; }
            else if (!isSession && fn === 9) { res.message = str; }
        } else if (wt === 1) {
            if (!isSession && fn === 2 && p + 8 <= buf.length) {
                res.duration = readDoubleLE(buf, p);
            }
            p += 8;
        } else if (wt === 0) {
            var vr = readVarint(buf, p);
            p = vr[1];
            if (isSession && fn === 2) { res.expires = vr[0]; }
            else if (!isSession && fn === 4) { res.status = vr[0]; }
            else if (!isSession && fn === 5) { res.remainingTime = vr[0]; }
            else if (!isSession && fn === 10) { res.isLivelyVoice = vr[0] === 1; }
        } else if (wt === 5) {
            p += 4;
        } else {
            throw new Error('Bad protobuf wireType: ' + wt);
        }
    }
    return res;
}

export function hasVotService(): boolean {
    return typeof window !== 'undefined' && !!(window as unknown as { PalmServiceBridge?: unknown }).PalmServiceBridge;
}

export function votRequest(
    method: string,
    url: string,
    body: Uint8Array | null,
    headers?: { [name: string]: string },
    timeoutMs?: number
): Promise<{ status: number; bytes: Uint8Array }> {
    var t = timeoutMs || 20000;
    if (hasVotService()) {
        return lunaAsk('luna://org.bolli.youtube.vot/request', {
            method: method,
            url: url,
            headers: headers || {},
            bodyBase64: body ? bytesToBase64(body) : '',
            timeoutMs: t
        }, t + 5000).then(function (reply) {
            var b64 = typeof reply.bodyBase64 === 'string' ? reply.bodyBase64 : '';
            return {
                status: Number(reply.status) || 0,
                bytes: b64 ? base64ToBytes(b64) : new Uint8Array(0)
            };
        }, function (err) {
            var msg = (err && (err as Refusal).said) || (err && err.message) || 'unknown';
            throw new Error('VOT service: ' + msg);
        });
    }
    return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = t;
        if (headers) {
            for (var k in headers) {
                xhr.setRequestHeader(k, headers[k]);
            }
        }
        xhr.onload = function () {
            var ab = xhr.response as ArrayBuffer | null;
            resolve({ status: xhr.status, bytes: ab ? new Uint8Array(ab) : new Uint8Array(0) });
        };
        xhr.onerror = function () { reject(new Error('VOT network error')); };
        xhr.ontimeout = function () { reject(new Error('VOT request timeout')); };
        if (body) {
            xhr.send(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer);
        } else {
            xhr.send(null);
        }
    });
}

function votBinary(
    method: string,
    url: string,
    body: Uint8Array | null,
    headers?: { [name: string]: string },
    timeoutMs?: number
): Promise<Uint8Array> {
    return votRequest(method, url, body, headers, timeoutMs).then(function (res) {
        if (res.status < 200 || res.status >= 300) {
            throw new Error('VOT HTTP ' + res.status);
        }
        return res.bytes;
    });
}

export function xhrBinary(method: string, url: string, body: Uint8Array | null, headers?: { [name: string]: string }, timeoutMs?: number): Promise<Uint8Array> {
    return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.responseType = 'arraybuffer';
        xhr.timeout = timeoutMs || 20000;
        if (headers) {
            for (var k in headers) {
                xhr.setRequestHeader(k, headers[k]);
            }
        }
        xhr.onload = function () {
            if (xhr.status < 200 || xhr.status >= 300) {
                return reject(new Error('VOT HTTP ' + xhr.status));
            }
            var ab = xhr.response as ArrayBuffer | null;
            resolve(ab ? new Uint8Array(ab) : new Uint8Array(0));
        };
        xhr.onerror = function () { reject(new Error('VOT network error')); };
        xhr.ontimeout = function () { reject(new Error('VOT request timeout')); };
        if (body) {
            xhr.send(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer);
        } else {
            xhr.send(null);
        }
    });
}

export function resetVotSession(): void {
    session = { uuid: '', secretKey: '', expiresAt: 0 };
}

var warmed = false;
var keepaliveBridge: Bridge | null = null;

function startKeepaliveAndSession(): void {
    if (!keepaliveBridge) {
        keepaliveBridge = lunaCall('luna://org.bolli.youtube.vot/keepalive', { subscribe: true }, function () {
            return undefined;
        });
    }
    ensureVotSession().then(function () { return undefined; }, function () { return undefined; });
}

export function votWarmup(): void {
    if (warmed || !hasVotService()) {
        return;
    }
    warmed = true;
    lunaAsk('luna://org.bolli.youtube.vot/ping', {}, 4000).then(function (reply) {
        if (reply && reply.elevated) {
            startKeepaliveAndSession();
            return;
        }
        lunaAsk('luna://org.webosbrew.hbchannel.service/elevateService', { id: 'org.bolli.youtube.vot' }, 8000).then(function () {
            var afterRestart = function (): void {
                setTimeout(startKeepaliveAndSession, 450);
            };
            lunaAsk('luna://org.bolli.youtube.vot/restart', {}, 2000).then(afterRestart, afterRestart);
        }, function () {
            startKeepaliveAndSession();
        });
    }, function () {
        startKeepaliveAndSession();
    });
}

export function ensureVotSession(): Promise<VotSession> {
    var nowSec = Math.floor(Date.now() / 1000);
    if (session.secretKey && nowSec < session.expiresAt) {
        return Promise.resolve(session);
    }
    if (sessionPromise) {
        return sessionPromise;
    }
    var uuid = randomHex(16);
    var body = encodeSessionRequest(uuid, VOT_MODULE);
    var hdrs: { [name: string]: string } = {
        'Content-Type': 'application/x-protobuf',
        Accept: 'application/x-protobuf',
        'Vtrans-Signature': hmacHex(body),
        'Sec-Vtrans-Token': hmacHex(uuid) + ':' + uuid
    };
    sessionPromise = votBinary('POST', YANDEX_ORIGIN + '/session/create', body, hdrs, 15000).then(function (buf) {
        sessionPromise = null;
        var dec = decodeProto(buf, true);
        if (!dec.secretKey) {
            throw new Error('Empty VOT session secretKey');
        }
        var exp = dec.expires > 0 ? dec.expires : 3600;
        session = {
            uuid: uuid,
            secretKey: dec.secretKey,
            expiresAt: Math.floor(Date.now() / 1000) + Math.max(1, exp - 60)
        };
        return session;
    }, function (err) {
        sessionPromise = null;
        throw err;
    });
    return sessionPromise;
}

function statusName(code: number): string {
    if (code === STATUS_FINISHED) { return 'finished'; }
    if (code === STATUS_WAITING || code === STATUS_LONG_WAITING || code === STATUS_PART_CONTENT) { return 'waiting'; }
    if (code === STATUS_AUDIO_REQUESTED) { return 'audio_requested'; }
    if (code === STATUS_SESSION_REQUIRED) { return 'session_required'; }
    return 'failed';
}

function callTranslateOnce(opts: TranslateOpts, liveVoices: boolean, oauthToken: string): Promise<RawDecoded> {
    return ensureVotSession().then(function (s) {
        var reqPath = '/video-translation/translate';
        var body = encodeTranslationRequest({
            url: 'https://youtu.be/' + opts.videoId,
            firstRequest: opts.firstRequest !== false,
            duration: opts.duration && opts.duration > 0 ? opts.duration : DEFAULT_DURATION,
            language: '',
            responseLanguage: opts.lang || 'ru',
            videoTitle: opts.videoTitle || '',
            useLiveVoices: liveVoices
        });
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
        if (liveVoices && oauthToken) {
            hdrs.Authorization = 'OAuth ' + oauthToken;
        }
        return votBinary('POST', YANDEX_ORIGIN + reqPath, body, hdrs, 20000).then(function (resBuf) {
            return decodeProto(resBuf, false);
        });
    });
}

function sameLangResult(lang: string): TranslateResult {
    return {
        status: 'same_language',
        statusCode: -2,
        url: '',
        duration: 0,
        isLivelyVoice: false,
        remainingTime: -1,
        translationId: '',
        language: lang,
        message: '',
        fallbackToStandard: false
    };
}

function putCache(key: string, data: TranslateResult): void {
    if (!translationCache[key]) {
        cacheOrder.push(key);
    }
    translationCache[key] = { data: data, ts: Date.now() };
    while (cacheOrder.length > 30) {
        var oldest = cacheOrder.shift();
        if (oldest) {
            delete translationCache[oldest];
        }
    }
}

export function requestTranslation(opts: TranslateOpts): Promise<TranslateResult> {
    var videoId = String(opts.videoId || '').replace(/^\s+|\s+$/g, '');
    if (!videoId) {
        return Promise.reject(new Error('Missing videoId'));
    }
    var lang = String(opts.lang || 'ru').replace(/^\s+|\s+$/g, '') || 'ru';
    var targetLang = normalizeLangCode(lang);
    var wantLive = !!opts.liveVoices;
    var oauthToken = String(opts.oauthToken || '').replace(/^\s+|\s+$/g, '');
    var effectiveLive = wantLive && !!oauthToken;
    var cacheKey = [videoId, lang, wantLive ? 1 : 0, effectiveLive ? 1 : 0].join('|');

    if (opts.firstRequest !== false && opts.audioLang) {
        var srcLang = normalizeLangCode(opts.audioLang);
        if (srcLang && targetLang && srcLang === targetLang) {
            return Promise.resolve(sameLangResult(srcLang));
        }
    }
    var cached = translationCache[cacheKey];
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return Promise.resolve(cached.data);
    }

    var retrySession = function (res: RawDecoded, useLive: boolean, tok: string): Promise<RawDecoded> {
        if (res.status !== STATUS_SESSION_REQUIRED) {
            return Promise.resolve(res);
        }
        resetVotSession();
        return callTranslateOnce(opts, useLive, tok);
    };

    var fallbackToStandard = false;
    return callTranslateOnce(opts, effectiveLive, oauthToken).then(function (res) {
        return retrySession(res, effectiveLive, oauthToken);
    }).then(function (res) {
        if (effectiveLive && (res.status === STATUS_FAILED || res.status === STATUS_SESSION_REQUIRED)) {
            fallbackToStandard = true;
            return callTranslateOnce(opts, false, '');
        }
        return res;
    }).then(function (res) {
        if (res.language && targetLang && normalizeLangCode(res.language) === targetLang &&
            (res.status !== STATUS_FAILED || /не требуется|совпада/i.test(res.message || ''))) {
            return sameLangResult(res.language);
        }
        var out: TranslateResult = {
            status: statusName(res.status),
            statusCode: res.status,
            url: res.url,
            duration: res.duration,
            isLivelyVoice: res.isLivelyVoice,
            remainingTime: res.remainingTime,
            translationId: res.translationId || '',
            language: res.language || '',
            message: res.message || '',
            fallbackToStandard: fallbackToStandard
        };
        if (out.status === 'finished' && out.url) {
            putCache(cacheKey, out);
        }
        return out;
    });
}
