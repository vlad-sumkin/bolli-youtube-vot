// Yandex VOT add-on Settings group compatible with views/settings.ts Setting & Setting.remake.

import { toast } from '../ui/toast.js';
import { openVotAuthModal } from './auth-modal.js';
import { clearVotOAuth, getValidOAuthToken, setVotPref, votPrefs, votSettingsStamp } from './config.js';
import { vt } from './i18n.js';

export interface VotSettingItem {
    label: string;
    summary: string;
    picture: string;
    open?: () => void;
    redraw?: boolean;
    choices?: {
        list: () => { value: string | number | boolean; name: string; note: string }[];
        isSet: (value: string | number | boolean) => boolean;
        choose: (value: string | number | boolean) => void;
    };
}

export interface VotSettingsGroup {
    label: string;
    summary: string;
    picture: string;
    group: VotSettingItem[];
    made: number;
    remake: { stamp: () => number; settings: () => VotSettingItem[] };
}

function buildItems(onRefresh: () => void): VotSettingItem[] {
    var token = getValidOAuthToken();
    var signedIn = !!token;
    var user = votPrefs().oauthUser || 'Yandex';

    var accountItem: VotSettingItem = {
        label: vt('accountLabel'),
        summary: vt('accountSummary'),
        picture: 'vot.png',
        open: function () {
            if (getValidOAuthToken()) {
                clearVotOAuth();
                toast(vt('accountSignedOutToast'), 'check');
                onRefresh();
            } else {
                openVotAuthModal(onRefresh);
            }
        },
        choices: {
            list: function () {
                return [{
                    value: 0,
                    name: signedIn ? (user + ' · ' + vt('off')) : vt('accountSignIn'),
                    note: signedIn ? vt('accountSignOutNote', user) : vt('accountSignInNote')
                }];
            },
            isSet: function () { return false; },
            choose: function () {
                if (accountItem.open) { accountItem.open(); }
            }
        }
    };

    var liveItem: VotSettingItem = {
        label: vt('liveLabel'),
        summary: vt('liveSummary'),
        picture: 'vot.png',
        choices: {
            list: function () {
                return [
                    { value: false, name: vt('off'), note: vt('liveNoteOff') },
                    { value: true, name: vt('on'), note: vt('liveNoteOn') }
                ];
            },
            isSet: function (v) { return votPrefs().liveVoices === !!v; },
            choose: function (v) { setVotPref({ liveVoices: !!v }); }
        }
    };

    var langItem: VotSettingItem = {
        label: vt('langLabel'),
        summary: vt('langSummary'),
        picture: 'vot.png',
        choices: {
            list: function () {
                return [
                    { value: 'ru', name: 'Русский', note: '' },
                    { value: 'en', name: 'English', note: '' },
                    { value: 'kk', name: 'Қазақша', note: '' },
                    { value: 'uk', name: 'Українська', note: '' }
                ];
            },
            isSet: function (v) { return votPrefs().targetLang === String(v); },
            choose: function (v) { setVotPref({ targetLang: String(v) }); }
        }
    };

    var origVolItem: VotSettingItem = {
        label: vt('origVolLabel'),
        summary: vt('origVolSummary'),
        picture: 'vot.png',
        choices: {
            list: function () {
                return [0, 10, 15, 25, 40, 60].map(function (pct) {
                    return { value: pct, name: pct + '%', note: '' };
                });
            },
            isSet: function (v) { return votPrefs().videoVolume === Number(v); },
            choose: function (v) { setVotPref({ videoVolume: Number(v) }); }
        }
    };

    return [accountItem, liveItem, langItem, origVolItem];
}

export function votSettingsGroup(onRefresh: () => void): VotSettingsGroup {
    return {
        label: vt('addonName'),
        summary: vt('addonSummary'),
        picture: 'vot.png',
        group: buildItems(onRefresh),
        made: votSettingsStamp(),
        remake: {
            stamp: votSettingsStamp,
            settings: function () { return buildItems(onRefresh); }
        }
    };
}
