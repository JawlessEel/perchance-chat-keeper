import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const version = manifest.version;

if (manifest.manifest_version !== 3) {
  throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
}
if (!manifest.description || manifest.description.length > 132) {
  throw new Error(`CWS description must be <= 132 chars, got ${manifest.description?.length || 0}`);
}

const distDir = path.join(ROOT, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outZip = path.join(distDir, `perchance-chat-keeper-v${version}.zip`);
if (fs.existsSync(outZip)) fs.unlinkSync(outZip);

const stageDir = path.join(distDir, '_cws_stage');
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

const copyTargets = ['manifest.json', 'icons', 'src'];
for (const rel of copyTargets) {
  fs.cpSync(path.join(ROOT, rel), path.join(stageDir, rel), { recursive: true });
}

if (process.platform === 'win32') {
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${outZip}' -Force`
  ], { stdio: 'inherit' });
} else {
  execFileSync('zip', ['-r', '-q', outZip, '.'], { cwd: stageDir, stdio: 'inherit' });
}

fs.rmSync(stageDir, { recursive: true, force: true });
const size = fs.statSync(outZip).size;
console.log(`Packaged ${outZip} (${(size / 1024).toFixed(1)} KB)`);
