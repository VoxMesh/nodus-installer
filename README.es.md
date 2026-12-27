<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/installer-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/installer-light.svg">
  <img align="right" width="144" src="docs/installer-light.svg" alt="">
</picture>

# Nodus Installer

[Deutsch](README.de.md) · [English](README.md) · **Español** · [Français](README.fr.md) · [Русский](README.ru.md)

Con Nodus Installer puedes instalar Nodus Observer por USB y configurar la placa desde Chrome o Edge en tu ordenador.

**Versión preliminar del código fuente.** No se incluyen el firmware ni el kit USB.

**Placa compatible** — Heltec WiFi LoRa 32 V4 con pantalla OLED, amplificador GC1109, 16 MiB de memoria flash y 2 MiB de PSRAM. La primera instalación requiere que la memoria flash esté vacía. Todavía no se admiten actualizaciones.

## Compilación de prueba

**Deja la placa desconectada.** Los datos de prueba no permiten instalar Nodus Observer. Si el asistente carga el archivo de prueba `release.json` correspondiente y confirmas la restauración de una copia de esa placa, puede sobrescribir el firmware, las claves y la configuración.

Probado en Windows 11 x64 con Node.js 24.19.0 y npm 11.17.0. Ejecuta los comandos en PowerShell desde la raíz del proyecto. Si alguno falla, detente.

```powershell
npm ci --ignore-scripts --include=dev --include=optional --no-audit --no-fund
npm ci --prefix web/installer --ignore-scripts --include=optional --no-audit --no-fund
npm test
npm run build -- --sample
```

La opción `--sample` crea `out/` sin guardar `release.json`. Si publicas solo el contenido de esa carpeta en un servidor web, el asistente indicará que no pudo cargar la información de la versión. Es normal en esta prueba. Cambia el nombre de `out/` antes de volver a compilar.

## Compilación con un kit de distribución

Asigna a `$kit` la ruta de la carpeta del kit y a `$sha256` el hash SHA-256 de `release.json` obtenido de una fuente independiente y fiable. Usa 64 dígitos hexadecimales en minúsculas. Sustituye el último comando por el siguiente.

```powershell
npm run build -- --kit "$kit" "$sha256"
```

La carpeta debe contener `release.json`, `factory.bin`, `firmware.bin`, `partitions.bin`, `fresh-fs.gz` y `usb-kit.zip` del mismo kit. Comprueba por separado la compatibilidad con la placa.

La primera instalación requiere `template.sha256` y `template.fields`. Para reanudarla si la memoria flash ya contiene datos, también hace falta `freshGaps`.

Sirve el contenido de `out/` y el kit por HTTPS desde la misma carpeta. El asistente comprueba `release.json` al iniciarse. Los archivos `INSTALL-EN.md`, `INSTALL-RU.md` y `SHA256SUMS.txt` solo se necesitan para los enlaces de la página.

[Componentes de terceros y licencias](THIRD_PARTY.md)
