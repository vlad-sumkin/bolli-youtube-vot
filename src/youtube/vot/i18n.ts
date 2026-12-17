// Localization strings for Yandex VOT (Russian when app language starts with 'ru', English otherwise).

import { language } from '../core/i18n.js';

var RU: { [key: string]: string } = {
    addonName: 'Озвучка Яндекс (VOT)',
    addonSummary: 'Закадровый перевод видео через Яндекс VOT. По умолчанию включается красной кнопкой пульта во время просмотра.',
    shortcutName: 'Русская озвучка видео (VOT)',
    shortcutAbout: 'Включает или выключает закадровый перевод видео через Яндекс VOT.',
    playlistsAbout: 'Раздел «Плейлисты» из вашей Библиотеки.',
    accountLabel: 'Яндекс аккаунт',
    accountSummary: 'Авторизация в Яндексе нужна для режима «Живые голоса».',
    accountSignIn: 'Войти в Яндекс',
    accountSignInNote: 'Нажмите OK или Вправо для входа по QR-коду или через браузер.',
    accountSignOutNote: 'Вход выполнен: {1}. Нажмите OK или Вправо, чтобы выйти.',
    accountSignedOutToast: 'VOT: Выход из аккаунта Яндекс выполнен',
    liveLabel: 'Живые голоса (Яндекс)',
    liveSummary: 'Более естественные голоса с сохранением интонаций (требуется вход в Яндекс).',
    liveNoteOn: 'Используются живые голоса (если авторизованы в Яндексе)',
    liveNoteOff: 'Используются стандартные синтезированные голоса',
    langLabel: 'Язык перевода',
    langSummary: 'Язык, на который переводить иностранные видео.',
    origVolLabel: 'Громкость оригинала',
    origVolSummary: 'Уровень громкости оригинальной дорожки во время озвучки перевода.',
    on: 'Включено',
    off: 'Выключено',
    statusNoVideo: 'VOT: Видео не выбрано',
    statusRequesting: 'VOT: Запрос перевода...',
    statusWaiting: 'VOT: Ожидание перевода...',
    statusWaitingMin: 'VOT: Ожидание (~{1} мин)...',
    statusUploadingAudio: 'VOT: Передача аудио в Яндекс...',
    statusLoadingAudio: 'VOT: Загрузка озвучки...',
    statusPlayingLive: 'VOT: Живые голоса',
    statusPlayingStandard: 'VOT: Обычная озвучка',
    statusPlayingFallback: 'VOT: Живые голоса недоступны — обычная озвучка',
    statusStopped: 'VOT: Перевод остановлен',
    statusAlreadyRussian: 'VOT: Видео уже на русском — перевод не требуется',
    statusAlreadyTargetLang: 'VOT: Перевод не требуется (язык совпадает)',
    statusError: 'VOT: Ошибка ({1})',
    modalTitle: 'Вход в Яндекс для живых голосов',
    modalHint: '1. Отсканируйте QR-код телефоном и войдите в Яндекс.\n2. Разрешите доступ и введите показанный код с пульта.',
    modalCodeLabel: 'Код подтверждения Яндекса:',
    modalPlaceholder: 'Введите код...',
    modalSubmit: 'Подтвердить',
    modalClear: 'Очистить',
    modalSpace: '⌫',
    modalCancel: 'Отмена',
    modalNeedCode: 'Сначала введите код подтверждения из Яндекса.',
    modalChecking: 'Проверка кода и вход...',
    modalSuccess: 'VOT: Вход выполнен ({1})'
};

var EN: { [key: string]: string } = {
    addonName: 'Yandex VOT',
    addonSummary: 'Voice-over video translation via Yandex VOT. Triggered manually by the Red button while watching.',
    shortcutName: 'Voice-over translation (VOT)',
    shortcutAbout: 'Toggles Yandex VOT voice-over translation in the player.',
    playlistsAbout: 'Your Playlists page from Library.',
    accountLabel: 'Yandex account',
    accountSummary: 'Yandex sign-in is required for Lively Voices mode.',
    accountSignIn: 'Sign in with Yandex',
    accountSignInNote: 'Press OK or Right to sign in using QR code.',
    accountSignOutNote: 'Signed in as {1}. Press OK or Right to sign out.',
    accountSignedOutToast: 'VOT: Signed out of Yandex',
    liveLabel: 'Lively voices (Yandex)',
    liveSummary: 'More natural expressive voices (requires Yandex sign-in).',
    liveNoteOn: 'Uses lively voices when signed in to Yandex',
    liveNoteOff: 'Uses standard synthesized voices',
    langLabel: 'Target language',
    langSummary: 'Language to translate videos into.',
    origVolLabel: 'Original volume',
    origVolSummary: 'Original video audio level while translation plays.',
    on: 'On',
    off: 'Off',
    statusNoVideo: 'VOT: No video selected',
    statusRequesting: 'VOT: Requesting translation...',
    statusWaiting: 'VOT: Waiting for translation...',
    statusWaitingMin: 'VOT: Waiting (~{1} min)...',
    statusUploadingAudio: 'VOT: Uploading audio to Yandex...',
    statusLoadingAudio: 'VOT: Loading translation audio...',
    statusPlayingLive: 'VOT: Lively voices',
    statusPlayingStandard: 'VOT: Standard voice',
    statusPlayingFallback: 'VOT: Lively unavailable — standard voice',
    statusStopped: 'VOT: Translation stopped',
    statusAlreadyRussian: 'VOT: Already in Russian — no translation needed',
    statusAlreadyTargetLang: 'VOT: No translation needed (same language)',
    statusError: 'VOT: Error ({1})',
    modalTitle: 'Sign in to Yandex for Lively Voices',
    modalHint: '1. Scan the QR code on your phone and sign in to Yandex.\n2. Allow access and enter the verification code below.',
    modalCodeLabel: 'Yandex verification code:',
    modalPlaceholder: 'Enter code...',
    modalSubmit: 'Submit',
    modalClear: 'Clear',
    modalSpace: '⌫',
    modalCancel: 'Cancel',
    modalNeedCode: 'Enter the verification code from Yandex first.',
    modalChecking: 'Verifying code...',
    modalSuccess: 'VOT: Signed in ({1})'
};

export function isRuLang(): boolean {
    return /^ru\b/i.test(language());
}

export function vt(key: string, arg?: string | number): string {
    var dict = isRuLang() ? RU : EN;
    var text = dict[key] || EN[key] || key;
    if (arg !== undefined) {
        return text.split('{1}').join(String(arg));
    }
    return text;
}
