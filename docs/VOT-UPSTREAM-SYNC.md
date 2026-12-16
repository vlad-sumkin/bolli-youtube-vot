# Обновление форка из upstream `aktiwers/bolli-youtube`

Архитектура форка разделена так, чтобы обновления оригинального **Bolli YouTube** переносились одной командой с минимумом возможных конфликтов.

## Структура файлов

### 1. Изолированные файлы VOT (конфликтов при merge нет)

| Путь | Назначение |
| --- | --- |
| `src/youtube/vot/*` | Ядро перевода (protobuf, OAuth, QR-модал, плеер, громкость, настройки, i18n) |
| `services/org.bolli.youtube.vot/*` | Встроенный webOS JS-сервис (`service.js` + резервный `volume.sh`) |
| `apps/bolli-youtube/icon-yt-*.png`, `logo-yt.*`, `vot.png` | Иконки YouTube и VOT |
| `tools/package-ipk.py`, `tools/test-vot.mjs`, `tools/sync-upstream.sh` | Сборка `.ipk`, автотесты, скрипт синхронизации |

### 2. Точечные хуки в файлах upstream (10 файлов)

| Файл | Что добавлено и что сохранять |
| --- | --- |
| `apps/bolli-youtube/appinfo.json` | Версия 1-в-1 с upstream (`0.1.402` = `0.1.402`) и иконки `icon-yt-*.png`, `#ffffff` |
| `src/youtube/api/version-check.ts` | `var CHECK_URL = '';` (отключает автоперезапись оригинальным Bolli) |
| `src/youtube/api/prefs.ts` | Красная кнопка `action: 'vot'`, `logo: 'youtube'`, `homeIcon: 'youtube'` |
| `src/youtube/ui/home-screen.ts` | `APP_COLOR = '#ffffff'` |
| `src/youtube/ui/logo.ts` | Вариант логотипа `youtube` (`logo-yt`) в `LOGOS` |
| `src/youtube/ui/toast.ts` | Параметр `stay` в `toast()` и функция `hideToast()` |
| `src/youtube/views/shortcuts.ts` | Действие `go('vot', ...)` в списке быстрых кнопок |
| `src/youtube/views/settings.ts` | `votSettingsGroup(votRefresh)` в разделе Add-ons и callback `votRefresh` |
| `src/youtube/player/own-player.ts` | Методы `votContext()` и вызов `votOnVideoChange()` в `reset()` |
| `src/youtube/main.ts` | `setVotContextProvider`, `votWarmup`, `goTo` (`'vot'`), `pointerLayer`, `pressKey`, `staysPut` |

## Порядок обновления из upstream

1. Убедитесь, что рабочее дерево чистое (`git status`).
2. Запустите синхронизацию:
   ```bash
   ./tools/sync-upstream.sh
   ```
   При необходимости явно задайте версию: `./tools/sync-upstream.sh --version X.Y.Z`.
3. Скрипт сам подтянет `upstream/main`, выполнит `git merge --no-commit --no-ff upstream/main`, обновит `appinfo.json` (версия + иконки), переустановит зависимости при изменении `package.json`, затем прогонит `npm run build`, `node tools/test-vot.mjs` (включая **Suite 11: Upstream Hook Integrity Guard**) и `python3 tools/package-ipk.py`.
4. Если при `git merge` возник конфликт (чаще всего `README.md`):
   - оставьте версию 1-в-1 с upstream и иконки YouTube в `appinfo.json`, а также все VOT-хуки из таблицы выше;
   - проверьте сборкой и тестами: `npm run build && node tools/test-vot.mjs && python3 tools/package-ipk.py`.
5. Зафиксируйте коммит, тег (с суффиксом `-vot`, чтобы не пересекаться с тегами `v*` из upstream) и релиз:
   ```bash
   git commit -m "chore: sync upstream Bolli YouTube <ver>"
   git tag -a v<ver>-vot -m "Bolli YouTube VOT <ver>"
   git push origin main v<ver>-vot
   ```
