'use strict';

// Bundled zero-dependency webOS Luna JS service for Yandex VOT proxy and audio uploads.
// Compatible with Node v8.12+ (webOS 5/6) — strictly ES5 syntax, no global URL().

var crypto = require('crypto');
var https = require('https');
var tls = require('tls');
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
    'www.youtube.com': true,
    'translate.googleapis.com': true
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

var EDGE_HOST = 'speech.platform.bing.com';
var EDGE_TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
var EDGE_SEC_MS_GEC_VERSION = '2-143.0.3650.75';
var EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
var EDGE_AUDIO_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
var EDGE_EPOCH_SEC = 11644473600;
var EDGE_IDLE_MS = 20000;
var EDGE_REQ_TIMEOUT_MS = 15000;
var EDGE_INITIAL = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
var EDGE_PARTIAL_STATE = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
var EDGE_PARTIAL_SCHED = [
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564
];
var EDGE_K = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2
];
var EDGE_CS64 = [
    [0xE82E91B1, 0xB32700D0], [0x44DE24C6, 0x88DFF51D], [0x3BEB65BC, 0x29514038], [0xC89C5933, 0xB328CBDF],
    [0x8D1EC211, 0xD405B4D5], [0x314EF5D5, 0x26E55F3C], [0xE92491B1, 0x607801C6], [0xF0A5B9D5, 0x82B2C1FB],
    [0x06064CF3, 0xFA51A3DA], [0xDA79FA60, 0x207CC464], [0xBED20560, 0x3C3C74F3], [0x89F9C9F8, 0xD2D14B61],
    [0x35FA38C6, 0xBB04A2C1], [0xCB49E3C6, 0xC5626167]
];
var EDGE_ADJ = 0xC9DC06A7;

function imul32(a, b) {
    return Math.imul ? Math.imul(a, b) : (((a & 0xffff) * b) + ((((a >>> 16) * b) & 0xffff) << 16)) | 0;
}

function edgeRor(v, n) {
    return (v >>> n) | (v << (32 - n));
}

function edgeRol(v, n) {
    return (v << n) | (v >>> (32 - n));
}

function edgeSig0(v) {
    return edgeRor(v, 7) ^ edgeRor(v, 18) ^ (v >>> 3);
}

function edgeSig1(v) {
    return edgeRor(v, 17) ^ edgeRor(v, 19) ^ (v >>> 10);
}

function edgeExpand(w, first) {
    for (var i = first; i < 64; i++) {
        w[i] = (edgeSig1(w[i - 2]) + w[i - 7] + edgeSig0(w[i - 15]) + w[i - 16]) | 0;
    }
}

