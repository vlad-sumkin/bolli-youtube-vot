// Pure ES5 caption fetcher, JSON3 sentence merger, and Google Translate client for backup Google VOT mode.

import { bytesToUtf8 } from './crypto.js';
import { normalizeLangCode, votRequest } from './protocol.js';

export interface CaptionTrackRef {
    url: string;
    language: string;
    kind: string;
}

export interface GoogleSegment {
    startSec: number;
    endSec: number;
    origText: string;
    text: string;
    translated: boolean;
}

export interface TranscriptResult {
    segments: GoogleSegment[];
    sourceLang: string;
    needsTranslation: boolean;
}

var MAX_SENTENCE_CHARS = 280;
var MAX_SENTENCE_GAP_MS = 1500;
var CLOSE_GAP_MS = 2500;
var MIN_SEGMENT_MS = 2000;
var UNPUNCT_GAP_MS = 700;
var UNPUNCT_SOFT_GAP_MS = 250;
var MAX_UNPUNCT_CHARS = 200;

function proxyGetText(url: string, timeoutMs: number): Promise<string> {
    return votRequest('GET', url, null, {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
    }, timeoutMs || 15000).then(function (res) {
        if (res.status < 200 || res.status >= 300) {
            throw new Error('HTTP ' + res.status);
        }
        return bytesToUtf8(res.bytes);
    });
}

function cleanCaptionText(raw: string): string {
    var s = String(raw || '')
        .replace(/\n/g, ' ')
        .replace(/>>/g, '')
        .replace(/[\u266a\u266b\u2669]/g, '')
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+/g, ' ');
    return s.replace(/^\s+|\s+$/g, '');
}

function endsSentence(text: string): boolean {
    if (!text) { return false; }
    var c = text.charAt(text.length - 1);
    if (c !== '.' && c !== '!' && c !== '?' && c !== '\u2026') { return false; }
    if (c === '.') {
        if (/(?:Mr|Ms|Dr|St|Inc|Ltd|Jr|Sr|vs)\.$/i.test(text)) { return false; }
        var len = text.length;
        if (len >= 3 && text.charAt(len - 2) === ' ' && /[A-Z]/.test(text.charAt(len - 3))) {
            return false;
        }
    }
    return true;
}

function findLastSentenceEnd(text: string): number {
    for (var i = text.length - 1; i >= 0; i--) {
        var c = text.charAt(i);
        if ((c === '.' || c === '!' || c === '?' || c === '\u2026') && endsSentence(text.slice(0, i + 1))) {
            return i;
        }
    }
    return -1;
}

function startsWithUpper(text: string): boolean {
    for (var i = 0; i < text.length; i++) {
        var ch = text.charAt(i);
        if (ch.toLowerCase() !== ch.toUpperCase()) {
            return ch === ch.toUpperCase();
        }
    }
    return false;
}

