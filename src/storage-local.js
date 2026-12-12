// Connecteur « dossier du serveur » : un répertoire monté sur la machine (volume Docker, NAS monté par l'hôte…).
// Réservé à l'administrateur et aux répertoires listés dans EXTERNAL_DIRS par celui qui déploie : jamais un chemin libre.
// Jeton = chemin relatif en base64url (comme WebDAV). Liens symboliques ignorés (ils pourraient sortir du répertoire) ;
// chaque chemin est résolu (realpath) et doit rester sous la racine. Écriture : fichier temporaire à côté puis renommage.
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir as fsMkdir, readdir, realpath, rename as fsRename, rm, stat as fsStat, statfs, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { netErr } from './net.js';
import { decTok, encTok } from './storage-webdav.js';

const TMP = /^\.crafty-[0-9a-f-]{36}\.tmp$/;

export function localConnector(cfg) {
  const root = cfg.root;
  let realRoot = null;
  const rootReal = async () => (realRoot ??= await realpath(root).catch(() => { throw netErr('ENOENT', 'répertoire introuvable'); }));
  const inside = (p, r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
  // Chemin réel d'un élément existant, sous la racine ; null s'il n'existe pas.
  async function existing(segs) {
    const r = await rootReal();
    let p;
    try { p = await realpath(join(r, ...segs)); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }
    if (!inside(p, r)) return null;
    return p;
  }
  const entryOf = (segs, st) => ({ tok: encTok(segs), name: segs.at(-1) ?? '', dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size,
    mtime: Math.round(st.mtimeMs), etag: `${Math.round(st.mtimeMs)}-${st.size}`, parent: encTok(segs.slice(0, -1)) });

  async function stat(tok) {
    const segs = decTok(tok);
    if (!segs.length) { await rootReal(); return { tok: '', name: '', dir: true, size: 0, mtime: 0, etag: null, parent: null }; }
    const p = await existing(segs);
    if (!p) return null;
    const l = await lstat(join(await rootReal(), ...segs)).catch(() => null);
    if (!l || l.isSymbolicLink() || !(l.isFile() || l.isDirectory())) return null;
    return entryOf(segs, l);
  }
  async function list(tok) {
    const segs = decTok(tok), dir = await existing(segs);
    if (!dir) throw netErr('ENOENT', 'dossier introuvable');
    const folders = [], files = [];
    let hidden = 0;
    for (const d of await readdir(dir, { withFileTypes: true })) {
      if (TMP.test(d.name)) continue;
      if (d.name.startsWith('.') || d.isSymbolicLink() || !(d.isFile() || d.isDirectory())) { hidden++; continue; }
      try { decTok(encTok([...segs, d.name])); } catch { hidden++; continue; }
      const st = await lstat(join(dir, d.name)).catch(() => null);
      if (!st) continue;
      (st.isDirectory() ? folders : files).push(entryOf([...segs, d.name], st));
    }
    return { folders, files, hidden };
  }
  const trail = async (tok) => { const segs = decTok(tok); return segs.map((name, i) => ({ tok: encTok(segs.slice(0, i + 1)), name })); };
  const child = (parentTok, name) => stat(encTok([...decTok(parentTok), name]));
  async function read(tok) {
    const e = await stat(tok);
    if (!e || e.dir) throw netErr('ENOENT', 'fichier introuvable');
    return { stream: createReadStream(await existing(decTok(tok))), size: e.size };
  }
  async function put(segs, src) {
    const dir = await existing(segs.slice(0, -1));
    if (!dir) throw netErr('ENOENT', 'dossier introuvable');
    const target = join(dir, segs.at(-1)), tmp = join(dir, `.crafty-${randomUUID()}.tmp`);
    const cur = await lstat(target).catch(() => null);
    if (cur && (cur.isSymbolicLink() || !cur.isFile())) throw netErr('EEXIST', 'existe déjà');
    try { await copyFile(src.file, tmp); await fsRename(tmp, target); }
    catch (e) { await unlink(tmp).catch(() => {}); throw e.code === 'ENOSPC' ? netErr('EFULL', 'stockage plein') : e; }
    return stat(encTok(segs));
  }
  const create = (parentTok, name, src) => put([...decTok(parentTok), name], src);
  const update = (tok, src) => put(decTok(tok), src);
  async function mkdir(parentTok, name) {
    const dir = await existing(decTok(parentTok));
    if (!dir) throw netErr('ENOENT', 'dossier introuvable');
    try { await fsMkdir(join(dir, name)); } catch (e) { throw e.code === 'EEXIST' ? netErr('EEXIST', 'existe déjà') : e; }
    return stat(encTok([...decTok(parentTok), name]));
  }
  async function moveTo(tok, target) {
    const from = await existing(decTok(tok));
    if (!from || !decTok(tok).length || !(await stat(tok))) throw netErr('ENOENT', 'introuvable');
    const dir = await existing(target.slice(0, -1));
    if (!dir) throw netErr('ENOENT', 'dossier introuvable');
    const to = join(dir, target.at(-1));
    if (await lstat(to).catch(() => null)) throw netErr('EEXIST', 'existe déjà');
    await fsRename(from, to);
    return stat(encTok(target));
  }
  const rename = (tok, name) => moveTo(tok, [...decTok(tok).slice(0, -1), name]);
  const move = (tok, parentTok) => moveTo(tok, [...decTok(parentTok), decTok(tok).at(-1)]);
  async function remove(tok) {
    const segs = decTok(tok);
    if (!segs.length || !(await stat(tok))) return;
    await rm(await existing(segs), { recursive: true, force: true });
  }
  async function quota() {
    try { const s = await statfs(await rootReal()); return { used: (s.blocks - s.bfree) * s.bsize, total: s.blocks * s.bsize }; } catch { return null; }
  }
  const check = async () => { const s = await fsStat(await rootReal()); if (!s.isDirectory()) throw netErr('ENOENT', 'répertoire introuvable'); };
  return { stat, list, trail, child, read, create, update, mkdir, rename, move, remove, quota, check,
    isAncestor: (a, b) => { const x = decTok(a), y = decTok(b); return x.length <= y.length && x.every((s, i) => y[i] === s); } };
}
