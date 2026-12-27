<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/installer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/installer-light.svg">
  <img align="right" width="144" src="docs/installer-light.svg" alt="">
</picture>

# Nodus Installer

[Deutsch](README.de.md) · [English](README.md) · [Español](README.es.md) · **Français** · [Русский](README.ru.md)

Nodus Installer permet d’installer Nodus Observer par USB et de configurer la carte dans Chrome ou Edge sur ordinateur.

**Aperçu du code source.** Le micrologiciel et le kit USB ne sont pas fournis.

**Carte compatible** — Heltec WiFi LoRa 32 V4 avec écran OLED, amplificateur GC1109, 16 Mio de mémoire flash et 2 Mio de PSRAM. La première installation exige une mémoire flash vierge. Les mises à jour ne sont pas encore prises en charge.

## Compilation de test

**Laissez la carte débranchée.** Les données de test ne permettent pas d’installer Nodus Observer. Si l’assistant charge le fichier de test `release.json` correspondant et que vous confirmez la restauration d’une sauvegarde de cette carte, il peut écraser le micrologiciel, les clés et les paramètres.

Testé sous Windows 11 x64 avec Node.js 24.19.0 et npm 11.17.0. Exécutez les commandes dans PowerShell à la racine du projet. Arrêtez-vous en cas d’erreur.

```powershell
npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
npm ci --prefix web/installer --ignore-scripts --include=optional --no-audit --no-fund
npm test
npm run build -- --sample
```

L’option `--sample` crée le dossier `out/` sans enregistrer `release.json`. Si votre serveur web ne contient que les fichiers de ce dossier, l’assistant signale qu’il ne peut pas charger les informations de version. Ce message est normal pour ce test. Renommez `out/` avant de relancer la compilation.

## Compilation avec un kit de distribution

Indiquez dans `$kit` le chemin du dossier du kit et dans `$sha256` l’empreinte SHA-256 de `release.json` obtenue auprès d’une source indépendante et fiable. Utilisez 64 chiffres hexadécimaux en minuscules. Remplacez la dernière commande par celle qui suit.

```powershell
npm run build -- --kit "$kit" "$sha256"
```

Le dossier doit contenir `release.json`, `factory.bin`, `firmware.bin`, `partitions.bin`, `fresh-fs.gz` et `usb-kit.zip` du même kit. Vérifiez séparément la compatibilité avec la carte.

La première installation nécessite `template.sha256` et `template.fields`. La reprise sur une mémoire flash déjà utilisée requiert aussi `freshGaps`.

Placez le contenu de `out/` et le kit dans le même dossier sur un serveur HTTPS. L’assistant vérifie `release.json` au démarrage. Seuls les liens de la page nécessitent `INSTALL-EN.md`, `INSTALL-RU.md` et `SHA256SUMS.txt`.

[Composants tiers et licences](THIRD_PARTY.md)
