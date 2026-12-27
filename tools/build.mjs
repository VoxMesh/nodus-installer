import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fromDirectory, sample, sampleSha, sha256, verify } from './inputs.mjs';

const args = process.argv.slice(2);
let pin;
if (args.length === 1 && args[0] === '--sample') {
  const files = sample();
  pin = await verify(name => files.get(name), sampleSha);
  console.log('Test inputs only');
} else if (args.length === 3 && args[0] === '--kit') {
  pin = await verify(fromDirectory(args[1]), args[2]);
} else {
  throw Error('Use --sample or --kit DIRECTORY TRUSTED_SHA256');
}

const web = 'web/installer';
const html = (await readFile(join(web, 'index.html'), 'utf8')).replace(/\r\n?/g, '\n');
const logo = (await readFile(join(web, 'installer-logo.svg'), 'utf8')).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
const marker = '<!-- brand -->';
if (html.split(marker).length !== 2 ||
    sha256(logo) !== 'bb193159449569e9989d595a84bff171ed9ea4d39401a04bd18089f7ffd70352') {
  throw Error('Unexpected Installer logo or placeholder');
}

const inlineLogo = logo.replace('<svg ', '<svg class="brand-logo" focusable="false" ');
const output = 'out';
await mkdir(output);
execFileSync(process.execPath, [join(web, 'bundle.mjs'), output, pin], { stdio: 'inherit', timeout: 60000 });
await copyFile(join(web, 'installer.css'), join(output, 'installer.css'));
await writeFile(join(output, 'index.html'), html.replace(marker, () => inlineLogo), { flag: 'wx' });
console.log('Browser files built in out/ for manifest ' + pin);
