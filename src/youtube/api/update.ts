// A newer version of the app installed from inside it (a viewer's wish on Reddit, and yours, 2026-12-11): Settings ›
// About's Update row looks for what is out at one OK and installs it at the next, the notice of a newer version offers
// to install it (main.ts), and Check for new versions' Install by itself ('auto') installs it as the viewer leaves the
// app (installAway). What is out, and where, is read from Bolli's Homebrew list (tools/homebrew_index.mjs: each
// release's version, its IPK's and APK's addresses and sha256): one request each time it is wanted (an install right
// after a look takes the look's), none in the background but Install by itself's, once a run as the app goes from the
// screen. The day's version check (version-check.ts) is not asked twice:
// its service would count the device twice; what the list names is told to it instead (knowLatest).
// webOS: the Homebrew Channel's own service installs it (luna://org.webosbrew.hbchannel.service/install, open to any
// app: asked from the app's page on the TV, 2026-12-11). It fetches the IPK, refuses it unless its sha256 is the one
// given, and installs it as its own Update does; the app is closed as its files are replaced. Where it is not on the
// TV (an app installed by the developer tools) or does not take the call, the app says to update it in the Channel.
// Android: the shell (MainActivity, Updater.java) fetches the APK, refuses it unless its sha256 is the one given, and
// gives it to Android's installer, which asks the viewer once (Android 12 and later may not, for an app it installed
// from this one) and installs it only where it is signed as the app is. Its steps come back by window.bolliUpdate.

import { getJson } from '../core/http.js';
import { Bridge, lunaCall } from '../core/luna.js';
import { android } from '../core/platform.js';
import { problem } from '../core/problems.js';
import { prefs } from './prefs.js';
import { appVersion, isNewer, knowLatest, newerVersion } from './version-check.js';

/** VOT fork Homebrew-format package index on the updates branch. */
var LIST = 'https://raw.githubusercontent.com/vlad-sumkin/bolli-youtube-vot/updates/apps.json';
var APP = 'org.bolli.youtube';
var CHANNEL = 'luna://org.webosbrew.hbchannel.service/install';
/** webOS's bus answering for a service that is not there (luna-service2: "Service does not exist: <name>."; any
 * other answer is logged as a fault, the safe side) */
var NO_SERVICE = /^Service does not exist/;
/** The list answers at once: a request still open after this long is given up */
var LIST_MS = 10000;
/** An install this soon after the list was read takes what it named (Update's look, then its install): not asked
 * twice */
var LIST_KEPT_MS = 600000;
/** The Channel tells its download's progress as it goes: silent this long, it is taken as stopped (the state not left
 * on its way for the rest of the run) */
var CHANNEL_QUIET_MS = 120000;
var VERSION = /^\d+\.\d+\.\d+$/;
var SHA256 = /^[0-9a-f]{64}$/;

/** A release as the list names it for this device: its version, its package's address and sha256 ('' both: the list
 * names none for this device, its version alone known) */
export interface Release {
    version: string;
    url: string;
    sha256: string;
}

/** Where an update stands this run: '' nothing asked; 'checking' (the list asked); 'current' (it names no newer
 * version); 'fetching' (progress 0-100, -1 not told); 'installing'; 'asking' (Android's installer asks the viewer);
 * 'waiting' (Install by itself did not install it: Android wanted the viewer, the viewer was back, or it failed; why:
 * what failed. Offered once as the app is next in front, main.ts); 'done' (installed, the app to be opened again);
 * 'failed' (why: for the Error log) */
export interface UpdateState {
    step: string;
    progress: number;
    why: string;
}

var state: UpdateState = { step: '', progress: -1, why: '' };
/** The release the list named this run (null: not asked, no answer, or an install of it failed), and when */
var found: Release | null = null;
var foundAt = 0;
/** The Channel's call while it answers (kept: a bridge let go loses its replies) */
var call: Bridge | null = null;
/** The Channel did not take the call this run (none on this TV, or it refused before anything was fetched): the app
 * says to update there */
var noChannel = false;
/** The version Install by itself tried this run: tried once, whatever came of it (failed, or Android waiting for the
 * viewer); the next run tries it again. Nothing asked each time the viewer leaves the app */
var triedAway = '';
/** The install on its way is Install by itself's */
var quietTry = false;
var told: () => void = function () { return undefined; };

/** Called at each change of the state (main.ts: Settings draws its Update row anew where it shows, a waiting install
 * is offered) */
