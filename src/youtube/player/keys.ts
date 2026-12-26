// The device's own key system for videos YouTube sends the account in copy-protected formats alone (api/streams.ts
// Drm, played by player/drm-engine.ts): Widevine through the standard interface, as YouTube's own TV app uses it. One
// MediaKeys for the app's run, put on the player's video once (the element keeps it from video to video); a key
// session for each piece of init data the media brings (picture and sound have their own), whose requests go to
// YouTube's licence service as the account (InnerTube player/get_drm_license, as YouTube's TV app asks it) and whose
// answers are handed back. Nothing is decrypted or kept by the app: the keys stay in the device's key system. No
// service certificate is set (on the 2017 LG setServerCertificate never settles): the key system asks for it itself,
// a 2-byte request the same service answers. A session can be made ahead from a format's init piece (initDataOf: a
// resting tile's start, drm-engine.ts prefetchDrm), so its licence is in before the picture asks for it; the start's
// 'encrypted' event then finds it by its init data. Sessions are closed once their video's engine has stopped (after
// LINGER_MS: the same video started again, a quality change or a retry, takes them back) or, made ahead and not
// taken, after AHEAD_MS: the key system holds few. On the 2017 LG a video's media on a fresh pipeline (another codec
// than the last: pipeline.ts) after one played with these keys never starts (seen 2026-12-01, with sessions made after
// it as well): such a start lets the pipeline go and puts a new MediaKeys on the video (freshKeys); sessions are kept
// by the MediaKeys they were made on. What fails is noted in the play log (the Error log shows it around the player's
// own line for the failure: 'protection', YouTube's player offered). The certificate's answer is kept for the run
// (certificates): later sessions are handed it without asking.

import { keySystemAnswers, keySystemOf, standardHere, takeAccess } from '../api/key-system.js';
import { base64, base64Bytes } from '../api/sabr.js';
import { Drm } from '../api/streams.js';
import { innertube, newCpn } from '../api/youtube.js';
import { quiet } from '../core/problems.js';
import { isWebm, psshBoxes, webmKeyIds } from './containers.js';
import { note } from './play-log.js';
import { releasePipeline } from './pipeline.js';

/** A session made ahead and not taken is closed after this long (ms); one whose engine stopped, after LINGER_MS */
var AHEAD_MS = 60000;
var LINGER_MS = 20000;
/** Key statuses that end playback ('output-restricted': a display the content may not go to) */
var BAD = /^(internal-error|output-restricted|expired)$/;

/** The MediaKeys made, by key system (api/key-system.ts: Drm.system, Widevine where none is named) */
var made: { [system: string]: Promise<any> } = {};
/** The MediaKeys on the player's video (null: none yet) */
var onVideo: any = null;

/** The app's MediaKeys of key system (api/key-system.ts; '': Widevine), made at the first protected video and kept for
 * the app's run; rejects where the device's key system refuses */
export function mediaKeys(system?: string): Promise<any> {
    var k = keySystemOf(system);
    var name = k.id;
    if (!made[name]) {
        // (the first from the access the choice was granted: api/key-system.ts takeAccess)
        var asked = made[name] = (takeAccess(system || 'widevine') || (navigator as any).requestMediaKeySystemAccess(k.id, k.config)).then(function (access: any) {
            return access.createMediaKeys();
        });
        asked.then(null, function () {
            if (made[name] === asked) {
                delete made[name];
            }
        });
    }
    return made[name];
}

/** The Error log's line on copy-protected videos: whether this TV's browser has the standard key system interface
 * and what each key system answered there (api/key-system.ts) */
export function keysState(): string {
    return 'copy-protected videos: the standard key system interface ' + (standardHere() ? 'here (' + keySystemAnswers() + ')' : 'not here');
}

/** The keys put on video (once: the element keeps them). An element whose kept pipeline does not take them has the
 * pipeline let go first (pipeline.ts releasePipeline: the engine then opens a fresh one). Resolves true where that was
 * done for keys never on the video before: the fresh pipeline takes them as they are (drm-engine.ts load asks no new
 * ones for it: that tore down a second pipeline, about 270 ms) */
export function keysOn(video: HTMLVideoElement, keys: any): Promise<boolean> {
    var v = video as any;
    if (v.bolliKeys === keys) {
        return Promise.resolve(false);
    }
    // (marked on the keys as on the element: a fresh pipeline does not start with keys that have played on another)
    var unused = !keys.bolliOn;
    var set = function (): Promise<void> {
        return v.setMediaKeys(keys).then(function () {
            v.bolliKeys = onVideo = keys;
            keys.bolliOn = true;
        });
    };
    return set().then(function () { return false; }, function () {
        note('keys', 'not taken on the kept pipeline: a fresh one');
        releasePipeline(video);
        return set().then(function () { return unused; });
    });
}

