'use strict';

// Bundled zero-dependency webOS Luna JS service for Yandex VOT proxy and audio uploads.
// Compatible with Node v8.12+ (webOS 5/6) — strictly ES5 syntax, no global URL().

var crypto = require('crypto');
var https = require('https');
var urlMod = require('url');

var COMPONENT_VERSION = '26.8.1.1024';
var YANDEX_ORIGIN = 'https://api.browser.yandex.ru';
var HMAC_KEY = Buffer.from('bt8xH3VOlb4mqf0nqAibnDOoiPlXsisf', 'utf8');
var DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 YaBrowser/24.12.0.0 Safari/537.36';
var CHUNK_SIZE = 4 * 1024 * 1024;
var MAX_UPLOAD_BYTES = 60 * 1024 * 1024;
var MAX_PROXY_BYTES = 2 * 1024 * 1024;
var MAX_AUDIO_CHUNK_BYTES = 10 * 1024 * 1024;
var VISITOR_TTL_MS = 30 * 60 * 1000;
var CPN_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';

var VISIONOS_CLIENTS = [
    { name: 'VISIONOS_1_03', ctx: { clientName: 'VISIONOS', clientVersion: '1.03', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.6.1', hl: 'en', gl: 'US' } },
    { name: 'VISIONOS_1_02', ctx: { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice14,1', osName: 'visionOS', osVersion: '26.6.1', hl: 'en', gl: 'US' } },
    { name: 'VISIONOS_1_06', ctx: { clientName: 'VISIONOS', clientVersion: '1.06', deviceMake: 'Apple', deviceModel: 'RealityDevice14,1', osName: 'visionOS', osVersion: '27.2', hl: 'en', gl: 'US' } }
];

var visitorCache = {};

var ALLOWED_EXACT = {
    'api.browser.yandex.ru': true,
    'oauth.yandex.ru': true,
    'login.yandex.ru': true,
    'www.youtube.com': true
};

var ALLOWED_SUFFIXES = ['.yandex.ru', '.yandex.net', '.googlevideo.com'];

function isAllowedHost(hostname) {
    var h = String(hostname || '').toLowerCase();
    if (!h) {
        return false;
    }
    if (ALLOWED_EXACT[h]) {
        return true;
    }
    for (var i = 0; i < ALLOWED_SUFFIXES.length; i++) {
        var suf = ALLOWED_SUFFIXES[i];
        if (h.length > suf.length && h.slice(-suf.length) === suf) {
            return true;
        }
    }
    return false;
}

function cleanHeaders(rawHeaders, bodyLen) {
    var out = {};
    var hasUa = false;
    if (rawHeaders && typeof rawHeaders === 'object') {
        var keys = Object.keys(rawHeaders);
        for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var lk = String(k).toLowerCase();
            if (lk === 'origin' || lk === 'referer' || lk === 'host' || lk === 'content-length' || lk === 'connection') {
                continue;
            }
            if (lk === 'user-agent') {
                hasUa = true;
            }
            if (rawHeaders[k] !== undefined && rawHeaders[k] !== null) {
                out[k] = String(rawHeaders[k]);
            }
        }
    }
    if (!hasUa) {
        out['User-Agent'] = DEFAULT_UA;
    }
    if (bodyLen > 0) {
        out['Content-Length'] = String(bodyLen);
    }
    return out;
}

function performHttpsRequest(opts, cb) {
    var finished = false;
    function done(err, res) {
        if (finished) {
            return;
        }
        finished = true;
        cb(err, res);
    }

    var rawUrl = String(opts.url || '');
    var parsed = urlMod.parse(rawUrl);
    if (!parsed || parsed.protocol !== 'https:' || !isAllowedHost(parsed.hostname)) {
        done(new Error('Disallowed URL host or protocol: ' + (parsed && parsed.hostname ? parsed.hostname : rawUrl)));
        return;
    }

    var method = String(opts.method || 'GET').toUpperCase();
    var bodyBuf = opts.bodyBuf && Buffer.isBuffer(opts.bodyBuf) && opts.bodyBuf.length > 0 ? opts.bodyBuf : null;
    var maxBytes = opts.maxBytes || MAX_PROXY_BYTES;
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 20000;
    var redirects = Number(opts.redirects) || 0;
    var reqHeaders = cleanHeaders(opts.headers, bodyBuf ? bodyBuf.length : 0);

    var reqOpts = {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 443,
        path: parsed.path || '/',
        method: method,
        headers: reqHeaders
    };

    var req = https.request(reqOpts, function (res) {
        var code = res.statusCode || 0;
        var loc = res.headers && res.headers.location ? String(res.headers.location) : '';
        if ((code === 301 || code === 302 || code === 303 || code === 307 || code === 308) && loc) {
            res.resume();
            if (redirects >= 5) {
                done(new Error('Too many redirects'));
                return;
            }
            var nextUrl = urlMod.resolve(rawUrl, loc);
            var nextMethod = (code === 301 || code === 302 || code === 303) && method === 'POST' ? 'GET' : method;
            performHttpsRequest({
                method: nextMethod,
                url: nextUrl,
                headers: nextMethod === method ? opts.headers : {},
                bodyBuf: nextMethod === method ? bodyBuf : null,
                timeoutMs: timeoutMs,
                maxBytes: maxBytes,
                redirects: redirects + 1
            }, done);
            return;
        }

        var chunks = [];
        var total = 0;
        res.on('data', function (chunk) {
            total += chunk.length;
            if (total > maxBytes) {
                req.abort();
                done(new Error('Response exceeds byte limit'));
                return;
            }
            chunks.push(chunk);
        });
        res.on('end', function () {
            done(null, { status: code, body: Buffer.concat(chunks, total) });
        });
        res.on('error', function (err) {
            done(err);
        });
    });

    req.setTimeout(timeoutMs, function () {
        req.abort();
        done(new Error('HTTPS request timeout'));
    });
    req.on('error', function (err) {
        done(err);
    });
    if (bodyBuf) {
        req.write(bodyBuf);
    }
    req.end();
}

function hmacHex(data) {
    var buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ''), 'utf8');
    return crypto.createHmac('sha256', HMAC_KEY).update(buf).digest('hex');
}

function writeVarint(out, value) {
    var v = value >>> 0;
    while (v > 0x7f) {
        out.push((v & 0x7f) | 0x80);
        v >>>= 7;
    }
    out.push(v);
}

function writeBytes(out, field, bytes) {
    writeVarint(out, (field << 3) | 2);
    writeVarint(out, bytes.length);
    for (var i = 0; i < bytes.length; i++) {
        out.push(bytes[i]);
    }
}

function writeString(out, field, str) {
    writeBytes(out, field, Buffer.from(String(str || ''), 'utf8'));
}

function writeInt(out, field, value) {
    writeVarint(out, field << 3);
    writeVarint(out, value);
}

function encodeEmptyAudioRequest(translationId, url) {
    var audioInfo = [];
    writeString(audioInfo, 1, 'web_api_get_all_generating_urls_data_from_iframe');
    var out = [];
    writeString(out, 1, translationId);
    writeString(out, 2, url);
    writeBytes(out, 6, audioInfo);
    return Buffer.from(out);
}

function encodePartialAudioRequest(translationId, url, fileId, audioPartsLength, version, chunkId, audioData) {
    var partialBuf = [];
    writeInt(partialBuf, 1, chunkId);
    if (audioData && audioData.length > 0) {
        writeBytes(partialBuf, 2, audioData);
    }
    var partialInfo = [];
    writeBytes(partialInfo, 1, partialBuf);
    writeInt(partialInfo, 2, audioPartsLength);
    writeString(partialInfo, 3, fileId);
    writeInt(partialInfo, 4, version);
    var out = [];
    writeString(out, 1, translationId);
    writeString(out, 2, url);
    writeBytes(out, 4, partialInfo);
    return Buffer.from(out);
}

function addCpn(rawUrl) {
    if (!rawUrl || /[?&]cpn=/i.test(rawUrl)) {
        return rawUrl;
    }
    var cpn = '';
    for (var i = 0; i < 16; i++) {
        cpn += CPN_CHARS.charAt(Math.floor(Math.random() * 64));
    }
    return rawUrl + (rawUrl.indexOf('?') !== -1 ? '&' : '?') + 'cpn=' + cpn;
}

function parseClen(rawUrl) {
    var m = /[?&]clen=(\d+)/i.exec(rawUrl || '');
    return m ? Number(m[1]) : 0;
}

function cloneObj(src) {
    var out = {};
    var keys = Object.keys(src || {});
    for (var i = 0; i < keys.length; i++) {
        out[keys[i]] = src[keys[i]];
    }
    return out;
}

function postJsonYT(reqPath, payloadObj, cb) {
    var body = Buffer.from(JSON.stringify(payloadObj), 'utf8');
    performHttpsRequest({
        method: 'POST',
        url: 'https://www.youtube.com' + reqPath,
        headers: { 'Content-Type': 'application/json' },
        bodyBuf: body,
        timeoutMs: 12000,
        maxBytes: MAX_PROXY_BYTES
    }, function (err, res) {
        if (err) {
            cb(err);
            return;
        }
        if (res.status < 200 || res.status >= 300) {
            cb(new Error('Innertube HTTP ' + res.status));
            return;
        }
        try {
            cb(null, JSON.parse(res.body.toString('utf8') || '{}'));
        } catch (e) {
            cb(new Error('Invalid Innertube JSON'));
        }
    });
}

function fetchVisitorId(client, force, cb) {
    var cached = !force ? visitorCache[client.name] : null;
    if (cached && Date.now() - cached.ts < VISITOR_TTL_MS) {
        cb(null, cached.id);
        return;
    }
    postJsonYT('/youtubei/v1/visitor_id?prettyPrint=false', { context: { client: client.ctx } }, function (err, data) {
        if (err) {
            cb(err);
            return;
        }
        var rc = data && data.responseContext;
        var id = rc && typeof rc.visitorData === 'string' ? rc.visitorData : '';
        if (id) {
            visitorCache[client.name] = { id: id, ts: Date.now() };
        }
        cb(null, id);
    });
}

function fetchInnertubePlayer(videoId, client, cb) {
    function attempt(vd, pass) {
        var ctx = cloneObj(client.ctx);
        if (vd) {
            ctx.visitorData = vd;
        }
        postJsonYT('/youtubei/v1/player?prettyPrint=false', {
            videoId: videoId,
            context: { client: ctx },
            contentCheckOk: true,
            racyCheckOk: true
        }, function (err, data) {
            if (err) {
                cb(err);
                return;
            }
            var ps = data && data.playabilityStatus;
            if (ps && ps.status === 'LOGIN_REQUIRED' && pass === 0) {
                fetchVisitorId(client, true, function (vErr, freshVd) {
                    if (vErr) {
                        cb(null, data);
                        return;
                    }
                    attempt(freshVd, 1);
                });
                return;
            }
            cb(null, data);
        });
    }
    fetchVisitorId(client, false, function (err, vd) {
        attempt(err ? '' : vd, 0);
    });
}

function pickAudioFormats(formats) {
    var valid = [];
    for (var i = 0; i < formats.length; i++) {
        var f = formats[i];
        var mime = String(f && f.mimeType || '').toLowerCase();
        if (f && typeof f.url === 'string' && f.url.indexOf('https://') === 0 && mime.indexOf('audio/') === 0) {
            valid.push(f);
        }
    }
    if (!valid.length) {
        return [];
    }
    var hasNonDub = false;
    for (var j = 0; j < valid.length; j++) {
        if (!(valid[j].audioTrack && valid[j].audioTrack.isAutoDubbed)) {
            hasNonDub = true;
            break;
        }
    }
    var pool = hasNonDub ? valid.filter(function (x) { return !(x.audioTrack && x.audioTrack.isAutoDubbed); }) : valid;
    function score(x) {
        var mime = String(x.mimeType || '').toLowerCase();
        var id = String(x.audioTrack && x.audioTrack.id || '');
        var name = String(x.audioTrack && x.audioTrack.displayName || '');
        var orig = !x.audioTrack || /\.4$/i.test(id) || /original/i.test(name) ? 0 : 1;
        var drc = x.isDrc ? 1 : 0;
        var cont = mime.indexOf('audio/webm') === 0 || mime.indexOf('opus') !== -1 ? 0 : (mime.indexOf('audio/mp4') === 0 ? 1 : 2);
        var br = Number(x.bitrate) > 0 ? Number(x.bitrate) : 999999999;
        var lowBr = br >= 40000 ? 0 : 1;
        return [orig, drc, cont, lowBr, br];
    }
    pool.sort(function (a, b) {
        var sa = score(a), sb = score(b);
        for (var k = 0; k < sa.length; k++) {
            if (sa[k] !== sb[k]) {
                return sa[k] - sb[k];
            }
        }
        return 0;
    });
    var seen = {};
    var out = [];
    for (var n = 0; n < pool.length && out.length < 3; n++) {
        var u = String(pool[n].url || '');
        if (!seen[u]) {
            seen[u] = true;
            out.push({ url: u, size: Number(pool[n].contentLength) || parseClen(u) });
        }
    }
    return out;
}

function downloadRange(rawUrl, start, end, cb) {
    var u = addCpn(rawUrl);
    var sep = u.indexOf('?') !== -1 ? '&' : '?';
    performHttpsRequest({
        method: 'GET',
        url: u + sep + 'range=' + start + '-' + end,
        headers: {},
        bodyBuf: null,
        timeoutMs: 45000,
        maxBytes: MAX_AUDIO_CHUNK_BYTES
    }, function (err, res) {
        if (err) {
            cb(err);
            return;
        }
        if (res.status < 200 || res.status >= 300) {
            cb(new Error('Audio download HTTP ' + res.status));
            return;
        }
        cb(null, res.body);
    });
}

function sendAudioPut(bodyBuf, uuid, secretKey, attempt, cb) {
    var reqPath = '/video-translation/audio';
    var td = uuid + ':' + reqPath + ':' + COMPONENT_VERSION;
    performHttpsRequest({
        method: 'PUT',
        url: YANDEX_ORIGIN + reqPath,
        headers: {
            Accept: 'application/x-protobuf',
            'Accept-Language': 'en',
            'Content-Type': 'application/x-protobuf',
            Pragma: 'no-cache',
            'Cache-Control': 'no-cache',
            'Vtrans-Signature': hmacHex(bodyBuf),
            'Sec-Vtrans-Token': hmacHex(td) + ':' + td,
            'Sec-Vtrans-Sk': secretKey
        },
        bodyBuf: bodyBuf,
        timeoutMs: 45000,
        maxBytes: MAX_PROXY_BYTES
    }, function (err, res) {
        var ok = !err && res && res.status >= 200 && res.status < 300;
        if (ok) {
            cb(null);
            return;
        }
        if (attempt >= 2) {
            cb(err || new Error('VOT audio PUT HTTP ' + (res ? res.status : 0)));
            return;
        }
        setTimeout(function () {
            sendAudioPut(bodyBuf, uuid, secretKey, attempt + 1, cb);
        }, 1500);
    });
}

function streamChunksToYandex(url, size, translationId, videoId, uuid, secretKey, cb) {
    var videoUrl = 'https://youtu.be/' + videoId;
    var fileId = 'random-web_mse_proxy-' + String(Math.random()).slice(2, 12);
    var parts = Math.ceil(size / CHUNK_SIZE);
    function step(i) {
        if (i >= parts) {
            cb(null);
            return;
        }
        var start = i * CHUNK_SIZE;
        var end = Math.min(size - 1, start + CHUNK_SIZE - 1);
        downloadRange(url, start, end, function (dErr, chunk) {
            if (dErr) {
                cb(dErr);
                return;
            }
            var amount = i === parts - 1 ? parts : 0;
            var body = encodePartialAudioRequest(translationId, videoUrl, fileId, amount, 1, i, chunk);
            sendAudioPut(body, uuid, secretKey, 0, function (pErr) {
                if (pErr) {
                    cb(pErr);
                    return;
                }
                step(i + 1);
            });
        });
    }
    step(0);
}

function tryUploadCandidate(list, idx, opts, cb) {
    if (idx >= list.length) {
        cb(false);
        return;
    }
    var item = list[idx];
    var size = parseClen(item.url) || Number(item.size) || 0;
    if (!size || size <= 0 || size > MAX_UPLOAD_BYTES) {
        tryUploadCandidate(list, idx + 1, opts, cb);
        return;
    }
    streamChunksToYandex(item.url, size, opts.translationId, opts.videoId, opts.sessionUuid, opts.sessionSecretKey, function (err) {
        if (!err) {
            cb(true);
            return;
        }
        tryUploadCandidate(list, idx + 1, opts, cb);
    });
}

function tryVisionClients(idx, opts, cb) {
    if (idx >= VISIONOS_CLIENTS.length) {
        cb(false);
        return;
    }
    fetchInnertubePlayer(opts.videoId, VISIONOS_CLIENTS[idx], function (err, data) {
        var af = !err && data && data.streamingData && data.streamingData.adaptiveFormats;
        var list = af && af.length ? pickAudioFormats(af) : [];
        if (!list.length) {
            tryVisionClients(idx + 1, opts, cb);
            return;
        }
        tryUploadCandidate(list, 0, opts, function (ok) {
            if (ok) {
                cb(true);
                return;
            }
            tryVisionClients(idx + 1, opts, cb);
        });
    });
}

function runUploadAudio(opts, cb) {
    var nativeList = [];
    if (opts.audioUrl && String(opts.audioUrl).indexOf('https://') === 0) {
        nativeList.push({ url: String(opts.audioUrl), size: Number(opts.audioSize) || parseClen(opts.audioUrl) });
    }
    tryUploadCandidate(nativeList, 0, opts, function (nativeOk) {
        if (nativeOk) {
            cb(null, true);
            return;
        }
        tryVisionClients(0, opts, function (visionOk) {
            if (visionOk) {
                cb(null, true);
                return;
            }
            var emptyBody = encodeEmptyAudioRequest(opts.translationId, 'https://youtu.be/' + opts.videoId);
            sendAudioPut(emptyBody, opts.sessionUuid, opts.sessionSecretKey, 0, function () {
                cb(null, false);
            });
        });
    });
}

function isPermDenied(payload) {
    return !!(payload && payload.returnValue === false &&
        /denied|not allowed|permission/i.test(String(payload.errorText || '')));
}

function selectPipelines(activePipelines, appId) {
    var list = Array.isArray(activePipelines)
        ? activePipelines
        : (activePipelines && Array.isArray(activePipelines.pipelines) ? activePipelines.pipelines : []);
    var byApp = [];
    var byMedia = [];
    var seenApp = {};
    var seenMedia = {};
    var excludedTypes = { tv: true, vtclient: true, avconnector: true };
    for (var i = 0; i < list.length; i++) {
        var p = list[i];
        if (!p || !p.id) {
            continue;
        }
        var pid = String(p.id);
        var curApp = String(p.currentAppId || p.appId || '');
        if (curApp === appId) {
            if (!seenApp[pid]) {
                seenApp[pid] = true;
                byApp.push(pid);
            }
            continue;
        }
        if (excludedTypes[p.type] || String(p.currentAppId || '').indexOf('com.webos.app.hdmi') === 0) {
            continue;
        }
        if (p.type === 'media' || p.type === 'video') {
            if (!seenMedia[pid]) {
                seenMedia[pid] = true;
                byMedia.push(pid);
            }
        }
    }
    return byApp.length ? byApp : byMedia;
}

function selectHardwareInputs(audioStatus) {
    var list = audioStatus && Array.isArray(audioStatus.audio) ? audioStatus.audio : [];
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item || !item.source || !item.sink) {
            continue;
        }
        var src = String(item.source);
        var snk = String(item.sink);
        if (/^(amixer|pcm|alsa|pulse|system|tts|bt|hdmi|atv|dtv)/i.test(src)) {
            continue;
        }
        if (!/^(adec|media)/i.test(src)) {
            continue;
        }
        var key = src + '|' + snk;
        if (!seen[key]) {
            seen[key] = true;
            out.push({ source: src, sink: snk });
        }
    }
    return out;
}

