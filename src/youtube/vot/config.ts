// Persistent preferences for Yandex VOT, stored separately in core/store.ts.

import { load, save } from '../core/store.js';

export interface VotPrefs {
    targetLang: string;
    liveVoices: boolean;
    videoVolume: number;
    oauthToken: string;
    oauthUser: string;
    oauthExpiresAt: number;
}

var STORE_KEY = 'youtube.vot.prefs';

var DEFAULTS: VotPrefs = {
    targetLang: 'ru',
    liveVoices: false,
    videoVolume: 15,
    oauthToken: '',
    oauthUser: '',
    oauthExpiresAt: 0
};

var cached: VotPrefs | null = null;
var changeStamp = 0;

function cloneDefaults(): VotPrefs {
    return {
        targetLang: DEFAULTS.targetLang,
        liveVoices: DEFAULTS.liveVoices,
        videoVolume: DEFAULTS.videoVolume,
        oauthToken: DEFAULTS.oauthToken,
        oauthUser: DEFAULTS.oauthUser,
        oauthExpiresAt: DEFAULTS.oauthExpiresAt
    };
}

export function votPrefs(): VotPrefs {
    if (!cached) {
        var raw = load<Partial<VotPrefs>>(STORE_KEY);
        var p = cloneDefaults();
        if (raw && typeof raw === 'object') {
            if (typeof raw.targetLang === 'string' && raw.targetLang) {
                p.targetLang = raw.targetLang;
            }
            if (typeof raw.liveVoices === 'boolean') {
                p.liveVoices = raw.liveVoices;
            }
            if (typeof raw.videoVolume === 'number' && !isNaN(raw.videoVolume)) {
                p.videoVolume = Math.max(0, Math.min(100, raw.videoVolume));
            }
            if (typeof raw.oauthToken === 'string') {
                p.oauthToken = raw.oauthToken;
            }
            if (typeof raw.oauthUser === 'string') {
                p.oauthUser = raw.oauthUser;
            }
            if (typeof raw.oauthExpiresAt === 'number' && !isNaN(raw.oauthExpiresAt)) {
                p.oauthExpiresAt = raw.oauthExpiresAt;
            }
        }
        cached = p;
    }
    return cached;
}

export function setVotPref(patch: Partial<VotPrefs>): void {
    var cur = votPrefs();
    if (typeof patch.targetLang === 'string') { cur.targetLang = patch.targetLang; }
    if (typeof patch.liveVoices === 'boolean') { cur.liveVoices = patch.liveVoices; }
    if (typeof patch.videoVolume === 'number') { cur.videoVolume = Math.max(0, Math.min(100, patch.videoVolume)); }
    if (typeof patch.oauthToken === 'string') { cur.oauthToken = patch.oauthToken; }
    if (typeof patch.oauthUser === 'string') { cur.oauthUser = patch.oauthUser; }
    if (typeof patch.oauthExpiresAt === 'number') { cur.oauthExpiresAt = patch.oauthExpiresAt; }
    changeStamp++;
    save(STORE_KEY, cur);
}

export function votSettingsStamp(): number {
    return changeStamp;
}

export function getValidOAuthToken(): string {
    var p = votPrefs();
    if (!p.oauthToken) {
        return '';
    }
    if (p.oauthExpiresAt > 0 && Date.now() >= p.oauthExpiresAt) {
        return '';
    }
    return p.oauthToken;
}

export function clearVotOAuth(): void {
    setVotPref({
        oauthToken: '',
        oauthUser: '',
        oauthExpiresAt: 0
    });
}