function edgeRounds(st, w, start) {
    var a = st[0], b = st[1], c = st[2], d = st[3];
    var e = st[4], f = st[5], g = st[6], h = st[7];
    for (var i = start; i < 64; i++) {
        var s1 = edgeRor(e, 6) ^ edgeRor(e, 11) ^ edgeRor(e, 25);
        var kVal = (i === 14 && start === 14) ? EDGE_ADJ : EDGE_K[i];
        var t1 = (h + s1 + (g ^ (e & (f ^ g))) + kVal + w[i]) | 0;
        var s0 = edgeRor(a, 2) ^ edgeRor(a, 13) ^ edgeRor(a, 22);
        var t2 = (s0 + ((a & b) | (c & (a | b)))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    return [a, b, c, d, e, f, g, h];
}

function edgeHexLE(v) {
    var b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    return b.toString('hex').toUpperCase();
}

function generateEdgeSecMsGec(unixMs, trustedToken) {
    var sec = Math.floor(Number(unixMs) / 1000) + EDGE_EPOCH_SEC;
    var rounded = Math.floor(sec / 300) * 300;
    var data = Buffer.from(String(rounded) + '0000000' + String(trustedToken || EDGE_TRUSTED_TOKEN), 'ascii');
    var totalLen = 57 + data.length;
    var tail = data.length - 7;
    var zeros = ((55 - totalLen) % 64 + 64) % 64;
    var padded = Buffer.alloc(tail + 1 + zeros + 8);
    data.copy(padded, 0, 7, data.length);
    padded[tail] = 0x80;
    var bits = totalLen * 8;
    padded.writeUInt32BE(Math.floor(bits / 0x100000000), padded.length - 8);
    padded.writeUInt32BE(bits >>> 0, padded.length - 4);

    var w0 = new Array(64);
    var i;
    for (i = 0; i < 14; i++) { w0[i] = EDGE_PARTIAL_SCHED[i]; }
    w0[14] = ((data[0] & 255) << 16) | ((data[1] & 255) << 8) | (data[2] & 255);
    w0[15] = data.readInt32BE(3);
    for (i = 16; i < 30; i++) {
        var val = EDGE_PARTIAL_SCHED[i - 16];
        var x1 = edgeSig1(w0[i - 2]);
        val = (val + (i === 16 ? (x1 ^ 0x000B92C0) : x1)) | 0;
        if (i - 7 >= 14) { val = (val + w0[i - 7]) | 0; }
        if (i - 15 >= 14) { val = (val + (edgeSig0(w0[i - 15]) ^ 0x059C0B80)) | 0; }
        w0[i] = val;
    }
    w0[30] = (edgeSig1(w0[28]) + w0[23] + edgeSig0(w0[15]) + w0[14] + EDGE_ADJ - EDGE_K[14]) | 0;
    edgeExpand(w0, 31);
    var wk0 = edgeRounds(EDGE_PARTIAL_STATE, w0, 14);
    var st = new Array(8);
    for (i = 0; i < 8; i++) { st[i] = (EDGE_INITIAL[i] + wk0[i]) | 0; }
    for (var pos = 0; pos < padded.length; pos += 64) {
        var wb = new Array(64);
        for (i = 0; i < 16; i++) { wb[i] = padded.readInt32BE(pos + i * 4); }
        edgeExpand(wb, 16);
        var wkb = edgeRounds(st, wb, 0);
        for (i = 0; i < 8; i++) { st[i] = (st[i] + wkb[i]) | 0; }
    }
    var digest = Buffer.alloc(32);
    for (i = 0; i < 8; i++) { digest.writeUInt32BE(st[i] >>> 0, i * 4); }

    var keyA = (digest.readInt32LE(0) | 1) | 0;
    var keyB = (digest.readInt32LE(4) | 1) | 0;
    var fA = imul32(keyA, 0x82893933);
    var fB = imul32(keyB, 0x82893933);
    var pref = Buffer.alloc(data.length + 1);
    data.copy(pref, 1, 0, data.length);
    var wc = Math.ceil(pref.length / 4);
    if (wc % 2 !== 0) { wc++; }
    var total = 14 + wc;
    var terms = new Array(total);
    var offs = new Array(total);
    for (i = 0; i < 14; i++) {
        terms[i] = imul32(EDGE_CS64[i][0], i % 2 === 0 ? fA : fB);
        offs[i] = EDGE_CS64[i][1] | 0;
    }
    for (i = 0; i < wc; i++) {
        var word = 0;
        for (var j = 0; j < 4; j++) {
            var idx = i * 4 + j;
            if (idx < pref.length) { word |= (pref[idx] & 255) << (8 * j); }
        }
        var term = imul32(word, i % 2 === 0 ? keyA : keyB);
        var off = imul32(edgeRol(word, 16), i % 2 === 0 ? 0xEF0569FB : 0xC31713DB);
        if (i === 0) {
            term = (term + imul32(0xF2F90B1A, fA)) | 0;
            off = (off + 0x0B1A0000) | 0;
        }
        terms[14 + i] = term;
        offs[14 + i] = off;
    }
    var swapAcc = 0, swapLast = 0, cState = 0, acc = 0;
    for (i = 0; i < total; i += 2) {
        var tx = terms[i], ty = terms[i + 1];
        var q = imul32(edgeRol((offs[i] + tx) | 0, 16), 0x76F50F34);
        swapAcc = (swapAcc + imul32(edgeRol(q, 16), 0xC3EFEA97) + q) | 0;
        q = imul32(edgeRol((offs[i + 1] + ty) | 0, 16), 0x1881CE3C);
        swapLast = (imul32(edgeRol(q, 16), 0x35BD1EC9) + q) | 0;
        swapAcc = (swapAcc + swapLast) | 0;
        cState = (imul32(cState, keyA) + tx) | 0;
        cState = imul32(edgeRol(cState, 16), 0xCF98B111);
        cState = imul32(edgeRol(cState, 16), 0x87085B9F);
        cState = imul32(edgeRol(cState, 16), 0x12CEB96D);
        cState = imul32(edgeRol(cState, 16), 0x257E1D83);
        acc = (acc + cState) | 0;
        var t = (imul32(cState, keyB) + ty) | 0;
        t = imul32(edgeRol(t, 16), 0xA27416F5);
        t = imul32(edgeRol(t, 16), 0xD38396FF);
        cState = imul32(edgeRol(imul32(edgeRol(t, 16), 0x7C932B89), 16), 0xBFA49F69);
        acc = (acc + cState) | 0;
    }
    return edgeHexLE(swapLast ^ cState) + edgeHexLE(swapAcc ^ acc) + '-' + digest.toString('hex').toUpperCase();
}

function escapeXmlEdge(text) {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/'/g, '&apos;')
        .replace(/"/g, '&quot;');
}

function buildEdgeSsml(text, voice, lang) {
    var v = String(voice || 'ru-RU-DmitryNeural');
    var l = String(lang || '');
    if (!l) {
        var parts = v.split('-');
        l = parts.length >= 2 ? (parts[0] + '-' + parts[1]) : 'ru-RU';
    }
    return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='" +
        escapeXmlEdge(l) + "'><voice name='" + escapeXmlEdge(v) + "'>" + escapeXmlEdge(text) + '</voice></speak>';
}

var edgeSock = null;
var edgeUpgraded = false;
var edgeConfigSent = false;
var edgeLastUse = 0;
var edgeRecvBuf = Buffer.alloc(0);
var edgeActive = null;
var edgeQueue = [];

function edgeUuidHex() {
    return crypto.randomBytes(16).toString('hex');
}

function edgeWsTextFrame(text) {
    var payload = Buffer.from(String(text || ''), 'utf8');
    var mask = crypto.randomBytes(4);
    var len = payload.length;
    var hdr;
    if (len < 126) {
        hdr = Buffer.alloc(2);
        hdr[0] = 0x81;
        hdr[1] = 0x80 | len;
    } else if (len < 65536) {
        hdr = Buffer.alloc(4);
        hdr[0] = 0x81;
        hdr[1] = 0x80 | 126;
        hdr.writeUInt16BE(len, 2);
    } else {
        hdr = Buffer.alloc(10);
        hdr[0] = 0x81;
        hdr[1] = 0x80 | 127;
        hdr.writeUInt32BE(0, 2);
        hdr.writeUInt32BE(len >>> 0, 6);
    }
    var masked = Buffer.alloc(len);
    for (var i = 0; i < len; i++) {
        masked[i] = payload[i] ^ mask[i % 4];
    }
    return Buffer.concat([hdr, mask, masked]);
}

function closeEdgeSocket(err) {
    var sock = edgeSock;
    edgeSock = null;
    edgeUpgraded = false;
    edgeConfigSent = false;
    edgeRecvBuf = Buffer.alloc(0);
    if (sock) {
        try { sock.removeAllListeners(); sock.destroy(); } catch (e) { /* ignore */ }
    }
    var cur = edgeActive;
    edgeActive = null;
    if (cur) {
        if (cur.timer) { clearTimeout(cur.timer); cur.timer = null; }
        cur.fail(err || new Error('Edge TTS socket closed'));
    }
    if (!edgeActive && edgeQueue.length > 0) {
        setTimeout(pumpEdgeQueue, 0);
    }
}

function sendEdgeTurn(req) {
    if (!edgeSock || !edgeUpgraded) {
        return;
    }
    var ts = new Date().toISOString();
    var reqId = edgeUuidHex();
    if (!edgeConfigSent) {
        edgeConfigSent = true;
        var cfgMsg = 'Path: speech.config\r\n' +
            'Content-Type: application/json; charset=utf-8\r\n' +
            'X-Timestamp: ' + ts + '\r\n\r\n' +
            '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"' + EDGE_AUDIO_FORMAT + '"}}}}';
        edgeSock.write(edgeWsTextFrame(cfgMsg));
    }
    var ssmlMsg = 'Path: ssml\r\n' +
        'X-RequestId: ' + reqId + '\r\n' +
        'X-Timestamp: ' + ts + '\r\n' +
        'Content-Type: application/ssml+xml\r\n\r\n' +
        buildEdgeSsml(req.text, req.voice, req.lang);
    edgeSock.write(edgeWsTextFrame(ssmlMsg));
}

function finishEdgeActive(err, audioBuf) {
    var cur = edgeActive;
    edgeActive = null;
    if (!cur) {
        return;
    }
    if (cur.timer) { clearTimeout(cur.timer); cur.timer = null; }
    if (!err) {
        edgeLastUse = Date.now();
        cur.done(null, audioBuf);
    } else {
        cur.fail(err);
    }
    pumpEdgeQueue();
}

function drainEdgeFrames() {
    while (edgeRecvBuf.length >= 2) {
        var b0 = edgeRecvBuf[0];
        var b1 = edgeRecvBuf[1];
        var opcode = b0 & 0x0F;
        var masked = (b1 & 0x80) !== 0;
        var len = b1 & 0x7F;
        var off = 2;
        if (len === 126) {
            if (edgeRecvBuf.length < 4) { return; }
            len = edgeRecvBuf.readUInt16BE(2);
            off = 4;
        } else if (len === 127) {
            if (edgeRecvBuf.length < 10) { return; }
            var hi = edgeRecvBuf.readUInt32BE(2);
            var lo = edgeRecvBuf.readUInt32BE(6);
            if (hi !== 0 || lo > 8 * 1024 * 1024) {
                closeEdgeSocket(new Error('Edge TTS frame too large'));
                return;
            }
            len = lo;
            off = 10;
        }
        if (len > 8 * 1024 * 1024) {
            closeEdgeSocket(new Error('Edge TTS frame too large'));
            return;
        }
        var maskOff = off;
        if (masked) { off += 4; }
        if (edgeRecvBuf.length < off + len) { return; }
        var payload = Buffer.from(edgeRecvBuf.slice(off, off + len));
        if (masked) {
            for (var i = 0; i < len; i++) {
                payload[i] ^= edgeRecvBuf[maskOff + (i % 4)];
            }
        }
        edgeRecvBuf = edgeRecvBuf.slice(off + len);
        if (opcode === 0x8) {
            closeEdgeSocket(new Error('Edge TTS closed before turn.end'));
            return;
        }
        if (opcode === 0x1 && edgeActive) {
            var txt = payload.toString('utf8');
            if (txt.indexOf('Path:turn.end') >= 0) {
                var out = Buffer.concat(edgeActive.chunks);
                if (out.length === 0) {
                    finishEdgeActive(new Error('Edge TTS returned no audio'));
                } else {
                    finishEdgeActive(null, out);
                }
            }
        } else if (opcode === 0x2 && payload.length > 2 && edgeActive) {
            var hdrLen = payload.readUInt16BE(0);
            if (2 + hdrLen < payload.length) {
                edgeActive.chunks.push(payload.slice(2 + hdrLen));
            }
        }
    }
}

function onEdgeData(chunk) {
    edgeRecvBuf = edgeRecvBuf.length > 0 ? Buffer.concat([edgeRecvBuf, chunk]) : chunk;
    if (!edgeUpgraded) {
        var idx = edgeRecvBuf.indexOf('\r\n\r\n');
        if (idx < 0) {
            if (edgeRecvBuf.length > 16384) {
                closeEdgeSocket(new Error('Edge TTS upgrade headers too large'));
            }
            return;
        }
        var hdrStr = edgeRecvBuf.slice(0, idx).toString('ascii');
        edgeRecvBuf = edgeRecvBuf.slice(idx + 4);
        if (hdrStr.indexOf('HTTP/1.1 101 ') !== 0) {
            closeEdgeSocket(new Error('Edge TTS upgrade failed: ' + hdrStr.slice(0, 120)));
            return;
        }
        edgeUpgraded = true;
        edgeLastUse = Date.now();
        if (edgeActive) {
            sendEdgeTurn(edgeActive);
        }
    }
    drainEdgeFrames();
}

function openEdgeSocket() {
    var connId = edgeUuidHex();
    var muid = edgeUuidHex().toUpperCase();
    var wsKey = crypto.randomBytes(16).toString('base64');
    var gec = generateEdgeSecMsGec(Date.now(), EDGE_TRUSTED_TOKEN);
    var path = '/consumer/speech/synthesize/readaloud/edge/v1' +
        '?TrustedClientToken=' + EDGE_TRUSTED_TOKEN +
        '&ConnectionId=' + connId +
        '&Sec-MS-GEC=' + gec +
        '&Sec-MS-GEC-Version=' + EDGE_SEC_MS_GEC_VERSION;
    var req = 'GET ' + path + ' HTTP/1.1\r\n' +
        'Host: ' + EDGE_HOST + '\r\n' +
        'Pragma: no-cache\r\n' +
        'Cache-Control: no-cache\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Key: ' + wsKey + '\r\n' +
        'Sec-WebSocket-Version: 13\r\n' +
        'Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold\r\n' +
        'Accept-Language: en-US,en;q=0.9\r\n' +
        'User-Agent: ' + EDGE_UA + '\r\n' +
        'Cookie: muid=' + muid + '\r\n\r\n';
    edgeUpgraded = false;
    edgeConfigSent = false;
    edgeRecvBuf = Buffer.alloc(0);
    var sock = tls.connect({ host: EDGE_HOST, port: 443, servername: EDGE_HOST, family: 4 }, function () {
        if (edgeSock === sock) {
            sock.write(req, 'ascii');
        }
    });
    edgeSock = sock;
    sock.on('data', function (chunk) {
        if (edgeSock === sock) { onEdgeData(chunk); }
    });
    sock.on('error', function (err) {
        if (edgeSock === sock) { closeEdgeSocket(err); }
    });
    sock.on('close', function () {
        if (edgeSock === sock) { closeEdgeSocket(new Error('Edge TTS socket closed')); }
    });
}

function pumpEdgeQueue() {
    if (edgeActive || edgeQueue.length === 0) {
        return;
    }
    if (edgeSock && edgeUpgraded && (Date.now() - edgeLastUse > EDGE_IDLE_MS)) {
        closeEdgeSocket(null);
    }
    var req = edgeQueue.shift();
    edgeActive = req;
    req.chunks = [];
    req.timer = setTimeout(function () {
        closeEdgeSocket(new Error('Edge TTS timeout'));
    }, EDGE_REQ_TIMEOUT_MS);
    if (edgeSock && edgeUpgraded) {
        sendEdgeTurn(req);
    } else if (!edgeSock) {
        openEdgeSocket();
    }
}

function edgeFallbackVoice(voice) {
    var v = String(voice || '');
    if (v.indexOf('MultilingualNeural') >= 0) {
        return '';
    }
    if (/Dmitry|Ostap|Daulet|Guy|Male/i.test(v)) {
        return 'en-US-BrianMultilingualNeural';
    }
    return 'en-US-AvaMultilingualNeural';
}

function synthesizeEdgeTts(text, voice, lang, cb) {
    var attempt = 0;
    var fbVoice = edgeFallbackVoice(voice);
    function runOnce() {
        attempt++;
        var useVoice = (attempt >= 3 && fbVoice) ? fbVoice : voice;
        var useLang = lang || 'ru-RU';
        var finished = false;
        edgeQueue.push({
            text: text,
            voice: useVoice,
            lang: useLang,
            done: function (err, buf) {
                if (finished) { return; }
                finished = true;
                cb(err, buf);
            },
            fail: function (err) {
                if (finished) { return; }
                finished = true;
                var maxAttempts = fbVoice ? 3 : 2;
                if (attempt < maxAttempts) {
                    setTimeout(runOnce, 150);
                } else {
                    cb(err);
                }
            }
        });
        pumpEdgeQueue();
    }
    runOnce();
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

    service.register('edgeTts', function (message) {
        var p = (message && message.payload) || {};
        if (!p.text || !p.voice) {
            message.respond({ returnValue: false, errorText: 'Missing text or voice' });
            return;
        }
        synthesizeEdgeTts(String(p.text), String(p.voice), p.lang ? String(p.lang) : '', function (err, buf) {
            if (err) {
                message.respond({ returnValue: false, errorText: err.message || 'edgeTts failed' });
                return;
            }
            message.respond({
                returnValue: true,
                audioBase64: buf.toString('base64'),
                bytes: buf.length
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
    selectHardwareInputs: selectHardwareInputs,
    generateEdgeSecMsGec: generateEdgeSecMsGec,
    buildEdgeSsml: buildEdgeSsml
};