/** Whether the player's video has had keys put on it: a start on a fresh pipeline then needs new ones (freshKeys) */
export function playedWithKeys(): boolean {
    return !!onVideo;
}

/** A new MediaKeys for a start on a fresh pipeline after one that played with keys (playedWithKeys): the pipeline let go
 * first (pipeline.ts releasePipeline: the video's keys can be replaced only without its media), the old keys' sessions
 * closed */
export function freshKeys(video: HTMLVideoElement, system?: string): Promise<any> {
    made = {};
    // (asked before the pipeline is let go: the key system makes them while the teardown holds the page, 0.3-1 s on
    // this TV)
    var keys = mediaKeys(system);
    releasePipeline(video);
    held.slice().forEach(drop);
    return keys;
}

/** A session made or making (held by its MediaKeys, its video's id and its init data) */
interface Held {
    keys: any;
    id: string;
    key: string;
    session: any;
    ready: Promise<void>;
    /** Told of a key status that ends playback (the engine playing it: onFail) */
    failed: ((why: string) => void) | null;
    /** Closes it later (ms timer; 0: in use), and whether it was made ahead and not taken yet */
    timer: number;
    ahead: boolean;
    /** Closed (drop): an answer coming after is not handed to it, nor its failure told. Its licence in once (a later
     * message is a renewal) */
    closed: boolean;
    licensed: boolean;
    /** Settles ready as failed (closed before its licence was in: 'closed'; a no-op once settled) */
    end: (why: string) => void;
}
var held: Held[] = [];

/** The service certificate YouTube's licence service answered the key system's request for (a message of CERT_BYTES at
 * most: 2 seen), by key system, kept for the run: the same for every session, so each later one is handed it at once,
 * one round to the service less (0.3-0.45 s) on a start whose keys were not made ahead; a session that does not take
 * it asks the service anew */
var certificates: { [system: string]: Promise<Uint8Array> } = {};
var CERT_BYTES = 16;

/** Key system id's service certificate: the one kept, else ask()'s answer, kept for the run from now on (let go where
 * it fails) */
export function certificateOf(system: string, ask: () => Promise<Uint8Array>): Promise<Uint8Array> {
    var kept = certificates[system] as Promise<Uint8Array> | undefined;
    if (kept) {
        return kept;
    }
    var asked = certificates[system] = ask();
    asked.then(null, function () {
        dropCertificate(system, asked);
    });
    return asked;
}

/** A kept certificate a session did not take: let go, the next session's asked of the service */
export function dropCertificate(system: string, which: Promise<Uint8Array>): void {
    if (certificates[system] === which) {
        delete certificates[system];
    }
}

/** A licence (or the service certificate the key system asked for) for message, from YouTube's licence service as the
 * account (hdr: for a picture in HDR); rejects 'protection' where it refuses (its status not OK, or HTTP 4xx), 'network'
 * where it does not answer, 'http' where it fails with its own trouble (5xx, 429: the ladder's YouTube trouble), each of
 * those two after one more ask (LICENCE_AGAIN_MS): the line's or YouTube's, which another key system would not mend (a
 * drop of the line had a video's Widevine marked failed for the run, played by PlayReady at 1080p or given to YouTube's
 * player). Android's own player asks by it too (android/native.ts: its key system's requests handed to the page) */
export function licence(drm: Drm, sessionId: string, message: ArrayBuffer | Uint8Array, hdr?: boolean): Promise<Uint8Array> {
    // (a test's: the licence refused for that key system, as YouTube's service refuses one: debug.ts keysRefused)
    if (licenceTried.refuse && licenceTried.refuse === (drm.system || 'widevine')) {
        note('keys', drm.id + ': YouTube\'s licence service refused (a test\'s, for ' + licenceTried.refuse + ')');
        return Promise.reject('protection');
    }
    var body = licenceBody(drm, sessionId, new Uint8Array(message), hdr);
    var ask = function (again: boolean): Promise<Uint8Array> {
        return (innertube('player/get_drm_license', body) as Promise<any>).then(function (reply) {
            if (!reply || reply.status !== 'LICENSE_STATUS_OK' || !reply.license) {
                note('keys', drm.id + ': YouTube\'s licence service refused, status ' + (reply && reply.status || 'none'));
                throw 'protection';
            }
            return base64Bytes(reply.license);
        }, function (e: unknown) {
            var status = +(e && (e as { status?: number }).status || 0);
            if (status >= 400 && status < 500 && status !== 429) {
                note('keys', drm.id + ': YouTube\'s licence service refused, HTTP ' + status);
                throw 'protection';
            }
            var what = status ? 'HTTP ' + status : String(e && (e as Error).message || e);
            note('keys', drm.id + ': no licence from YouTube\'s service (' + what + ')' + (again ? ': asked again' : ''));
            if (!again) {
                throw status ? 'http' : 'network';
            }
            return new Promise<void>(function (ok) { setTimeout(ok, LICENCE_AGAIN_MS); }).then(function () { return ask(false); });
        });
    };
    return ask(true);
}

