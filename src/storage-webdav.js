// Connecteur WebDAV (RFC 4918) : Nextcloud, ownCloud, NAS, kDrive, Hetzner Storage Box… Sans dépendance : requêtes par
// src/net.js, réponses PROPFIND lues par expressions (éléments reconnus quel que soit le préfixe d'espace de noms).
// Jeton d'un élément = son chemin sous l'adresse de base, en base64url (« » = la racine).
import { netErr } from './net.js';

const NAME_MAX = 255;
export const encTok = (segs) => Buffer.from(segs.join('/'), 'utf8').toString('base64url');
// Chemin d'un jeton : segments sûrs (ni vide, ni « . » ou « .. », ni séparateur, ni caractère de contrôle).
export function decTok(tok) {
  if (tok === '' || tok == null) return [];
  if (!/^[A-Za-z0-9_-]{1,4096}$/.test(tok)) throw netErr('ENOENT', 'chemin invalide');
  const path = Buffer.from(tok, 'base64url').toString('utf8');
  const segs = path.split('/');
  if (segs.length > 64 || segs.some((s) => !s || s === '.' || s === '..' || s.length > NAME_MAX || /[\\\u0000-\u001f\u007f]/.test(s))) throw netErr('ENOENT', 'chemin invalide');
  return segs;
}

