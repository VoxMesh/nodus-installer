import { build } from 'esbuild';
import { readFile, readdir, copyFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [output, manifestSha] = process.argv.slice(2);
if (!output || !/^[a-f0-9]{64}$/.test(manifestSha)) throw Error('Expected output directory and release SHA-256');
const web = fileURLToPath(new URL('.', import.meta.url));
await build({ entryPoints: [join(web, 'install.mjs')], outfile: join(output, 'installer.mjs'), bundle: true,
  format: 'esm', platform: 'browser', target: 'chrome120', minify: true, legalComments: 'eof',
  define: { __RELEASE_SHA__: JSON.stringify(manifestSha) } });
const pins = JSON.parse(await readFile(join(web, 'package-lock.json'), 'utf8'));
const dest = join(output, 'licenses', 'installer');
await mkdir(dest, { recursive: true });
for (const [path, pin] of Object.entries(pins.packages)) {
  if (!path) continue;
  const dir = join(web, path);
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  if (pkg.version !== pin.version || !/^sha512-[A-Za-z0-9+/]+=*$/.test(pin.integrity)) throw Error('Dependency pin differs: ' + path);
  const notices = (await readdir(dir)).filter(n => /^(license|licence|notice|copying)([.-]|$)/i.test(n));
  if (!notices.length) throw Error('Missing installer license: ' + pkg.name);
  for (const n of notices) await copyFile(join(dir, n), join(dest, pkg.name.replaceAll('/', '-') + '-' + pkg.version + '-' + basename(n)));
}
