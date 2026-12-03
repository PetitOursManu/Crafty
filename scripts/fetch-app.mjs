#!/usr/bin/env node
// Usage : node scripts/fetch-app.mjs <slug | propriétaire/slug> [tag]   (défaut : storytold/<slug>)
// Télécharge le zip web officiel de storytold/<slug>, vérifie son SHA-256 (SHA256SUMS.txt de la
// release et empreinte de l'asset donnée par l'API GitHub), le décompresse dans
// vendor/<slug>/<version>/ et met à jour apps.json. Écrit aussi vendor/<slug>/<version>.sha256
// (format sha256sum) pour vérifier plus tard qu'aucun fichier n'a été modifié.
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractZip, sha256, UA } from './vendor-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [arg, wantTag] = process.argv.slice(2);
const [owner, slug] = String(arg || '').includes('/') ? String(arg).toLowerCase().split('/') : ['storytold', arg];
if (!slug || !/^[a-z0-9-]+$/.test(slug) || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(owner)) {
  console.error('usage : node scripts/fetch-app.mjs <slug | propriétaire/slug> [tag]');
  process.exit(2);
}

const headers = { 'User-Agent': UA, Accept: 'application/vnd.github+json' };
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function get(url, binary = false) {
  const r = await fetch(url, { headers: binary ? { 'User-Agent': headers['User-Agent'] } : headers });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} : ${url}`);
  return binary ? Buffer.from(await r.arrayBuffer()) : r.json();
}

const zipRe = new RegExp(`^${slug}-web-(.+)\\.zip$`);
const dl = (tag, name) => `https://github.com/${owner}/${slug}/releases/download/${tag}/${name}`;

// Sans API : tags x.y.z du dépôt (git ls-remote), du plus récent au plus ancien ; la première release dont
// SHA256SUMS.txt nomme un zip web est prise. L'empreinte n'est alors vérifiée que par SHA256SUMS.txt.
async function withoutApi() {
  let tags = [wantTag];
  if (!wantTag) {
    const g = spawnSync('git', ['ls-remote', '--tags', '--refs', `https://github.com/${owner}/${slug}`], { encoding: 'utf8' });
    if (g.status !== 0) throw new Error(`git ls-remote : ${g.stderr.trim()}`);
    tags = g.stdout.split('\n').map((l) => l.split('refs/tags/')[1]).filter((t) => /^v?\d+\.\d+\.\d+$/.test(t || ''))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).slice(0, 5);
  }
  for (const tag of tags) {
    const sums = await get(dl(tag, 'SHA256SUMS.txt'), true).catch(() => null);
    const line = sums?.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).find(([, n]) => zipRe.test(n || ''));
    if (!line) continue;
    return { release: { tag_name: tag, sums: sums.toString('utf8') }, asset: { name: line[1], browser_download_url: dl(tag, line[1]) } };
  }
  return {};
}
let release, asset, releases;
try {
  releases = await get(`https://api.github.com/repos/${owner}/${slug}/releases?per_page=30`);
} catch (e) {
  // API GitHub refusée (proxy, limite de débit) : on passe par git et les téléchargements directs de la release.
  console.warn(`API GitHub indisponible (${e.message}) : tags lus par git, SHA256SUMS.txt de la release seulement.`);
  ({ release, asset } = await withoutApi());
}
for (const r of releases || []) {
  if (r.draft || (wantTag && r.tag_name !== wantTag)) continue;
  const a = r.assets.find((x) => zipRe.test(x.name));
  if (a) { release = r; asset = a; break; }
}
if (!asset) {
  console.error(`Aucun zip web (${slug}-web-<version>.zip) dans les dernières releases de ${owner}/${slug}${wantTag ? ` (tag ${wantTag})` : ''}. Arrêt.`);
  process.exit(1);
}
const version = asset.name.match(zipRe)[1];
console.log(`${slug} : release ${release.tag_name}, ${asset.name}`);

const zip = await get(asset.browser_download_url, true);
asset.size ??= zip.length;
const digest = sha256(zip);
const checks = [];
if (asset.digest) {
  if (asset.digest !== `sha256:${digest}`) throw new Error(`empreinte différente de l'API GitHub : ${asset.digest} / ${digest}`);
  checks.push('digest API GitHub');
}
const sums = release.sums ? { text: release.sums } : release.assets.find((x) => x.name === 'SHA256SUMS.txt');
if (sums) {
  const text = sums.text ?? (await get(sums.browser_download_url, true)).toString('utf8');
  const line = text.split('\n').find((l) => l.trim().endsWith(asset.name));
  if (!line) throw new Error(`${asset.name} absent de SHA256SUMS.txt`);
  if (line.trim().split(/\s+/)[0].toLowerCase() !== digest) throw new Error('SHA-256 différent de SHA256SUMS.txt');
  checks.push('SHA256SUMS.txt');
}
console.log(`SHA-256 ${digest} ${checks.length ? `vérifié (${checks.join(' + ')})` : 'NON vérifié : la release ne publie aucune empreinte'}`);
// Note : SHA256SUMS.txt.asc (signature GPG) existe mais n'est pas vérifiée ici.

const dest = join(ROOT, 'vendor', slug, version);
const { strip, files, existed } = await extractZip(zip, dest);
console.log(existed ? `${dest} existe déjà : pas de réécriture (vérifier avec scripts/verify-vendor.mjs).` : `${files} fichiers dans ${dest}`);

const appsPath = join(ROOT, 'apps.json');
const apps = JSON.parse(await readFile(appsPath, 'utf8').catch(() => '{}'));
apps[slug] = {
  enabled: false, // à passer à true après les essais (CLAUDE.md, « Ajouter une application »)
  ...apps[slug],
  version,
  tag: release.tag_name,
  zip: asset.name,
  zipSize: asset.size,
  sha256: digest,
  sha256Source: checks,
  stripPrefix: strip || null,
  repo: `${owner}/${slug}`,
  source: `https://github.com/${owner}/${slug}/releases/tag/${release.tag_name}`,
};
await writeFile(appsPath, JSON.stringify(apps, null, 2) + '\n');
console.log(`apps.json : ${slug} → ${version}`);
