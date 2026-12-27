<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/installer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/installer-light.svg">
  <img align="right" width="144" src="docs/installer-light.svg" alt="">
</picture>

# Nodus Installer

[Deutsch](README.de.md) · **English** · [Español](README.es.md) · [Français](README.fr.md) · [Русский](README.ru.md)

Use Nodus Installer to flash Nodus Observer over USB and configure the board in Chrome or Edge on your computer.

**Source preview.** This repository contains no firmware or USB kit.

**Target board** — Heltec WiFi LoRa 32 V4 with an OLED display, GC1109 amplifier, 16 MiB flash and 2 MiB PSRAM. First installation requires blank flash. Updates are not supported.

## Test the build

**Leave the board disconnected.** The sample cannot install Nodus Observer. If the installer loads the matching test `release.json` and you confirm a restore from this board’s backup, it can overwrite the firmware, keys and settings.

Tested on Windows 11 x64 with Node.js 24.19.0 and npm 11.17.0. Run in PowerShell from the repository root. Stop on errors.

```powershell
npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
npm ci --prefix web/installer --ignore-scripts --include=optional --no-audit --no-fund
npm test
npm run build -- --sample
```

`--sample` creates `out/` without saving `release.json`. If you serve this directory alone, the installer reports that it cannot load version information. This is expected. Move `out/` before rebuilding.

## Build with a release kit

Set `$kit` to the kit directory and `$sha256` to the SHA-256 of `release.json` from an independent, trusted source. Use 64 lowercase hexadecimal digits. Run this instead of the `--sample` command.

```powershell
npm run build -- --kit "$kit" "$sha256"
```

Use one kit containing `release.json`, `factory.bin`, `firmware.bin`, `partitions.bin`, `fresh-fs.gz` and `usb-kit.zip`. Check board compatibility separately.

First installation requires `template.sha256` and `template.fields`. Resuming on nonempty flash also requires `freshGaps`.

Serve the contents of `out/` and the kit together over HTTPS. The installer checks `release.json` at startup. Include `INSTALL-EN.md`, `INSTALL-RU.md` and `SHA256SUMS.txt` for the links on the page to work.

[Third-party software and licenses](THIRD_PARTY.md)