export function onUpdate(f: () => void): void {
    told = f;
}

export function updateState(): UpdateState {
    return state;
}

function set(step: string, progress?: number, why?: string): void {
    var p = progress === undefined ? -1 : progress;
    // (a download's progress told in steps of 5: Settings is not drawn anew at each reply)
    if (step === state.step && Math.floor(p / 5) === Math.floor(state.progress / 5) && !why) {
        return;
    }
    state = { step: step, progress: p, why: why || '' };
    told();
}

/** Something is on its way: no second beside it */
export function updating(): boolean {
    var step = state.step;
    return step === 'checking' || step === 'fetching' || step === 'installing' || step === 'asking';
}

/** Whether the app can install a newer version here: Android's shell has the installer (shells built before it have
 * none); webOS: the TV's services are there, and the Channel did not turn the call down this run */
export function canInstall(): boolean {
    var shell = android();
    if (shell) {
        return !!shell.installUpdate;
    }
    return !noChannel && !!(window as unknown as { PalmServiceBridge?: unknown }).PalmServiceBridge;
}

/** The version to install here ('' none, or the app cannot install it here) */
export function installable(): string {
    return canInstall() ? updateOut() : '';
}

/** The version to install ('' none): the newer of what the list named this run and what the day's check knows */
export function updateOut(): string {
    // (the newer of the two: the list is written as a release goes out, the day's check may know it first; the list's
    // alone where checking is off)
    var listed = found && isNewer(found.version, appVersion()) ? found.version : '';
    var checked = newerVersion();
    return checked && (!listed || isNewer(checked, listed)) ? checked : listed;
}

/** This app's release in Bolli's Homebrew list, for Android (its APK) or webOS (its IPK); null where the list names
 * none, or not as it should be. An address that is not https, or a sha256 that is not one, is none (the version kept) */
export function releaseIn(list: unknown, forAndroid: boolean): Release | null {
    var packages = list && (list as { packages?: unknown }).packages;
    if (!Array.isArray(packages)) {
        return null;
    }
    for (var i = 0; i < packages.length; i++) {
        var m = packages[i] && (packages[i] as { manifest?: { [key: string]: unknown } }).manifest;
        if (!m || m.id !== APP) {
            continue;
        }
        if (typeof m.version !== 'string' || !VERSION.test(m.version)) {
            return null;
        }
        var url = forAndroid ? m.apkUrl : m.ipkUrl;
        var hash = (forAndroid ? m.apkHash : m.ipkHash) as { sha256?: unknown } | undefined;
        var sha256 = hash && typeof hash.sha256 === 'string' ? hash.sha256.toLowerCase() : '';
        var good = typeof url === 'string' && /^https:\/\//.test(url) && SHA256.test(sha256);
        return { version: m.version, url: good ? url as string : '', sha256: good ? sha256 : '' };
    }
    return null;
}

/** Asks the list what is out (Settings › About's Update, and before each install): the release kept, its version told
 * to the version check. Never fails: null where nothing came */
export function checkUpdate(): Promise<Release | null> {
    set('checking');
    return getJson<unknown>(LIST, LIST_MS).then(function (list) {
        found = releaseIn(list, !!android());
        foundAt = Date.now();
        if (found) {
            knowLatest(found.version);
        }
        set(updateOut() ? '' : 'current');
        return found;
    }, function (e: { message?: string }) {
        var why = 'the Homebrew list: ' + (e && e.message || 'no answer');
        problem('info', 'update', 'what is out not known: ' + why);
        set('failed', -1, why);
        return null;
    });
}

/** Installs the version out, as the list names it (read anew unless it was a moment ago). quiet: Install by itself, the
 * viewer gone from the app: nothing is installed under a viewer who is back by then, and an install that does not go
 * through is offered as they next are in the app ('waiting', main.ts), as Android's that would ask them */
