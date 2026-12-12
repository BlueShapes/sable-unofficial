// Places the pinned FFmpeg sidecar binary (scripts/ci/ffmpeg-manifest.json)
// at src-tauri/binaries/ffmpeg-<host-triple>[.exe] for `tauri build`.
//
// Windows and Linux download the BtbN static GPL builds, verify the SHA-256
// and extract bin/ffmpeg. macOS re-encodes through VideoToolbox instead, so
// it only needs the file to exist at bundle time; a stub that fails loudly
// is written rather than downloading a macOS build.
//
// Usage: node scripts/ci/fetch-ffmpeg.mjs

import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(readFileSync(join(root, 'scripts/ci/ffmpeg-manifest.json'), 'utf8'));

const arch = process.arch === 'arm64' ? 'aarch64' : process.arch;
const hostKey = process.platform === 'win32' ? 'windows' : process.platform;
const spec = manifest.platforms[`${hostKey}-${arch === 'x64' ? 'x86_64' : arch}`] ?? manifest.platforms[`${hostKey}-x86_64`];
const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const extension = isWindows ? '.exe' : '';

const targetTriple = execFileSync('rustc', ['--print', 'host-tuple']).toString().trim();
const destDir = join(root, 'src-tauri/binaries');
const dest = join(destDir, `ffmpeg-${targetTriple}${extension}`);
mkdirSync(destDir, { recursive: true });

if (isMac) {
  writeFileSync(dest, '#!/bin/sh\necho "ffmpeg sidecar is not bundled on macOS; H.264 export uses VideoToolbox" >&2\nexit 1\n');
  chmodSync(dest, 0o755);
  console.log(`wrote macOS stub ${dest}`);
  process.exit(0);
}

if (!spec) throw new Error(`No pinned FFmpeg build for ${hostKey}-${arch}`);

const work = mkdtempSync(join(tmpdir(), 'sable-ffmpeg-'));
const archive = join(work, spec.archiveFile);
console.log(`downloading ${spec.url}`);
const response = await fetch(spec.url);
if (!response.ok) throw new Error(`Download failed: ${response.status}`);
const bytes = Buffer.from(await response.arrayBuffer());
const sha256 = createHash('sha256').update(bytes).digest('hex');
if (sha256 !== spec.sha256) {
  throw new Error(`SHA-256 mismatch for ${spec.archiveFile}: got ${sha256}, expected ${spec.sha256}`);
}
writeFileSync(archive, bytes);

const extracted = join(work, 'extracted');
mkdirSync(extracted, { recursive: true });
if (archive.endsWith('.zip')) {
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${extracted}' -Force`,
  ]);
} else {
  execFileSync('tar', ['-xJf', archive, '-C', extracted]);
}

// BtbN archives wrap the binaries in a versioned top-level directory.
const { readdirSync } = await import('node:fs');
const top = readdirSync(extracted, { withFileTypes: true }).filter((e) => e.isDirectory());
const found = top.flatMap((dir) => {
  const base = join(extracted, dir.name);
  return existsSync(join(base, spec.binaryInArchive)) ? [join(base, spec.binaryInArchive)] : [];
});
if (found.length === 0) throw new Error(`bin/ffmpeg not found in ${spec.archiveFile}`);
copyFileSync(found[0], dest);
chmodSync(dest, 0o755);
console.log(`wrote ${dest}`);
