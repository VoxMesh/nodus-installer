<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/installer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/installer-light.svg">
  <img align="right" width="144" src="docs/installer-light.svg" alt="">
</picture>

# Nodus Installer

**Deutsch** · [English](README.md) · [Español](README.es.md) · [Français](README.fr.md) · [Русский](README.ru.md)

Mit Nodus Installer installieren Sie Nodus Observer über USB und richten die Platine am Computer in Chrome oder Edge ein.

**Quellcode-Vorschau.** Firmware und USB-Paket sind nicht enthalten.

**Unterstützte Platine** — Heltec WiFi LoRa 32 V4 mit OLED-Display, GC1109-Verstärker, 16 MiB Flash und 2 MiB PSRAM. Für die Erstinstallation muss der Flash-Speicher leer sein. Updates sind noch nicht möglich.

## Test-Build

**Schließen Sie die Platine beim Test nicht an.** Mit den Testdaten lässt sich Nodus Observer nicht installieren. Wenn der Assistent die passende Testdatei `release.json` lädt und Sie die Wiederherstellung aus einer Sicherung dieser Platine bestätigen, kann er Firmware, Schlüssel und Einstellungen überschreiben.

Getestet unter Windows 11 x64 mit Node.js 24.19.0 und npm 11.17.0. Führen Sie die Befehle in PowerShell im Stammverzeichnis des Projekts aus. Brechen Sie bei einem Fehler ab.

```powershell
npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
npm ci --prefix web/installer --ignore-scripts --include=optional --no-audit --no-fund
npm test
npm run build -- --sample
```

Mit `--sample` entsteht das Verzeichnis `out/` ohne `release.json`. Wenn Sie nur dessen Inhalt auf einem Webserver bereitstellen, kann der Assistent die Versionsinformationen nicht laden. Diese Meldung ist beim Test normal. Benennen Sie `out/` vor dem nächsten Build um.

## Build mit einem Release-Paket

Setzen Sie `$kit` auf das Paketverzeichnis und `$sha256` auf die SHA-256-Prüfsumme von `release.json` aus einer unabhängigen, vertrauenswürdigen Quelle. Verwenden Sie 64 Zeichen aus 0–9 und a–f. Ersetzen Sie den letzten Befehl durch diesen Aufruf.

```powershell
npm run build -- --kit "$kit" "$sha256"
```

Das Verzeichnis muss `release.json`, `factory.bin`, `firmware.bin`, `partitions.bin`, `fresh-fs.gz` und `usb-kit.zip` aus demselben Paket enthalten. Prüfen Sie die Kompatibilität mit der Platine separat.

Für die Erstinstallation sind `template.sha256` und `template.fields` erforderlich, beim Fortsetzen mit bereits beschriebenem Flash auch `freshGaps`.

Stellen Sie den Inhalt von `out/` und das Paket im selben Verzeichnis über HTTPS bereit. Der Assistent prüft `release.json` beim Start. Nur die Links auf der Seite benötigen `INSTALL-EN.md`, `INSTALL-RU.md` und `SHA256SUMS.txt`.

[Drittkomponenten und Lizenzen](THIRD_PARTY.md)
