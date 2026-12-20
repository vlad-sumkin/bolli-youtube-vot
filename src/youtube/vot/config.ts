// Persistent preferences for Yandex VOT, stored separately in core/store.ts.

import { load, save } from '../core/store.js';

export type VotProvider = 'yandex' | 'google';

export interface GoogleVoiceOption {
    id: string;
    name: string;
    note: string;
}

export var GOOGLE_VOICES: { [lang: string]: GoogleVoiceOption[] } = {
    ru: [
        { id: 'ru-RU-SvetlanaNeural', name: 'Светлана (женский)', note: 'ru-RU-SvetlanaNeural' },
        { id: 'en-US-BrianMultilingualNeural', name: 'Брайан (мужской, мультияз.)', note: 'en-US-BrianMultilingualNeural' },
        { id: 'en-US-AvaMultilingualNeural', name: 'Ава (женский, мультияз.)', note: 'en-US-AvaMultilingualNeural' },
        { id: 'ru-RU-DmitryNeural', name: 'Дмитрий (мужской)', note: 'ru-RU-DmitryNeural' }
    ],
    en: [
        { id: 'en-US-GuyNeural', name: 'Guy (male)', note: 'en-US-GuyNeural' },
        { id: 'en-US-JennyNeural', name: 'Jenny (female)', note: 'en-US-JennyNeural' }
    ],
    uk: [
        { id: 'uk-UA-OstapNeural', name: 'Остап (чоловічий)', note: 'uk-UA-OstapNeural' },
        { id: 'uk-UA-PolinaNeural', name: 'Поліна (жіночий)', note: 'uk-UA-PolinaNeural' }
    ],
    kk: [
        { id: 'kk-KZ-DauletNeural', name: 'Дәулет (ер)', note: 'kk-KZ-DauletNeural' },
        { id: 'kk-KZ-AigulNeural', name: 'Айгүл (әйел)', note: 'kk-KZ-AigulNeural' }
    ]
};

export function resolveGoogleVoice(lang: string, preferred?: string): string {
    var base = String(lang || 'ru').toLowerCase().split('-')[0].split('_')[0];
    var list = GOOGLE_VOICES[base] || GOOGLE_VOICES.en;
    if (preferred) {
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === preferred) {
                return preferred;
            }
        }
    }
    return list[0].id;
}

export interface VotPrefs {
    provider: VotProvider;
    googleVoice: string;
    targetLang: string;
    liveVoices: boolean;
    videoVolume: number;
    oauthToken: string;
    oauthUser: string;
    oauthExpiresAt: number;
}

var STORE_KEY = 'youtube.vot.prefs';

var DEFAULTS: VotPrefs = {
    provider: 'yandex',
    googleVoice: '',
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
        provider: DEFAULTS.provider,
        googleVoice: DEFAULTS.googleVoice,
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
            if (raw.provider === 'yandex' || raw.provider === 'google') {
                p.provider = raw.provider;
            }
            if (typeof raw.googleVoice === 'string') {
                p.googleVoice = raw.googleVoice;
            }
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
    if (patch.provider === 'yandex' || patch.provider === 'google') { cur.provider = patch.provider; }
    if (typeof patch.googleVoice === 'string') { cur.googleVoice = patch.googleVoice; }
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