const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k];
});
const el = (name) => new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`, 'gi');
const first = (s, name) => { const m = el(name).exec(s); return m ? decodeXml(m[1].replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '').trim()) : null; };

// Réponse 207 → [{ href, dir, size, mtime, etag, used, available }] (propriétés des blocs propstat en 2xx seulement).
export function parseMultistatus(xml) {
  const out = [];
  for (const m of String(xml).matchAll(el('response'))) {
    const href = first(m[1], 'href');
    if (href == null) continue;
    let props = '';
    for (const ps of m[1].matchAll(el('propstat'))) {
      const st = first(ps[1], 'status');
      if (!st || /\s2\d\d(\s|$)/.test(st)) props += ps[1];
    }
    const num = (name) => { const v = first(props, name); return v != null && /^-?\d+$/.test(v) ? Number(v) : null; };
    const date = Date.parse(first(props, 'getlastmodified') || '');
    out.push({ href, dir: /<(?:[\w.-]+:)?collection[\s/>]/i.test(props), size: num('getcontentlength') ?? 0,
      mtime: Number.isFinite(date) ? date : 0, etag: (first(props, 'getetag') || '').replace(/^W\//, '').replace(/^"|"$/g, '') || null,
      used: num('quota-used-bytes'), available: num('quota-available-bytes') });
  }
  return out;
}

const PROPS = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/></d:prop></d:propfind>';
const QUOTA = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:quota-used-bytes/><d:quota-available-bytes/></d:prop></d:propfind>';

// cfg : { url (collection de base), user } ; secret : { password } ; request : src/net.js déjà lié à allowPrivate.
export function webdavConnector(cfg, secret, { request }) {
  const base = new URL(cfg.url.endsWith('/') ? cfg.url : `${cfg.url}/`);
  const baseSegs = base.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  const auth = cfg.user ? { Authorization: `Basic ${Buffer.from(`${cfg.user}:${secret.password ?? ''}`, 'utf8').toString('base64')}` } : {};
  const urlOf = (segs, dir = false) => `${base.origin}${base.pathname}${segs.map(encodeURIComponent).join('/')}${dir && segs.length ? '/' : ''}`;
  const call = async (method, segs, { dir = false, headers = {}, body = null, timeout } = {}) => {
    const r = await request(urlOf(segs, dir), { method, headers: { ...auth, ...headers }, body, ...(timeout ? { timeout } : {}) });
    if (r.status === 401 || r.status === 403) { r.drain(); throw netErr('EAUTH', `refus ${r.status}`); }
    if (r.status === 507) { r.drain(); throw netErr('EFULL', 'stockage plein'); }
    return r;
  };
  // Chemin (segments décodés) d'un href de la réponse, sous l'adresse de base ; null s'il n'y est pas.
  const segsOf = (href) => {
    let p;
    try { p = new URL(href, base).pathname; } catch { return null; }
    const segs = p.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
    if (segs.length < baseSegs.length || baseSegs.some((s, i) => segs[i] !== s)) return null;
    return segs.slice(baseSegs.length);
  };
  const entry = (segs, x) => ({ tok: encTok(segs), name: segs.at(-1) ?? '', dir: x.dir, size: x.dir ? 0 : x.size, mtime: x.mtime, etag: x.etag,
    parent: encTok(segs.slice(0, -1)) });
  async function propfind(segs, depth, dir) {
    const r = await call('PROPFIND', segs, { dir, headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPS });
    if (r.status === 404) { r.drain(); return null; }
    if (r.status !== 207) { r.drain(); throw netErr('EPROTO', `PROPFIND ${r.status}`); }
    return parseMultistatus(await r.text());
  }

  async function stat(tok) {
    const segs = decTok(tok);
    if (!segs.length) return { tok: '', name: '', dir: true, size: 0, mtime: 0, etag: null, parent: null };
    const list = await propfind(segs, 0, false);
    const x = list?.find((e) => { const s = segsOf(e.href); return s && s.length === segs.length; }) || list?.[0];
    return x ? entry(segs, x) : null;
  }
  async function list(tok) {
    const segs = decTok(tok);
    const rows = await propfind(segs, 1, true);
    if (!rows) throw netErr('ENOENT', 'dossier introuvable');
    const folders = [], files = [];
    for (const x of rows) {
      const s = segsOf(x.href);
      if (!s || s.length !== segs.length + 1 || segs.some((v, i) => s[i] !== v)) continue; // le dossier lui-même, ou hors de lui
      try { decTok(encTok(s)); } catch { continue; } // nom que Crafty ne sait pas désigner
      (x.dir ? folders : files).push(entry(s, x));
    }
    return { folders, files, hidden: 0 };
  }
  const trail = async (tok) => { const segs = decTok(tok); return segs.map((name, i) => ({ tok: encTok(segs.slice(0, i + 1)), name })); };
  const child = (parentTok, name) => stat(encTok([...decTok(parentTok), name]));
  async function read(tok) {
    const r = await call('GET', decTok(tok));
    if (r.status === 404) { r.drain(); throw netErr('ENOENT', 'fichier introuvable'); }
    if (r.status !== 200) { r.drain(); throw netErr('EPROTO', `GET ${r.status}`); }
    const n = Number(r.headers['content-length']);
    return { stream: r.stream, size: Number.isFinite(n) && !r.headers['content-encoding'] ? n : null };
  }
  async function put(segs, src) {
    const r = await call('PUT', segs, { headers: { 'Content-Type': 'application/octet-stream' }, body: src, timeout: 120_000 });
    r.drain();
    if (r.status === 404 || r.status === 409) throw netErr('ENOENT', 'dossier introuvable');
    if (r.status === 413) throw netErr('EFULL', 'fichier refusé (trop gros)');
    if (![200, 201, 204].includes(r.status)) throw netErr('EPROTO', `PUT ${r.status}`);
    const e = await stat(encTok(segs));
    if (!e) throw netErr('EPROTO', 'fichier absent après envoi');
    return e;
  }
  const create = (parentTok, name, src) => put([...decTok(parentTok), name], src);
  const update = (tok, src) => put(decTok(tok), src);
  async function mkdir(parentTok, name) {
    const segs = [...decTok(parentTok), name];
    const r = await call('MKCOL', segs, { dir: true });
    r.drain();
    if (r.status === 405) throw netErr('EEXIST', 'existe déjà');
    if (r.status === 409 || r.status === 404) throw netErr('ENOENT', 'dossier introuvable');
    if (r.status !== 201) throw netErr('EPROTO', `MKCOL ${r.status}`);
    return { tok: encTok(segs), name, dir: true, size: 0, mtime: Date.now(), etag: null, parent: parentTok || '' };
  }
  async function moveTo(tok, target) {
    const segs = decTok(tok), cur = await stat(tok);
    if (!cur) throw netErr('ENOENT', 'introuvable');
    const r = await call('MOVE', segs, { dir: cur.dir, headers: { Destination: urlOf(target, cur.dir), Overwrite: 'F' } });
    r.drain();
    if (r.status === 412) throw netErr('EEXIST', 'existe déjà');
    if (r.status === 404 || r.status === 409) throw netErr('ENOENT', 'introuvable');
    if (![201, 204].includes(r.status)) throw netErr('EPROTO', `MOVE ${r.status}`);
    return { ...cur, ...entry(target, cur) };
  }
  const rename = (tok, name) => moveTo(tok, [...decTok(tok).slice(0, -1), name]);
  const move = (tok, parentTok) => moveTo(tok, [...decTok(parentTok), decTok(tok).at(-1)]);
  async function remove(tok) {
    const segs = decTok(tok);
    if (!segs.length) throw netErr('ENOENT', 'introuvable');
    const cur = await stat(tok);
    if (!cur) return;
    const r = await call('DELETE', segs, { dir: cur.dir });
    r.drain();
    if (![200, 202, 204, 404].includes(r.status)) throw netErr('EPROTO', `DELETE ${r.status}`);
  }
  async function quota() {
    const r = await call('PROPFIND', [], { dir: true, headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' }, body: QUOTA });
    if (r.status !== 207) { r.drain(); return null; }
    const x = parseMultistatus(await r.text())[0];
    if (!x || x.used == null) return null;
    return { used: x.used, total: x.available != null && x.available >= 0 ? x.used + x.available : null };
  }
  const check = async () => { await list(''); };
  return { stat, list, trail, child, read, create, update, mkdir, rename, move, remove, quota, check, isAncestor: (a, b) => { const x = decTok(a), y = decTok(b); return x.length <= y.length && x.every((s, i) => y[i] === s); } };
}