/** A licence YouTube's service did not answer, or failed with its own trouble, is asked once more this long after (ms;
 * for both platforms here, Android's own player asking none again itself): a moment's drop of the line no longer
 * restarts the protected start */
var LICENCE_AGAIN_MS = 1000;

/** A test's knob (debug.ts keysRefused): the key system whose licence is refused ('' none) */
export var licenceTried = { refuse: '' };

/** What the licence is asked with, as YouTube's TV player asks it (its script, read 2026-12-06): the feature
 * DRM_VIDEO_FEATURE_PREFER_HDR where the picture playing is in HDR, else DRM_VIDEO_FEATURE_SDR, for every session of
 * the playback (the sound's too); a PlayReady request taken out of the browser's wrapping */
export function licenceBody(drm: Drm, sessionId: string, message: Uint8Array, hdr?: boolean): { [field: string]: string } {
    var k = keySystemOf(drm.system);
    return {
        drmSystem: k.licence,
        videoId: drm.id,
        cpn: drm.cpn,
        sessionId: sessionId,
        licenseRequest: k.licence === 'DRM_SYSTEM_PLAYREADY' ? playReadyRequest(message) : base64(message),
        drmParams: drm.params,
        drmVideoFeature: hdr ? 'DRM_VIDEO_FEATURE_PREFER_HDR' : 'DRM_VIDEO_FEATURE_SDR'
    };
}

/** The licence request a PlayReady message carries (base64): browsers wrap it (UTF-16 XML, the request as base64 in
 * its Challenge, with the HTTP headers to send it with); one not wrapped is the request itself */
export function playReadyRequest(message: Uint8Array): string {
    var text = '';
    for (var i = 0; i + 1 < message.length; i += 2) {
        text += String.fromCharCode(message[i] | message[i + 1] << 8);
    }
    var m = /<Challenge[^>]*>([^<]+)<\/Challenge>/.exec(text);
    return m ? m[1].replace(/\s+/g, '') : base64(message);
}

/** The session for init data (type 'cenc' or 'webm') of drm's video: one held already, else one made now (ahead: for
 * a start to come). Resolves once its licence is in; rejects 'protection' (the key system or the licence service
 * refusing), 'network' or 'http' (the licence service not answering, or with its own trouble: licence), 'closed' (closed before its licence was in: a start
 * ahead let go, the keys made anew; nothing to tell). A renewal the key system asks once the licence is in that does not
 * come leaves the session playing on with the licence it has (closing it took the keys from a playing video, and told
 * nobody); a key status ending playback still comes.
 * failed: told of a key status that ends playback; hdr: the picture playing is in HDR (its licence asked so) */