export function parseJson3AndMerge(jsonText: string): GoogleSegment[] {
    var root: { events?: any[] } = {};
    try {
        root = JSON.parse(jsonText);
    } catch (e) {
        return [];
    }
    var events = root && root.events ? root.events : [];
    var lines: { startMs: number; endMs: number; text: string }[] = [];
    var i: number;
    for (i = 0; i < events.length; i++) {
        var ev = events[i];
        if (!ev || ev.aAppend === 1 || !ev.segs) { continue; }
        var startMs = Number(ev.tStartMs);
        if (isNaN(startMs) || startMs < 0) { continue; }
        var durMs = Number(ev.dDurationMs);
        if (isNaN(durMs) || durMs <= 0) { durMs = 2000; }
        var buf = '';
        for (var j = 0; j < ev.segs.length; j++) {
            if (ev.segs[j] && typeof ev.segs[j].utf8 === 'string') {
                buf += ev.segs[j].utf8;
            }
        }
        var cleaned = cleanCaptionText(buf);
        if (cleaned) {
            lines.push({ startMs: startMs, endMs: startMs + durMs, text: cleaned });
        }
    }
    for (i = 0; i < lines.length - 1; i++) {
        var cur = lines[i];
        var nxt = lines[i + 1];
        if (cur.endMs > nxt.startMs) {
            cur.endMs = nxt.startMs;
        } else if (nxt.startMs - cur.endMs <= CLOSE_GAP_MS) {
            var mid = Math.floor((cur.endMs + nxt.startMs) / 2);
            cur.endMs = mid;
            nxt.startMs = mid;
        }
    }
    if (!lines.length) { return []; }
    var punctLines = 0;
    for (i = 0; i < lines.length; i++) {
        if (/[.!?]/.test(lines[i].text)) { punctLines++; }
    }
    var punctuated = punctLines * 10 >= lines.length;
    var out: GoogleSegment[] = [];
    var accText = '';
    var accStart = 0;
    var accEnd = 0;
    for (i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (!accText) {
            accStart = ln.startMs;
            accText = ln.text;
        } else {
            accText += ' ' + ln.text;
        }
        accEnd = ln.endMs;
        var flush = false;
        if (i === lines.length - 1) {
            flush = true;
        } else {
            var gap = lines[i + 1].startMs - accEnd;
            if (punctuated) {
                flush = endsSentence(accText) || accText.length >= MAX_SENTENCE_CHARS || (gap > MAX_SENTENCE_GAP_MS && accText.length > 80);
            } else {
                flush = gap > UNPUNCT_GAP_MS || (gap > UNPUNCT_SOFT_GAP_MS && startsWithUpper(lines[i + 1].text)) || accText.length >= MAX_UNPUNCT_CHARS;
            }
            if (flush && accEnd - accStart < MIN_SEGMENT_MS && gap <= 0) {
                flush = false;
            }
        }
        if (flush) {
            if (i < lines.length - 1) {
                var lastEnd = findLastSentenceEnd(accText);
                if (lastEnd !== -1 && lastEnd < accText.length - 1) {
                    var head = accText.slice(0, lastEnd + 1).replace(/^\s+|\s+$/g, '');
                    var tail = accText.slice(lastEnd + 1).replace(/^\s+|\s+$/g, '');
                    var splitMs = accStart + Math.floor((accEnd - accStart) * (head.length / accText.length));
                    if (head) {
                        out.push({ startSec: accStart / 1000, endSec: splitMs / 1000, origText: head, text: head, translated: false });
                    }
                    accText = tail;
                    accStart = splitMs;
                    continue;
                }
            }
            if (accText) {
                out.push({ startSec: accStart / 1000, endSec: Math.max(accStart + 500, accEnd) / 1000, origText: accText, text: accText, translated: false });
            }
            accText = '';
        }
    }
    return out;
}

function ensureJson3Url(url: string): string {
    var cleaned = String(url || '').replace(/&fmt=[^&]*/g, '').replace(/\?fmt=[^&]*&?/g, '?');
    return cleaned + (cleaned.indexOf('?') >= 0 ? '&' : '?') + 'fmt=json3';
}

export function chooseCaptionTrack(
    captions: CaptionTrackRef[],
    targetBase: string,
    audioLang: string
): CaptionTrackRef | null {
    var list = captions || [];
    var audioBase = normalizeLangCode(audioLang);
    var i: number;
    var c: CaptionTrackRef;
    for (i = 0; i < list.length; i++) {
        c = list[i];
        if (c.kind === 'own' && normalizeLangCode(c.language) === targetBase && c.url) {
            return c;
        }
    }
    if (audioBase) {
        for (i = 0; i < list.length; i++) {
            c = list[i];
            if (c.kind === 'own' && normalizeLangCode(c.language) === audioBase && c.url) {
                return c;
            }
        }
        for (i = 0; i < list.length; i++) {
            c = list[i];
            if (c.kind === 'asr' && normalizeLangCode(c.language) === audioBase && c.url) {
                return c;
            }
        }
    }
    for (i = 0; i < list.length; i++) {
        c = list[i];
        if (c.kind === 'own' && c.url) {
            return c;
        }
    }
    for (i = 0; i < list.length; i++) {
        c = list[i];
        if (c.kind === 'asr' && c.url) {
            return c;
        }
    }
    return null;
}