var rememberedMediaIds = {};
var rememberedInputs = {};

function handleSetVolume(service, payload, cb) {
    var num = Number(payload && payload.volume);
    var vol = isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : 100;
    var muted = vol <= 0;
    var appId = (payload && payload.appId) ? String(payload.appId) : 'org.bolli.youtube';

    var pending = 2;
    var pipelinesPayload = null;
    var audioPayload = null;

    function onDiscoveryDone() {
        pending--;
        if (pending > 0) {
            return;
        }
        if (isPermDenied(pipelinesPayload) && isPermDenied(audioPayload)) {
            cb({ returnValue: true, ok: false, needsElevation: true, applied: 0, volume: vol, muted: muted });
            return;
        }

        var discoveredIds = selectPipelines(pipelinesPayload, appId);
        var mediaMap = {};
        var i;
        for (i = 0; i < discoveredIds.length; i++) {
            mediaMap[discoveredIds[i]] = true;
        }
        if (vol < 100) {
            for (i = 0; i < discoveredIds.length; i++) {
                rememberedMediaIds[discoveredIds[i]] = true;
            }
        } else {
            var remKeys = Object.keys(rememberedMediaIds);
            for (i = 0; i < remKeys.length; i++) {
                mediaMap[remKeys[i]] = true;
            }
            rememberedMediaIds = {};
        }
        var mediaIds = Object.keys(mediaMap);

        var discoveredInputs = selectHardwareInputs(audioPayload);
        var inputMap = {};
        for (i = 0; i < discoveredInputs.length; i++) {
            var inp = discoveredInputs[i];
            inputMap[inp.source + '|' + inp.sink] = inp;
        }
        if (vol < 100) {
            for (i = 0; i < discoveredInputs.length; i++) {
                var inp2 = discoveredInputs[i];
                rememberedInputs[inp2.source + '|' + inp2.sink] = inp2;
            }
        } else {
            var remInKeys = Object.keys(rememberedInputs);
            for (i = 0; i < remInKeys.length; i++) {
                var rk = remInKeys[i];
                inputMap[rk] = rememberedInputs[rk];
            }
            rememberedInputs = {};
        }
        var inputKeys = Object.keys(inputMap);
        var totalTargets = mediaIds.length + inputKeys.length;

        if (totalTargets === 0) {
            cb({ returnValue: true, ok: true, applied: 0, volume: vol, muted: muted });
            return;
        }

        var callsLeft = mediaIds.length * 2 + inputKeys.length * 2;
        var finished = false;
        function onSetDone() {
            callsLeft--;
            if (callsLeft <= 0 && !finished) {
                finished = true;
                cb({ returnValue: true, ok: true, applied: totalTargets, volume: vol, muted: muted });
            }
        }

        for (i = 0; i < mediaIds.length; i++) {
            var mediaId = mediaIds[i];
            service.call('luna://com.webos.media/setVolume', {
                mediaId: mediaId,
                volume: vol,
                ease: { duration: 20, type: 'Linear' }
            }, onSetDone);
            service.call('luna://com.webos.media/setAudioMute', {
                mediaId: mediaId,
                isMuteOn: muted
            }, onSetDone);
        }
        for (i = 0; i < inputKeys.length; i++) {
            var target = inputMap[inputKeys[i]];
            service.call('luna://com.webos.service.audiooutput/audio/setInputVolume', {
                source: target.source,
                sink: target.sink,
                volume: vol
            }, onSetDone);
            service.call('luna://com.webos.service.audiooutput/audio/mute', {
                source: target.source,
                sink: target.sink,
                mute: muted
            }, onSetDone);
        }
    }

    service.call('luna://com.webos.media/getActivePipelines', {}, function (res) {
        pipelinesPayload = res && res.payload !== undefined ? res.payload : null;
        onDiscoveryDone();
    });
    service.call('luna://com.webos.service.audiooutput/audio/getStatus', {}, function (res) {
        audioPayload = res && res.payload !== undefined ? res.payload : null;
        onDiscoveryDone();
    });
}

