# Third-party software

VoxMesh licenses the original Nodus Installer code under the [MIT License](LICENSE).
The [artwork policy](BRANDING.md) covers the Nodus logos. Third-party components
retain their own licenses and copyright notices.

## Build dependencies

This source preview includes lockfiles and notices. npm downloads the packages
when you build the installer. The [build lockfile](package-lock.json) and the
[browser lockfile](web/installer/package-lock.json) specify the package archives
and their SHA-512 integrity values.

The build uses esbuild. In the browser, esptool-js communicates with the
bootloader, @noble/hashes computes hashes, and @peculiar/x509 and
reflect-metadata support certificate handling.

The table includes direct and transitive dependencies for Windows x64. npm
selects the esbuild binary for your operating system and processor. The Windows
x64 package uses the esbuild license linked below.

| npm package | Version | License | License files and notices |
|---|---|---|---|
| `@esbuild/win32-x64` | 0.25.12 | MIT | [LICENSE.md](licenses/esbuild-0.25.12-LICENSE.md) |
| `@noble/hashes` | 1.8.0 | MIT | [LICENSE](licenses/@noble-hashes-1.8.0-LICENSE) |
| `@peculiar/asn1-asym-key` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-asym-key-3.1.0-LICENSE) |
| `@peculiar/asn1-cms` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-cms-3.1.0-LICENSE) |
| `@peculiar/asn1-csr` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-csr-3.1.0-LICENSE) |
| `@peculiar/asn1-ecc` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-ecc-3.1.0-LICENSE) |
| `@peculiar/asn1-pfx` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-pfx-3.1.0-LICENSE) |
| `@peculiar/asn1-pkcs8` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-pkcs8-3.1.0-LICENSE) |
| `@peculiar/asn1-pkcs9` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-pkcs9-3.1.0-LICENSE) |
| `@peculiar/asn1-rsa` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-rsa-3.1.0-LICENSE) |
| `@peculiar/asn1-schema` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-schema-3.1.0-LICENSE) |
| `@peculiar/asn1-x509` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-x509-3.1.0-LICENSE) |
| `@peculiar/asn1-x509-attr` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-x509-attr-3.1.0-LICENSE) |
| `@peculiar/asn1-x509-post-quantum` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-asn1-x509-post-quantum-3.1.0-LICENSE) |
| `@peculiar/utils` | 4.1.1 | MIT | [LICENSE](licenses/@peculiar-utils-4.1.1-LICENSE) |
| `@peculiar/x509` | 3.1.0 | MIT | [LICENSE](licenses/@peculiar-x509-3.1.0-LICENSE) |
| `asn1js` | 4.1.0 | BSD-3-Clause | [LICENSE](licenses/asn1js-4.1.0-LICENSE) |
| `atob-lite` | 2.0.0 | MIT | [LICENSE.md](licenses/atob-lite-2.0.0-LICENSE.md) |
| `esbuild` | 0.25.12 | MIT | [LICENSE.md](licenses/esbuild-0.25.12-LICENSE.md) |
| `esptool-js` | 0.7.1 | Apache-2.0 | [LICENSE](licenses/esptool-js-0.7.1-LICENSE) |
| `pako` | 2.2.0 | (MIT AND Zlib) | [LICENSE](licenses/pako-2.2.0-LICENSE), [Zlib.txt](licenses/pako-2.2.0-Zlib.txt) |
| `reflect-metadata` | 0.2.2 | Apache-2.0 | [AUTHORS.md](licenses/reflect-metadata-0.2.2-AUTHORS.md), [CopyrightNotice.txt](licenses/reflect-metadata-0.2.2-CopyrightNotice.txt), [LICENSE](licenses/reflect-metadata-0.2.2-LICENSE) |
| `tslib` | 1.14.1 | 0BSD | [CopyrightNotice.txt](licenses/tslib-1.14.1-CopyrightNotice.txt), [LICENSE.txt](licenses/tslib-1.14.1-LICENSE.txt) |
| `tsyringe` | 4.10.0 | MIT | [LICENSE](licenses/tsyringe-4.10.0-LICENSE) |

## Redistribution

For pako, the table links to both the MIT license and the Zlib notice from
`lib/zlib/deflate.js`. The entries for reflect-metadata and tslib include
separate copyright notices.

Keep the applicable licenses, copyright notices and attributions with the
components you redistribute. Before distributing a compiled installer, check
which libraries and bootloader files the build actually includes and provide
the notices and other materials their licenses require.