export function installUpdate(quiet: boolean): void {
    if (updating()) {
        return;
    }
    quietTry = quiet;
    var kept = found && Date.now() - foundAt < LIST_KEPT_MS ? found : null;
    (kept ? Promise.resolve(kept) : checkUpdate()).then(function (r) {
        if (!r) {
            // (the list did not answer: checkUpdate said so)
            if (quiet) {
                fail(state.why);
            }
            return;
        }
        if (!isNewer(r.version, appVersion())) {
            // (the day's check knows a newer version than the list names yet: the list is written as a release goes out)
            if (updateOut()) {
                fail('the Homebrew list names ' + r.version + ', not ' + updateOut() + ' yet');
            }
            return;
        }
        if (!r.url) {
            fail('the list names no package for this device');
            return;
        }
        if (quiet && !document.hidden) {
            set('waiting');
            return;
        }
        var shell = android();
        if (!shell) {
            byChannel(r);
            return;
        }
        // (the shell's steps come back here; set only now, as nothing before an install asks for it)
        (window as unknown as { bolliUpdate: typeof shellSays }).bolliUpdate = shellSays;
        if (shell.installUpdate && shell.installUpdate(r.url, r.sha256, quiet)) {
            set('fetching', 0);
        } else {
            fail('the shell cannot install');
        }
    });
}

/** An install that did not go through: the next asks the list anew (an address or a sha256 named anew since); Install
 * by itself's is offered as the viewer is next in the app */
function fail(why: string): void {
    found = null;
    set(quietTry ? 'waiting' : 'failed', -1, why);
}

/** webOS: the Homebrew Channel fetches, checks and installs the IPK. Its replies: statusText "Downloading…" (with
 * progress, 0-100), "Verifying…", "Installing…", then finished; returnValue false where it fails. Silent for
 * CHANNEL_QUIET_MS, it is taken as stopped */
function byChannel(r: Release): void {
    set('fetching', 0);
    var moved = false;
    var quietFor = 0;
    var stop = function (why: string): void {
        clearTimeout(quietFor);
        call = null;
        // (no Channel's service on this TV to call, as webOS's bus says: the TV's way, which the app then says where it
        // is asked, not a fault; seen on LG's webOS 5 emulator without the Channel and with one not rooted. A Channel
        // that turned the call down itself, or failed: a fault)
        problem(!moved && NO_SERVICE.test(why) ? 'info' : 'warn', 'update', 'the Homebrew Channel did not install it: ' + why);
        fail(why);
    };
    var heard = function (): void {
        clearTimeout(quietFor);
        quietFor = setTimeout(function () {
            if (call === bridge) {
                stop('it stopped answering');
            }
        }, CHANNEL_QUIET_MS) as unknown as number;
    };
    var bridge = call = lunaCall(CHANNEL, { id: APP, ipkUrl: r.url, ipkHash: r.sha256, subscribe: true }, function (_message, reply) {
        if (call !== bridge) {
            return;
        }
        if (!reply || reply.returnValue === false) {
            // (turned down before anything was fetched: no Channel here, or one that does not install for another app)
            if (!moved) {
                noChannel = true;
            }
            stop(reply && typeof reply.errorText === 'string' ? reply.errorText : 'no answer');
            return;
        }
        moved = true;
        if (reply.finished) {
            clearTimeout(quietFor);
            call = null;
            set('done');
            return;
        }
        heard();
        var text = typeof reply.statusText === 'string' ? reply.statusText : '';
        if (/^Download/.test(text)) {
            // (its first reply has no progress yet: the one shown stays)
            set('fetching', typeof reply.progress === 'number' ? Math.round(reply.progress) : state.progress);
        } else if (text) {
            set('installing');
        }
    });
    if (bridge) {
        heard();
    } else {
        noChannel = true;
        fail('no services');
    }
}

/** Android's shell telling how its install goes (window.bolliUpdate, Updater.java): fetching (detail: percent),
 * installing, asking (its installer asks the viewer), waiting (quiet: it would ask, or the viewer is back; nothing
 * shown), failed (detail: why; 'cancelled': the viewer said no, or left Android's screen) */
export function shellSays(step: string, detail: string): void {
    if (step === 'fetching') {
        set('fetching', +detail || 0);
    } else if (step === 'failed') {
        problem(detail === 'cancelled' ? 'info' : 'warn', 'update', 'Android did not install it: ' + detail);
        fail(detail);
    } else {
        set(step);
    }
}

/** Install by itself: the version out installed as the viewer leaves the app (it goes from the screen: another app, the
 * TV off), where the day's check knows one, nothing is on its way and this run has not tried it. One that did not go
 * through is offered as the app is next in front (main.ts) */
export function installAway(): void {
    var out = installable();
    if (prefs().versionCheck === 'auto' && out && out !== triedAway && !updating()) {
        triedAway = out;
        installUpdate(true);
    }
}

/** The waiting install offered to the viewer (main.ts): not offered again this run; Settings' Update row still
 * installs it */
export function offered(): void {
    if (state.step === 'waiting') {
        set('');
    }
}
