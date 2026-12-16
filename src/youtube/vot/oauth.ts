// Yandex OAuth 2.0 PKCE sign-in helpers for VOT Lively Voices.

import { setVotPref } from './config.js';
import { base64Url, bytesToUtf8, randomHex, sha256Bytes, utf8Bytes } from './crypto.js';
import { vt } from './i18n.js';
import { hasVotService, votRequest } from './protocol.js';

export var YANDEX_CLIENT_ID = '1666fbe22f3749c581002a4f97b2592d';
export var YANDEX_REDIRECT_URI = 'https://oauth.yandex.ru/verification_code';
export var YANDEX_AUTH_URL = 'https://oauth.yandex.ru/authorize';
var DEFAULT_TOKEN_TTL_MS = 31534180000;

export interface AuthSession {
    authUrl: string;
    codeVerifier: string;
}

export function createAuthSession(): AuthSession {
    var codeVerifier = randomHex(32);
    var challenge = base64Url(sha256Bytes(utf8Bytes(codeVerifier)));
    var authUrl = YANDEX_AUTH_URL +
        '?response_type=code' +
        '&client_id=' + encodeURIComponent(YANDEX_CLIENT_ID) +
        '&redirect_uri=' + encodeURIComponent(YANDEX_REDIRECT_URI) +
        '&code_challenge=' + encodeURIComponent(challenge) +
        '&code_challenge_method=S256';
    return { authUrl: authUrl, codeVerifier: codeVerifier };
}

function xhrJson(method: string, url: string, headers: { [name: string]: string }, body: string | null): Promise<{ status: number; data: { [k: string]: unknown } }> {
    if (hasVotService()) {
        return votRequest(method, url, body ? utf8Bytes(body) : null, headers, 15000).then(function (res) {
            var parsed: { [k: string]: unknown } = {};
            try {
                parsed = JSON.parse(bytesToUtf8(res.bytes) || '{}');
            } catch (e) {
                parsed = {};
            }
            return { status: res.status, data: parsed };
        });
    }
    return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, url, true);
        xhr.timeout = 15000;
        for (var k in headers) {
            xhr.setRequestHeader(k, headers[k]);
        }
        xhr.onload = function () {
            var parsed: { [k: string]: unknown } = {};
            try {
                parsed = JSON.parse(xhr.responseText || '{}');
            } catch (e) {
                parsed = {};
            }
            resolve({ status: xhr.status, data: parsed });
        };
        xhr.onerror = function () { reject(new Error('Yandex OAuth network error')); };
        xhr.ontimeout = function () { reject(new Error('Yandex OAuth timeout')); };
        xhr.send(body);
    });
}

function exchangeCode(code: string, codeVerifier: string): Promise<{ token: string; expiresIn: number }> {
    if (code.indexOf('y0_') === 0 || code.length > 20) {
        return Promise.resolve({ token: code, expiresIn: 0 });
    }
    var form = 'grant_type=authorization_code' +
        '&code=' + encodeURIComponent(code) +
        '&client_id=' + encodeURIComponent(YANDEX_CLIENT_ID) +
        '&code_verifier=' + encodeURIComponent(codeVerifier) +
        '&redirect_uri=' + encodeURIComponent(YANDEX_REDIRECT_URI);
    return xhrJson('POST', 'https://oauth.yandex.ru/token', {
        'Content-Type': 'application/x-www-form-urlencoded'
    }, form).then(function (res) {
        var tok = typeof res.data.access_token === 'string' ? res.data.access_token : '';
        if (!tok) {
            var msg = String(res.data.error_description || res.data.error || ('HTTP ' + res.status));
            throw new Error(msg);
        }
        return { token: tok, expiresIn: Number(res.data.expires_in) || 0 };
    });
}

export function exchangeCodeOrToken(rawCode: string, codeVerifier: string): Promise<{ user: string }> {
    var code = String(rawCode || '').replace(/^\s+|\s+$/g, '');
    if (!code) {
        return Promise.reject(new Error(vt('modalNeedCode')));
    }
    return exchangeCode(code, codeVerifier).then(function (got) {
        return xhrJson('GET', 'https://login.yandex.ru/info?format=json', {
            Authorization: 'OAuth ' + got.token
        }, null).then(function (info) {
            if (info.status < 200 || info.status >= 300 || info.data.status === 'error') {
                throw new Error(String(info.data.message || ('Yandex profile HTTP ' + info.status)));
            }
            var user = String(info.data.display_name || info.data.real_name || info.data.login || info.data.default_email || 'Yandex');
            var ttl = got.expiresIn > 0 ? got.expiresIn * 1000 : DEFAULT_TOKEN_TTL_MS;
            setVotPref({
                oauthToken: got.token,
                oauthUser: user,
                oauthExpiresAt: Date.now() + ttl
            });
            return { user: user };
        });
    });
}
