# Nodus names and artwork

Copyright (c) 2026 VoxMesh

## Scope

The [MIT License](LICENSE) covers the original Nodus Installer software,
including the browser application, build scripts and accompanying documentation.
The following artwork is licensed separately under this policy.

- [Light](docs/installer-light.svg) and [dark](docs/installer-dark.svg) README logos
- [Installer logo](web/installer/installer-logo.svg) embedded by the build in
  the `svg.brand-logo` element of `index.html`

This policy also covers copies of these images in generated or compressed
files. In a file that combines artwork and code, the exception applies only
to the artwork. [Third-party licenses and notices](THIRD_PARTY.md) still apply.

## What you may do

- Copy, modify, build, relink, display and test the software privately with
  these images. You may remove or replace the artwork.
- Develop and share forks. You may keep the supplied artwork in source archives
  and build materials for development, reproduction and relinking. Keep this
  policy with the artwork and preserve third-party notices.
- Redistribute unmodified official releases with their original artwork and
  notices. Identify the source accurately.
- Use the Nodus name to describe origin or compatibility. For example, you can
  label a fork “Based on Nodus Installer, independently maintained”.

## Public distribution of modified builds

Use your own branding for publicly distributed modified builds and their
distribution pages. Replace or omit the official logos wherever they identify
the modified product. Using the official artwork as the brand of such a build
requires separate permission from VoxMesh. Do not imply official status,
sponsorship or endorsement. This policy grants no separate license to market
the artwork on its own.

When replacing the installer logo in a fork, update the expected SHA-256
digest in [the build script](tools/build.mjs) to match your SVG. The script
reads UTF-8, converts CRLF and CR to LF and removes trailing line breaks before
hashing. Update the README images where they identify your build.

## Rights in the software

These terms do not restrict your rights in the MIT-licensed code or in
third-party components. You may modify the combined work for your own use,
reverse engineer it to debug those modifications, and copy the necessary artwork
with the corresponding source and relinking materials for that purpose.
Keep the applicable license texts and provide the source and build materials
required by the respective licenses.
