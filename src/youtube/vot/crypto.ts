// Pure ES5 UTF-8, HMAC-SHA256 hex, base64url, and random hex helpers reusing api/sha256.ts.

import { hmacSha256, sha256 } from '../api/sha256.js';

export function utf8Bytes(str: string): Uint8Array {
    var s = String(str);
    var bytes: number[] = [];
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c < 0x80) {
            bytes.push(c);
        } else if (c < 0x800) {
            bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            var next = s.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                var cp = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
                bytes.push(
                    0xf0 | (cp >> 18),
                    0x80 | ((cp >> 12) & 0x3f),
                    0x80 | ((cp >> 6) & 0x3f),
                    0x80 | (cp & 0x3f)
                );
                i++;
            } else {
                bytes.push(0xef, 0xbf, 0xbd);
            }
        } else {
            bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
    }
    return new Uint8Array(bytes);
}

export function bytesToUtf8(bytes: Uint8Array): string {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
        var b0 = bytes[i++];
        if (b0 < 0x80) {
            out += String.fromCharCode(b0);
        } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
            var b1 = bytes[i++];
            out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
        } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
            var b2 = bytes[i++];
            var b3 = bytes[i++];
            out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
        } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
            var c1 = bytes[i++];
            var c2 = bytes[i++];
            var c3 = bytes[i++];
            var cp = ((b0 & 0x07) << 18) | ((c1 & 0x3f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f);
            cp -= 0x10000;
            out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        }
    }
    return out;
}

export function bytesToHex(bytes: Uint8Array): string {
    var hex = '';
    for (var i = 0; i < bytes.length; i++) {
        var h = bytes[i].toString(16);
        hex += h.length < 2 ? '0' + h : h;
    }
    return hex;
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
    return sha256(data);
}

export function hmacSha256Hex(keyBytes: Uint8Array, data: Uint8Array): string {
    return bytesToHex(hmacSha256(keyBytes, data));
}

export function base64Url(bytes: Uint8Array): string {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomHex(byteLen: number): string {
    var arr = new Uint8Array(byteLen);
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.getRandomValues === 'function') {
        c.getRandomValues(arr);
    } else {
        for (var i = 0; i < byteLen; i++) {
            arr[i] = Math.floor(Math.random() * 256);
        }
    }
    return bytesToHex(arr);
}

var B64_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
    var out = '';
    var len = bytes.length;
    for (var i = 0; i < len; i += 3) {
        var b0 = bytes[i];
        var has1 = i + 1 < len;
        var has2 = i + 2 < len;
        var b1 = has1 ? bytes[i + 1] : 0;
        var b2 = has2 ? bytes[i + 2] : 0;
        var n = (b0 << 16) | (b1 << 8) | b2;
        out += B64_ALPHA.charAt((n >>> 18) & 63);
        out += B64_ALPHA.charAt((n >>> 12) & 63);
        out += has1 ? B64_ALPHA.charAt((n >>> 6) & 63) : '=';
        out += has2 ? B64_ALPHA.charAt(n & 63) : '=';
    }
    return out;
}

export function base64ToBytes(b64: string): Uint8Array {
    var clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '').replace(/=+$/, '');
    var out: number[] = [];
    for (var i = 0; i < clean.length; i += 4) {
        var c0 = B64_ALPHA.indexOf(clean.charAt(i));
        var c1 = i + 1 < clean.length ? B64_ALPHA.indexOf(clean.charAt(i + 1)) : -1;
        var c2 = i + 2 < clean.length ? B64_ALPHA.indexOf(clean.charAt(i + 2)) : -1;
        var c3 = i + 3 < clean.length ? B64_ALPHA.indexOf(clean.charAt(i + 3)) : -1;
        if (c0 < 0 || c1 < 0) {
            break;
        }
        out.push(((c0 << 2) | (c1 >>> 4)) & 0xff);
        if (c2 >= 0) {
            out.push((((c1 & 15) << 4) | (c2 >>> 2)) & 0xff);
            if (c3 >= 0) {
                out.push((((c2 & 3) << 6) | c3) & 0xff);
            }
        }
    }
    return new Uint8Array(out);
}
