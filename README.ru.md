<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/installer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/installer-light.svg">
  <img align="right" width="144" src="docs/installer-light.svg" alt="">
</picture>

# Nodus Installer

[Deutsch](README.de.md) · [English](README.md) · [Español](README.es.md) · [Français](README.fr.md) · **Русский**

Nodus Installer помогает установить Nodus Observer через USB и настроить плату в Chrome или Edge на компьютере.

**Здесь только исходный код.** Прошивка и комплект для установки через USB в репозиторий не входят.

**Поддерживаемая плата** — Heltec WiFi LoRa 32 V4 с экраном OLED, усилителем GC1109, 16 МиБ флеш-памяти и 2 МиБ PSRAM. Для первой установки память должна быть пустой. Обновление пока недоступно.

## Пробная сборка

**Не подключайте плату.** Установить Nodus Observer из тестовых данных нельзя. Но если мастер загрузит тестовый `release.json` и вы подтвердите восстановление из копии этой платы, он может перезаписать прошивку, ключи и настройки.

Сборку проверяли в Windows 11 x64 с Node.js 24.19.0 и npm 11.17.0. Запустите команды в PowerShell из корневой папки проекта. При ошибке остановитесь.

```powershell
npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
npm ci --prefix web/installer --ignore-scripts --include=optional --no-audit --no-fund
npm test
npm run build -- --sample
```

При сборке с `--sample` файл `release.json` не сохраняется в `out/`. Если разместить на сервере только содержимое этой папки, мастер покажет сообщение «Не удалось загрузить сведения о версии». Перед повторной сборкой переименуйте папку `out/`.

## Сборка с комплектом прошивки

Запишите в `$kit` путь к папке с комплектом, а в `$sha256` — контрольную сумму SHA-256 файла `release.json` (64 знака, 0–9 и a–f). Получите её из независимого доверенного источника. Вместо команды с `--sample` используйте следующую.

```powershell
npm run build -- --kit "$kit" "$sha256"
```

В одной папке должны быть `release.json`, `factory.bin`, `firmware.bin`, `partitions.bin`, `fresh-fs.gz` и `usb-kit.zip` одной версии. Совместимость с платой проверьте отдельно.

Для первой установки мастер использует поля `template.sha256` и `template.fields`. Чтобы продолжить установку на плате с данными, ему также нужен список `freshGaps`.

Разместите содержимое `out/` и комплект в одной папке на HTTPS-сервере. При запуске мастер проверит `release.json`. Файлы `INSTALL-EN.md`, `INSTALL-RU.md` и `SHA256SUMS.txt` нужны только для ссылок на странице.

[Сторонние компоненты и лицензии](THIRD_PARTY.md)