function fetchDirectAsr(videoId: string, langs: string[], idx: number): Promise<TranscriptResult> {
    if (idx >= langs.length) {
        return Promise.resolve({ segments: [], sourceLang: '', needsTranslation: false });
    }
    var lang = langs[idx];
    var url = 'https://www.youtube.com/api/timedtext?v=' + encodeURIComponent(videoId) +
        '&lang=' + encodeURIComponent(lang) + '&kind=asr&fmt=json3';
    return proxyGetText(url, 12000).then(function (txt) {
        var segs = parseJson3AndMerge(txt);
        if (segs.length > 0) {
            return { segments: segs, sourceLang: lang, needsTranslation: true };
        }
        return fetchDirectAsr(videoId, langs, idx + 1);
    }, function () {
        return fetchDirectAsr(videoId, langs, idx + 1);
    });
}

export function fetchTranscriptForVideo(
    videoId: string,
    captions: CaptionTrackRef[],
    targetLang: string,
    audioLang: string
): Promise<TranscriptResult> {
    var targetBase = normalizeLangCode(targetLang || 'ru');
    var track = chooseCaptionTrack(captions, targetBase, audioLang);
    var fallbackLangs: string[] = [];
    var audioBase = normalizeLangCode(audioLang);
    if (audioBase) { fallbackLangs.push(audioBase); }
    if (fallbackLangs.indexOf('en') < 0) { fallbackLangs.push('en'); }
    if (fallbackLangs.indexOf('en-US') < 0) { fallbackLangs.push('en-US'); }

    var finish = function (res: TranscriptResult): TranscriptResult {
        var srcBase = normalizeLangCode(res.sourceLang);
        var needs = !!(res.segments.length && srcBase !== targetBase);
        if (!needs) {
            for (var i = 0; i < res.segments.length; i++) {
                res.segments[i].translated = true;
            }
        }
        return { segments: res.segments, sourceLang: res.sourceLang, needsTranslation: needs };
    };

    if (track && track.url) {
        return proxyGetText(ensureJson3Url(track.url), 15000).then(function (txt) {
            var segs = parseJson3AndMerge(txt);
            if (segs.length > 0) {
                return finish({ segments: segs, sourceLang: track!.language, needsTranslation: true });
            }
            return fetchDirectAsr(videoId, fallbackLangs, 0).then(finish);
        }, function () {
            return fetchDirectAsr(videoId, fallbackLangs, 0).then(finish);
        });
    }
    return fetchDirectAsr(videoId, fallbackLangs, 0).then(finish);
}

function translateSingleGoogle(text: string, targetLang: string): Promise<string> {
    var trimmed = String(text || '').replace(/\n/g, ' ');
    if (!trimmed) { return Promise.resolve(''); }
    var url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl=' +
        encodeURIComponent(targetLang) + '&q=' + encodeURIComponent(trimmed);
    return proxyGetText(url, 15000).then(function (raw) {
        var parsed = JSON.parse(raw);
        var sentences = parsed && parsed[0] ? parsed[0] : [];
        var out = '';
        for (var i = 0; i < sentences.length; i++) {
            if (sentences[i] && typeof sentences[i][0] === 'string') {
                out += sentences[i][0];
            }
        }
        return out || trimmed;
    });
}

export function translateBatchGoogle(texts: string[], targetLang: string): Promise<string[]> {
    if (!texts.length) {
        return Promise.resolve([]);
    }
    var joined = texts.map(function (t) { return String(t || '').replace(/\n/g, ' '); }).join('\n');
    var url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl=' +
        encodeURIComponent(targetLang) + '&q=' + encodeURIComponent(joined);
    return proxyGetText(url, 15000).then(function (raw) {
        var parsed = JSON.parse(raw);
        var sentences = parsed && parsed[0] ? parsed[0] : [];
        var out = '';
        for (var i = 0; i < sentences.length; i++) {
            if (sentences[i] && typeof sentences[i][0] === 'string') {
                out += sentences[i][0];
            }
        }
        var lines = out.split('\n');
        if (lines.length === texts.length) {
            return lines;
        }
        return translateSequentially(texts, targetLang, 0, []);
    }, function () {
        return translateSequentially(texts, targetLang, 0, []);
    });
}

function translateSequentially(texts: string[], targetLang: string, idx: number, acc: string[]): Promise<string[]> {
    if (idx >= texts.length) {
        return Promise.resolve(acc);
    }
    return translateSingleGoogle(texts[idx], targetLang).then(function (res) {
        acc.push(res);
        return translateSequentially(texts, targetLang, idx + 1, acc);
    }, function () {
        acc.push(texts[idx]);
        return translateSequentially(texts, targetLang, idx + 1, acc);
    });
}
