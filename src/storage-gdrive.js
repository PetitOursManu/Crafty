// Connecteur Google Drive (API Drive v3, OAuth 2.0 avec jeton de renouvellement). « Mon Drive » seulement : ni les Drive
// partagés ni « Partagés avec moi ». Jeton d'un élément = son identifiant Drive (« » = la racine).
// Les documents Google (Docs, Sheets, Slides…) n'ont pas d'octets à télécharger : ils ne sont pas listés (comptés dans
// hidden). Supprimer = mettre dans la corbeille de Drive. Écrit d'après la documentation de Google ; essayé contre un
// faux serveur (test/storage.test.js), pas contre Google.
import { netErr } from './net.js';

export const GOOGLE = { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
  api: 'https://www.googleapis.com/drive/v3', upload: 'https://www.googleapis.com/upload/drive/v3' };
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/drive';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,size,modifiedTime,md5Checksum,version,parents,trashed';
const ID = /^[A-Za-z0-9_-]{1,200}$/;

// Échange du code ou du jeton de renouvellement contre un jeton d'accès.
export async function googleToken(request, ep, params) {
  const r = await request(ep.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params).toString() });
  const d = await r.json();
  if (r.status !== 200 || !d?.access_token) throw netErr(d?.error === 'invalid_grant' ? 'EREAUTH' : 'EAUTH', `jeton refusé (${d?.error || r.status})`);
  return d;
}