export function keySession(keys: any, drm: Drm, type: string, data: Uint8Array, failed: ((why: string) => void) | null, ahead?: boolean, hdr?: boolean): Promise<void> {
    // (one licensed for SDR is not taken for a picture in HDR, nor the other way)
    var key = type + ':' + base64(data) + (hdr ? ' hdr' : '');
    var had = held.filter(function (h) { return h.keys === keys && h.id === drm.id && h.key === key; })[0];
    if (had) {
        if (!ahead) {
            clearTimeout(had.timer);
            had.timer = 0;
            had.ahead = false;
            had.failed = failed;
        }
        return had.ready;
    }
    var session = keys.createSession();
    var sessionId = newCpn();
    var h: Held = { keys: keys, id: drm.id, key: key, session: session, ready: Promise.resolve(), failed: failed, timer: 0, ahead: !!ahead, closed: false, licensed: false,
        end: function () { return undefined; } };
    var started = Date.now();
    h.ready = new Promise<void>(function (ok, fail) {
        h.end = fail;
        session.addEventListener('message', function (m: any) {
            if (h.closed) {
                return;
            }
            var cert = m.message.byteLength <= CERT_BYTES;
            var system = keySystemOf(drm.system).id;
            var kept = cert && !!certificates[system];
            // (a licence request that throws before it is sent fails the session as one refused, not the page)
            var ask = function (): Promise<Uint8Array> {
                return new Promise<Uint8Array>(function (got) { got(licence(drm, sessionId, m.message, hdr)); });
            };
            // (an answer coming after the session was closed is not handed to it: the key system refuses it)
            var give = function (bytes: Uint8Array): Promise<void> {
                return h.closed ? Promise.reject('closed') : session.update(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
            };
            var answer = cert ? certificateOf(system, ask) : ask();
            answer.then(give).then(null, function (e: unknown) {
                // (a certificate the key system did not take is not kept for the next session; a kept one not taken, or
                // not come: asked of the service as ever)
                if (e === 'closed') {
                    throw e;
                }
                if (cert) {
                    dropCertificate(system, answer);
                }
                if (!kept) {
                    throw e;
                }
                return certificateOf(system, ask).then(give);
            }).then(function () {
                // (the certificate's answer first, then the licence's: settled once a licence is in)
                if (!cert) {
                    if (!h.licensed) {
                        note('keys', drm.id + ' ' + type + ': licence in after ' + (Date.now() - started) + ' ms' + (ahead ? ' (ahead)' : ''));
                    }
                    h.licensed = true;
                    ok();
                }
            }, function (e: unknown) {
                // (closed: drop settled it as 'closed')
                if (h.closed) {
                    return;
                }
                if (h.licensed) {
                    note('keys', drm.id + ': a renewal of the licence did not come (' + String(e && (e as Error).name || e) + '): played on with the licence it has');
                    return;
                }
                fail(e === 'network' || e === 'http' ? e as string : 'protection');
                drop(h);
                if (e !== 'protection' && e !== 'network' && e !== 'http') {
                    note('keys', drm.id + ': the key system took no licence' + (ahead ? ' (ahead)' : '') + ': ' + String(e && (e as Error).name || e));
                }
            });
        });
        session.addEventListener('keystatuseschange', function () {
            var bad = '';
            try {
                session.keyStatuses.forEach(function (status: string) {
                    if (BAD.test(status)) {
                        bad = status;
                    }
                });
            } catch (e) {
                // (a key system without the statuses: its failures come as the video's error)
                return;
            }
            if (bad && h.failed) {
                note('keys', drm.id + ': the key system says ' + bad);
                h.failed(bad === 'expired' ? 'expired' : 'protection');
            }
        });
        session.generateRequest(type, data).then(null, function (e: unknown) {
            if (h.closed) {
                return;
            }
            fail('protection');
            drop(h);
            note('keys', drm.id + ': the key system made no request' + (ahead ? ' (ahead)' : '') + ': ' + String(e && (e as Error).name || e));
        });
    });
    held.push(h);
    if (ahead) {
        h.timer = setTimeout(function () { drop(h); }, AHEAD_MS) as unknown as number;
    }
    return h.ready;
}

/** Video id's sessions made ahead and not taken, closed now (its start fetched ahead was dropped: drm-engine.ts) */
export function closeAhead(id: string): void {
    held.filter(function (h) { return h.id === id && h.ahead; }).forEach(drop);
}

/** Video id's sessions let go of (its engine stopped): closed after LINGER_MS unless a start takes them back */
export function releaseSessions(id: string): void {
    held.forEach(function (h) {
        if (h.id === id && !h.timer) {
            h.failed = null;
            h.timer = setTimeout(function () { drop(h); }, LINGER_MS) as unknown as number;
        }
    });
}

function drop(h: Held): void {
    h.closed = true;
    h.end('closed');
    clearTimeout(h.timer);
    held = held.filter(function (one) { return one !== h; });
    try {
        h.session.close().then(null, quiet('drm', 'a key session was not closed', 'info'));
    } catch (e) {
        // (closed already)
        return;
    }
}

/** The init data a format's init piece brings, as the key system's 'encrypted' event gives it: an MP4's every pssh box
 * in its moov, together ('cenc'); a WebM's key ids, each ('webm') */
export function initDataOf(init: Uint8Array): { type: string; data: Uint8Array }[] {
    if (isWebm(init)) {
        return webmKeyIds(init).map(function (id) { return { type: 'webm', data: id }; });
    }
    var pssh = psshBoxes(init);
    return pssh ? [{ type: 'cenc', data: pssh }] : [];
}