var Service = null;
try {
    Service = require('webos-service');
} catch (e) {
    Service = null;
}

if (Service) {
    process.on('uncaughtException', function (err) {
        console.error('[vot-service] uncaughtException:', err && err.message ? err.message : err);
    });
    process.on('unhandledRejection', function (reason) {
        console.error('[vot-service] unhandledRejection:', reason && reason.message ? reason.message : reason);
    });
    var pkgInfo = require('./package.json');
    var service = new Service(pkgInfo.name, null, { idleTimer: 60 });
    var isElevated = typeof process.getuid === 'function' && process.getuid() === 0;

    service.register('ping', function (message) {
        message.respond({ returnValue: true, ok: true, version: pkgInfo.version, elevated: isElevated });
    });

    service.register('keepalive', function (message) {
        message.respond({ returnValue: true, subscribed: !!message.isSubscription, ok: true });
    }, function () {
        // Subscription cancelled when caller app closes; idleTimer stops the service cleanly.
    });

    service.register('restart', function (message) {
        message.respond({ returnValue: true, restarting: true });
        setTimeout(function () {
            process.exit(0);
        }, 100);
    });

    service.register('setVolume', function (message) {
        handleSetVolume(service, (message && message.payload) || {}, function (out) {
            message.respond(out);
        });
    });

    service.register('request', function (message) {
        var p = (message && message.payload) || {};
        var bodyBuf = p.bodyBase64 ? Buffer.from(String(p.bodyBase64), 'base64') : null;
        performHttpsRequest({
            method: p.method || 'GET',
            url: p.url || '',
            headers: p.headers || {},
            bodyBuf: bodyBuf,
            timeoutMs: Number(p.timeoutMs) || 20000,
            maxBytes: MAX_PROXY_BYTES
        }, function (err, res) {
            if (err) {
                message.respond({ returnValue: false, errorText: err.message || 'request failed' });
                return;
            }
            message.respond({
                returnValue: true,
                status: res.status,
                bodyBase64: res.body.toString('base64')
            });
        });
    });

    service.register('uploadAudio', function (message) {
        var p = (message && message.payload) || {};
        if (!p.videoId || !p.translationId || !p.sessionUuid || !p.sessionSecretKey) {
            message.respond({ returnValue: false, errorText: 'Missing upload parameters' });
            return;
        }
        runUploadAudio({
            videoId: String(p.videoId),
            translationId: String(p.translationId),
            audioUrl: p.audioUrl ? String(p.audioUrl) : '',
            audioSize: Number(p.audioSize) || 0,
            sessionUuid: String(p.sessionUuid),
            sessionSecretKey: String(p.sessionSecretKey)
        }, function (err, ok) {
            if (err) {
                message.respond({ returnValue: false, errorText: err.message || 'upload failed' });
                return;
            }
            message.respond({ returnValue: true, ok: !!ok });
        });
    });
}

module.exports = {
    isAllowedHost: isAllowedHost,
    cleanHeaders: cleanHeaders,
    hmacHex: hmacHex,
    encodeEmptyAudioRequest: encodeEmptyAudioRequest,
    encodePartialAudioRequest: encodePartialAudioRequest,
    performHttpsRequest: performHttpsRequest,
    runUploadAudio: runUploadAudio,
    selectPipelines: selectPipelines,
    selectHardwareInputs: selectHardwareInputs
};