// cfg : { email } ; secret : { refresh } ; ctx : { request, ep (adresses), client: () => ({ clientId, clientSecret }), tokens (cache) }.
export function gdriveConnector(cfg, secret, { request, ep = GOOGLE, client, cache }) {
  const nodes = (cache.nodes ??= new Map()); // id → { name, parent }
  const idOf = (tok) => { if (tok === '' || tok == null) return 'root'; if (!ID.test(tok)) throw netErr('ENOENT', 'identifiant invalide'); return tok; };
  async function accessToken(force = false) {
    if (!force && cache.token && cache.exp > Date.now() + 60_000) return cache.token;
    const { clientId, clientSecret } = client();
    if (!clientId || !clientSecret || !secret.refresh) throw netErr('EREAUTH', 'connexion Google à refaire');
    const d = await googleToken(request, ep, { grant_type: 'refresh_token', refresh_token: secret.refresh, client_id: clientId, client_secret: clientSecret });
    cache.token = d.access_token; cache.exp = Date.now() + (Number(d.expires_in) || 3600) * 1000;
    return cache.token;
  }
  async function call(method, url, { headers = {}, body = null, timeout } = {}, retry = true) {
    const r = await request(url, { method, headers: { Authorization: `Bearer ${await accessToken()}`, ...headers }, body, ...(timeout ? { timeout } : {}) });
    if (r.status === 401 && retry && !(body && typeof body === 'object' && !Buffer.isBuffer(body))) { r.drain(); await accessToken(true); return call(method, url, { headers, body, timeout }, false); }
    if (r.status === 401) { r.drain(); throw netErr('EREAUTH', 'connexion Google à refaire'); }
    if (r.status === 403 || r.status === 429) {
      // Raison donnée par Google : API non activée dans le projet (accessNotConfigured / SERVICE_DISABLED), quota, débit…
      const d = await r.json(), e = d?.error || {};
      const why = [e.errors?.[0]?.reason, ...(e.details || []).map((x) => x?.reason)].filter(Boolean).join(' ');
      const code = /accessNotConfigured|SERVICE_DISABLED/i.test(why) ? 'EDISABLED' : /storageQuota|quotaExceeded/i.test(why) ? 'EFULL'
        : r.status === 429 || /rate/i.test(why) ? 'EBUSY' : 'EAUTH';
      throw netErr(code, `Drive ${r.status} ${why} ${String(e.message || '').slice(0, 200)}`.trim());
    }
    return r;
  }
  const json = async (method, url, data) => {
    const r = await call(method, url, data === undefined ? {} : { headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(data) });
    if (r.status === 404) { r.drain(); return null; }
    const d = await r.json();
    if (r.status < 200 || r.status >= 300 || !d) throw netErr('EPROTO', `Drive ${r.status} ${d?.error?.message || ''}`.trim());
    return d;
  };
  let rootId = null;
  const root = async () => (rootId ??= (await json('GET', `${ep.api}/files/root?fields=id`))?.id || 'root');
  const entry = (f, parent) => {
    nodes.set(f.id, { name: f.name, parent: f.parents?.[0] ?? parent ?? null });
    if (nodes.size > 20_000) nodes.clear();
    const mtime = Date.parse(f.modifiedTime || '');
    return { tok: f.id, name: f.name, dir: f.mimeType === FOLDER, size: Number(f.size) || 0, mtime: Number.isFinite(mtime) ? mtime : 0,
      etag: f.md5Checksum || (f.version ? `v${f.version}` : null), parent: f.parents?.[0] ?? parent ?? null, native: f.mimeType !== FOLDER && String(f.mimeType).startsWith('application/vnd.google-apps.') };
  };
  // parent rendu en jeton : « » si c'est la racine.
  const out = async (e) => ({ ...e, parent: e.parent && e.parent !== (await root()) ? e.parent : '' });

  async function stat(tok) {
    if (tok === '' || tok == null) return { tok: '', name: '', dir: true, size: 0, mtime: 0, etag: null, parent: null };
    const f = await json('GET', `${ep.api}/files/${idOf(tok)}?fields=${FIELDS}`);
    if (!f || f.trashed) return null;
    if (f.id === (await root())) return { tok: '', name: '', dir: true, size: 0, mtime: 0, etag: null, parent: null };
    const e = entry(f);
    return e.native ? null : out(e);
  }
  async function list(tok) {
    const id = idOf(tok), folders = [], files = [];
    let hidden = 0, page = '';
    for (let i = 0; i < 20; i++) {
      const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: '1000', orderBy: 'folder,name_natural', spaces: 'drive' });
      if (page) q.set('pageToken', page);
      const d = await json('GET', `${ep.api}/files?${q}`);
      if (!d) throw netErr('ENOENT', 'dossier introuvable');
      for (const f of d.files || []) {
        const e = entry(f, id === 'root' ? await root() : id);
        if (e.native) { hidden++; continue; }
        (e.dir ? folders : files).push(await out(e));
      }
      page = d.nextPageToken || '';
      if (!page) break;
    }
    return { folders, files, hidden };
  }
  // Fil d'Ariane : remontée des parents (cache rempli par les listes), 30 niveaux au plus.
  async function trail(tok) {
    if (tok === '' || tok == null) return [];
    const r = await root(), chain = [];
    let id = idOf(tok);
    for (let i = 0; i < 30 && id && id !== r; i++) {
      let n = nodes.get(id);
      if (!n) { const f = await json('GET', `${ep.api}/files/${id}?fields=${FIELDS}`); if (!f) break; entry(f); n = nodes.get(id); }
      chain.unshift({ tok: id, name: n.name });
      id = n.parent;
    }
    return chain;
  }
  async function child(parentTok, name) {
    const esc = String(name).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const q = new URLSearchParams({ q: `'${idOf(parentTok)}' in parents and name = '${esc}' and trashed = false`, fields: `files(${FIELDS})`, pageSize: '10', spaces: 'drive' });
    const d = await json('GET', `${ep.api}/files?${q}`);
    const f = (d?.files || []).find((x) => x.name === name);
    return f ? out(entry(f)) : null;
  }
  async function read(tok) {
    const r = await call('GET', `${ep.api}/files/${idOf(tok)}?alt=media`);
    if (r.status === 404) { r.drain(); throw netErr('ENOENT', 'fichier introuvable'); }
    if (r.status !== 200) { r.drain(); throw netErr('EPROTO', `Drive ${r.status}`); }
    const n = Number(r.headers['content-length']);
    return { stream: r.stream, size: Number.isFinite(n) && !r.headers['content-encoding'] ? n : null };
  }
  // Envoi « resumable » en une fois : session ouverte avec les métadonnées, puis les octets en flux.
  async function upload(method, url, meta, src) {
    const start = await call(method, url, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'X-Upload-Content-Type': 'application/octet-stream',
      'X-Upload-Content-Length': String(src.size) }, body: JSON.stringify(meta) });
    start.drain();
    const session = start.headers.location;
    if (start.status === 404) throw netErr('ENOENT', 'introuvable');
    if (start.status !== 200 || !session) throw netErr('EPROTO', `Drive ${start.status}`);
    const r = await request(session, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: src, timeout: 120_000 });
    const d = await r.json();
    if (r.status === 403 || r.status === 507) throw netErr('EFULL', 'stockage plein');
    if (r.status !== 200 && r.status !== 201 || !d?.id) throw netErr('EPROTO', `Drive ${r.status}`);
    return stat(d.id);
  }
  const create = (parentTok, name, src) => upload('POST', `${ep.upload}/files?uploadType=resumable`, { name, parents: [idOf(parentTok)] }, src);
  const update = (tok, src) => upload('PATCH', `${ep.upload}/files/${idOf(tok)}?uploadType=resumable`, {}, src);
  async function mkdir(parentTok, name) {
    const f = await json('POST', `${ep.api}/files?fields=${FIELDS}`, { name, mimeType: FOLDER, parents: [idOf(parentTok)] });
    if (!f) throw netErr('ENOENT', 'dossier introuvable');
    return out(entry(f));
  }
  async function rename(tok, name) {
    const f = await json('PATCH', `${ep.api}/files/${idOf(tok)}?fields=${FIELDS}`, { name });
    if (!f) throw netErr('ENOENT', 'introuvable');
    return out(entry(f));
  }
  async function move(tok, parentTok) {
    const cur = await json('GET', `${ep.api}/files/${idOf(tok)}?fields=${FIELDS}`);
    if (!cur) throw netErr('ENOENT', 'introuvable');
    const q = new URLSearchParams({ addParents: parentTok ? idOf(parentTok) : await root(), removeParents: (cur.parents || []).join(','), fields: FIELDS });
    const f = await json('PATCH', `${ep.api}/files/${cur.id}?${q}`, {});
    if (!f) throw netErr('ENOENT', 'introuvable');
    return out(entry(f));
  }
  async function remove(tok) {
    if (tok === '' || tok == null) throw netErr('ENOENT', 'introuvable');
    await json('PATCH', `${ep.api}/files/${idOf(tok)}?fields=id`, { trashed: true });
    nodes.delete(tok);
  }
  async function quota() {
    const d = await json('GET', `${ep.api}/about?fields=storageQuota`);
    const used = Number(d?.storageQuota?.usage), total = Number(d?.storageQuota?.limit);
    return Number.isFinite(used) ? { used, total: Number.isFinite(total) && total > 0 ? total : null } : null;
  }
  const check = async () => { await root(); };
  // a est-il b ou l'un de ses dossiers parents ?
  async function isAncestor(a, b) {
    if (a === '' || a == null) return true;
    return (await trail(b)).some((n) => n.tok === a);
  }
  return { stat, list, trail, child, read, create, update, mkdir, rename, move, remove, quota, check, isAncestor };
}
