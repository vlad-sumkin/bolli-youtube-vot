# Bolli YouTube VOT

Форк [aktiwers/bolli-youtube](https://github.com/aktiwers/bolli-youtube) для телевизоров **LG webOS** с закадровым переводом речи **Яндекс VOT** (`voice-over-translation`), поддержкой «живых голосов» и официальной иконкой YouTube.

> Неофициальная модификация, не связанная с YouTube, Google, LG или Яндекс. Репозиторий автоматически синхронизируется с upstream через GitHub Actions, а обновления на ТВ приходят напрямую из этого форка (ветка `updates`) без перезаписи оригинальным Bolli.

## Что добавлено в форке

- **Закадровый перевод Яндекс (VOT)** строго по нажатию кнопки пульта (по умолчанию **Красной**, только при открытом видео). Автоматически ставит видео на паузу на время ожидания, мгновенно пропускает видео уже на русском/целевом языке и полностью сбрасывает перевод при закрытии ролика.
- **Резервная озвучка Google (субтитры + Google Translate + Edge TTS):** если Яндекс VOT временно недоступен, провайдер можно переключить в настройках VOT.
- **Авторизация Яндекс OAuth** для «живых голосов»: вход/выход в **Settings › Add-ons › Озвучка Яндекс (VOT)** по QR-коду и встроенной экранной клавиатуре.
- **Перевод японских и некэшированных видео (`STATUS_AUDIO_REQUESTED`):** встроенный сервис сам загружает оригинальную аудиодорожку для перевода в Яндекс.
- **Чистая озвучка `100%` и мгновенное приглушение оригинала:** звук перевода воспроизводится напрямую через WebAudio без искажений и DSP, а оригинальная дорожка приглушается нативным сервисом `org.bolli.youtube.vot`.
- **Тёмная тема Matrix, русский язык по умолчанию и ярлык «Плейлисты»:** встроенная тема **Matrix**, быстрый ярлык на раздел **Библиотека › Плейлисты**, поддержка deep-links (`v=`, `q=`) из сторонних лаунчеров, а также **официальная иконка и логотип YouTube** для лаунчера и интерфейса.
- **Самодостаточный `.ipk` и автообновление на ТВ:** сервис `org.bolli.youtube.vot` входит в пакет, а встроенный механизм обновлений (**Settings › Информация › Обновление** и режим **«Устанавливать автоматически»**) обновляет приложение напрямую с релизов этого форка через Homebrew Channel. Также можно добавить индекс `https://raw.githubusercontent.com/vlad-sumkin/bolli-youtube-vot/updates/apps.json` в Homebrew Channel.

## Управление

| Где | Действие |
| --- | --- |
| **Красная кнопка пульта** | Включить / выключить перевод видео (переназначается в настройках кнопок) |
| **Settings › Add-ons › Озвучка Яндекс (VOT)** | Вход в Яндекс, «Живые голоса», язык перевода и громкость оригинала |

## Установка на LG webOS

1. Скачайте свежий `.ipk` со страницы [Релизов](https://github.com/vlad-sumkin/bolli-youtube-vot/releases).
2. Установите через **Homebrew Channel**, **webOS Dev Manager** или `ares-install`:
   ```bash
   ares-install org.bolli.youtube_0.1.402_all.ipk
   ```
3. **Примечание по приглушению оригинала:**
   - На **рутованных ТВ** (с Homebrew Channel) сервис `org.bolli.youtube.vot` автоматически получает права и за ~50 мс приглушает аппаратный аудиопоток `ADEC` / Starfish, сохраняя чистый звук на оптике и HDMI.
   - На **нерутованных ТВ** (Developer Mode) приглушение автоматически переключается на стандартную громкость `<video>` плеера, а сам перевод, OAuth, загрузка аудио и OSD работают полностью автономно.

## Сборка и обновление из upstream

Требуются Node.js и Python 3:

```bash
npm install
npm run build
node tools/test-vot.mjs
python3 tools/package-ipk.py
```

Готовый пакет создаётся в `output/org.bolli.youtube_<version>_all.ipk`.

Чтобы в будущем перенести свежие изменения из `aktiwers/bolli-youtube`:

```bash
./tools/sync-upstream.sh
```

Подробности устройства форка и разбора возможных конфликтов описаны в [`docs/VOT-UPSTREAM-SYNC.md`](docs/VOT-UPSTREAM-SYNC.md).

## Обсуждение и обратная связь

- **Форум webOS Forums:** [Обсуждение Bolli YouTube VOT](https://webos-forums.ru/bolli-youtube-vot-t9492.html)
- **Баг-репорты и предложения:** [GitHub Issues](https://github.com/vlad-sumkin/bolli-youtube-vot/issues)

## Благодарности и лицензия

- [aktiwers/bolli-youtube](https://github.com/aktiwers/bolli-youtube) — быстрый клиент YouTube для LG webOS.
- [ilyhalight/voice-over-translation](https://github.com/ilyhalight/voice-over-translation) и [lavinhoque33/revanced-patches](https://github.com/lavinhoque33/revanced-patches) — протокол и детали API Яндекс VOT.

Лицензия: **GPL-3.0**, см. [LICENSE](LICENSE).
