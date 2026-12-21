# Обновление форка из upstream `aktiwers/bolli-youtube`

Архитектура форка разделена так, чтобы обновления оригинального **Bolli YouTube** переносились одной командой с минимумом возможных конфликтов.

## Структура файлов

### 1. Изолированные файлы VOT (конфликтов при merge нет)

| Путь | Назначение |
| --- | --- |
| `src/youtube/vot/*` | Ядро перевода (protobuf, OAuth, QR-модал, плеер, громкость, настройки, i18n) |
| `services/org.bolli.youtube.vot/*` | Встроенный webOS JS-сервис (`service.js` + резервный `volume.sh`) |
| `apps/bolli-youtube/icon-yt-*.png`, `logo-yt.*`, `vot.png` | Иконки YouTube и VOT |
| `tools/package-ipk.py`, `tools/test-vot.mjs`, `tools/sync-upstream.sh`, `tools/generate-update-manifests.py` | Сборка `.ipk`, автотесты, скрипт синхронизации, генератор манифестов обновлений |
| `.github/workflows/auto-sync-release.yml` | Автосинхронизация с upstream, сборка `.ipk`, публикация релизов и ветки `updates` |

### 2. Точечные хуки в файлах upstream (17 файлов)

| Файл | Что добавлено и что сохранять |
| --- | --- |
| `apps/bolli-youtube/appinfo.json` | Версия 1-в-1 с upstream (`0.1.402` = `0.1.402`) и иконки `icon-yt-*.png`, `#ffffff` |
| `src/youtube/api/version-check.ts` | `CHECK_URL` указывает на ветку `updates` форка (`vlad-sumkin/bolli-youtube-vot`) |
| `src/youtube/api/update.ts` | `LIST` указывает на `apps.json` в ветке `updates` форка |
| `src/youtube/api/prefs.ts` | Красная кнопка `where: 'player', action: 'vot'`, `logo: 'youtube'`, `homeIcon: 'youtube'` |
| `src/youtube/core/i18n.ts` | Глобальный язык по умолчанию `'ru'` при чистой установке |
| `src/youtube/ui/home-screen.ts` | `APP_COLOR = '#ffffff'` |
| `src/youtube/ui/logo.ts` | Вариант логотипа `youtube` (`logo-yt`) в `LOGOS` |
| `src/youtube/ui/toast.ts` | Параметр `stay` в `toast()` и функция `hideToast()` |
| `src/youtube/views/shortcuts.ts` | Действие `player('vot', ...)` в разделе «В плеере» и `go('playlists', ...)` («Плейлисты» из Библиотеки) |
| `src/youtube/views/settings.ts` | `votSettingsGroup(votRefresh)` в разделе Add-ons и callback `votRefresh` |
| `src/youtube/player/own-player.ts` | Методы `votContext()` (включая `captions`) и вызов `votOnVideoChange()` в `reset()` |
| `src/youtube/main.ts` | `setVotContextProvider`, `votWarmup`, `goTo` (`'vot'`), `YOUR_PAGES.playlists` (`FEplaylist_aggregation`), `pointerLayer`, `pressKey`, `staysPut` |
| `src/youtube/player/dash.ts` | Липкий кэш финального `xhr.responseURL` после HTTP `302` (`REDIRECT_MAX = 24`, `REDIRECT_TTL_MS = 10 мин`, `stripRange`, сброс при ошибках/таймауте/не-`2xx`) |
| `src/youtube/api/sabr-stream.ts` | Проброс `responseURL` из воркера (`mine.look`, `m.whole`, потоковый `onload`) в `StreamRequest` |
| `src/youtube/player/sabr-engine.ts` | Очистка `rn=`, сохранение финального `xhr.responseURL` перед `answered()` (protobuf `a.redirect` приоритетнее) и сброс к `self.sabr.url` при `failed()` / `lost()` |
| `src/youtube/ui/theme.ts` | Встроенная тёмная тема `Matrix` (`#171b17`, `#0a0e0a`, `#212621`, `#d1fadf`, `#b3ecbf`, шрифт `geist`) |
| `apps/bolli-youtube/lang/ru.json` | Русский перевод описания темы `Matrix` |

## Автоматическая синхронизация и обновления на ТВ

- **GitHub Actions (`.github/workflows/auto-sync-release.yml`)** по расписанию (раз в 6 часов) и при ручном запуске (`workflow_dispatch`) проверяет последний релиз `aktiwers/bolli-youtube`, запускает `./tools/sync-upstream.sh --ref refs/tags/<tag>`, собирает `.ipk`, публикует тег `v<ver>-vot` + GitHub Release и обновляет `v1/check` и `apps.json` в orphan-ветке `updates`.
- При возникновении реального конфликта кода workflow останавливается без выпуска битого релиза и автоматически создаёт Issue с деталями конфликта.
- Ветка **`updates`** содержит только `v1/check` и `apps.json`, откуда приложение на ТВ само проверяет и скачивает свежие версии.

## Порядок ручного обновления из upstream

1. Убедитесь, что рабочее дерево чистое (`git status`).
2. Запустите синхронизацию:
   ```bash
   ./tools/sync-upstream.sh
   ```
   При необходимости явно задайте ветку/тег или версию: `./tools/sync-upstream.sh --ref upstream/main --version X.Y.Z`.
3. Скрипт сам подтянет `upstream` с тегами, выполнит `git merge --no-commit --no-ff`, автоматически разрешит безопасные метаданные (`README.md`, `apps/bolli-youtube/appinfo.json`), восстановит иконки YouTube и версию, переустановит зависимости при изменении `package.json`, затем прогонит `npm run build`, `node tools/test-vot.mjs` (включая **Suite 11–12**) и `python3 tools/package-ipk.py`.
4. Если при `git merge` возник конфликт кода в `src/`:
   - оставьте версию 1-в-1 с upstream и иконки YouTube в `appinfo.json`, а также все VOT-хуки из таблицы выше;
   - проверьте сборкой и тестами: `npm run build && node tools/test-vot.mjs && python3 tools/package-ipk.py`.
5. Зафиксируйте коммит, тег (с суффиксом `-vot`, чтобы не пересекаться с тегами `v*` из upstream) и релиз:
   ```bash
   git commit -m "chore: sync upstream Bolli YouTube <ver>"
   git tag -a v<ver>-vot -m "Bolli YouTube VOT <ver>"
   git push origin main v<ver>-vot
   ```
