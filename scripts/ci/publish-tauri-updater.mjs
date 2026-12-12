// Publishes Tauri desktop bundles and the static updater JSON that
// tauri-plugin-updater reads. Mirrors electron/publish-updates.mjs: bundles
// go to the versioned release, then latest.json (stable) or nightly.json is
// uploaded to the channel release so desktop clients can check it.
//
// Usage: node scripts/ci/publish-tauri-updater.mjs [bundle-dir]
// Environment: TAG, VERSION, SHA (as with electron/publish-updates.mjs).
//
// Bundle file names come from `tauri build` with createUpdaterArtifacts:
//   Sable_<version>_x86_64-setup.exe(.sig)   -> windows-x86_64
//   Sable_<version>_x86_64_en-US.msi(.sig)   -> windows-x86_64 (fallback)
//   Sable_<version>_amd64.AppImage(.sig)     -> linux-x86_64
//   Sable_<version>_aarch64.AppImage(.sig)   -> linux-aarch64
//   Sable_<version>_<arch>.app.tar.gz(.sig)  -> darwin-<arch>
// Unsigned builds (no TAURI_SIGNING_PRIVATE_KEY) produce no .sig files and
// cannot be auto-installed; they are still uploaded for manual install.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { repository, server } from '../lib/forgejo.mjs';

const tag = process.env.TAG;
const version = process.env.VERSION;
const sha = process.env.SHA;
if (!tag || !version || !sha) throw new Error('TAG, VERSION and SHA are required');

const channel = version.includes('-nightly.') ? 'nightly' : 'latest';
const directory = resolve(process.argv[2] ?? 'tauri-release');
const files = readdirSync(directory, { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);

const releaseUrl = `${server}/${repository}/releases/download/${encodeURIComponent(tag)}`;
const artifactUrl = (name) => `${releaseUrl}/${encodeURIComponent(name)}`;

function archOf(name) {
  if (name.includes('aarch64')) return 'aarch64';
  if (name.includes('arm64')) return 'aarch64';
  return 'x86_64';
}

function platformOf(name) {
  if (name.endsWith('.exe')) return `windows-${archOf(name)}`;
  if (name.endsWith('.msi')) return `windows-${archOf(name)}`;
  if (name.endsWith('.AppImage')) return `linux-${archOf(name)}`;
  if (name.endsWith('.app.tar.gz')) return `darwin-${archOf(name)}`;
  return null;
}

const platforms = {};
const artifacts = [];
for (const name of files) {
  const platform = platformOf(name);
  if (!platform) continue;
  const signature = readFileSync(join(directory, `${name}.sig`), 'utf8').trim();
  // The NSIS installer wins over the MSI when both exist for a platform.
  const current = platforms[platform];
  if (!current || name.endsWith('.exe')) {
    platforms[platform] = { url: artifactUrl(name), signature };
  }
  artifacts.push(name, `${name}.sig`);
}

// deb/rpm carry no signatures; ship them for the package registries.
for (const name of files) {
  if (name.endsWith('.deb') || name.endsWith('.rpm')) artifacts.push(name);
}

if (Object.keys(platforms).length === 0) {
  throw new Error(`No signed Tauri bundles found in ${directory}`);
}

const manifest = {
  version,
  notes: '',
  pub_date: new Date().toISOString(),
  platforms,
};
const manifestName = `${channel}.json`;
writeFileSync(join(directory, manifestName), `${JSON.stringify(manifest, null, 2)}\n`);

const release = join(import.meta.dirname, 'forgejo-release.mjs');
const run = (...args) => execFileSync(process.execPath, [release, ...args], { stdio: 'inherit' });

// Upload installers and signatures before publishing the channel manifest.
run('upload', ...artifacts.map((name) => join(directory, name)));
run(
  'ensure',
  '--tag',
  channel,
  '--sha',
  sha,
  '--prerelease',
  String(channel === 'nightly'),
  '--title',
  channel === 'nightly' ? 'Nightly channel' : 'Latest stable',
  '--notes',
  `Tauri update metadata for ${version}. Bundles live on the ${tag} release.`
);
run('upload', '--tag', channel, join(directory, manifestName));
