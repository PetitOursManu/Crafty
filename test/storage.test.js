// Stockages externes (src/storage.js) contre un faux serveur WebDAV / Nextcloud en mémoire, et répertoire du serveur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PDF } from './helpers.js';
import { isPrivateAddress, checkUrl } from '../src/net.js';
import { parseMultistatus } from '../src/storage-webdav.js';

// Faux WebDAV : préfixes servis → arbre en mémoire (chemin décodé → { dir, data, mtime }).
function fakeDav({ user = 'alice', password = 'secret' } = {}) {
  const items = new Map([['', { dir: true }]]);
  const PREFIXES = ['/dav/', '/remote.php/dav/files/alice/'];
  let polls = 0;
  const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    // Nextcloud : connexion par navigateur (Login Flow v2) et identifiant du compte.
    if (url.pathname === '/index.php/login/v2' && req.method === 'POST') {
      const base = `http://${req.headers.host}`;
      return res.end(JSON.stringify({ login: `${base}/login/v2/flow/abc`, poll: { token: 'tok', endpoint: `${base}/login/v2/poll` } }));
    }
    if (url.pathname === '/login/v2/poll') {
      if (++polls < 2) { res.statusCode = 404; return res.end('[]'); }
      return res.end(JSON.stringify({ server: `http://${req.headers.host}`, loginName: 'alice@example.org', appPassword: password }));
    }
    const auth = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
    if (auth !== `${user}:${password}` && auth !== `alice@example.org:${password}`) { res.statusCode = 401; return res.end(); }
    if (url.pathname === '/ocs/v2.php/cloud/user') return res.end(JSON.stringify({ ocs: { data: { id: 'alice' } } }));
    const prefix = PREFIXES.find((p) => url.pathname.startsWith(p) || `${url.pathname}/` === p);
    if (!prefix) { res.statusCode = 404; return res.end(); }
    const pathOf = (p) => decodeURIComponent(p.slice(prefix.length)).replace(/\/$/, '');
    const path = pathOf(url.pathname.length < prefix.length ? prefix : url.pathname);
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const it = items.get(path);
    const prop = (p, x) => `<d:response><d:href>${prefix}${p.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${x.dir && p ? '/' : ''}</d:href><d:propstat><d:prop>`
      + `<d:resourcetype>${x.dir ? '<d:collection/>' : ''}</d:resourcetype>${x.dir ? '' : `<d:getcontentlength>${x.data.length}</d:getcontentlength><d:getetag>"${x.mtime}"</d:getetag>`}`
      + `<d:getlastmodified>${new Date(x.mtime || 0).toUTCString()}</d:getlastmodified><d:quota-used-bytes>100</d:quota-used-bytes><d:quota-available-bytes>900</d:quota-available-bytes>`
      + `</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    switch (req.method) {
      case 'PROPFIND': {
        if (!it) { res.statusCode = 404; return res.end(); }
        let xml = prop(path, it);
        if (req.headers.depth === '1' && it.dir) for (const [k, v] of items) if (k && (k.includes('/') ? k.slice(0, k.lastIndexOf('/')) : '') === path) xml += prop(k, v);
        res.statusCode = 207; return res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${xml}</d:multistatus>`);
      }
      case 'GET': if (!it || it.dir) { res.statusCode = 404; return res.end(); } return res.end(it.data);
      case 'PUT': if (!items.get(parent)?.dir) { res.statusCode = 409; return res.end(); }
        res.statusCode = it ? 204 : 201; items.set(path, { dir: false, data: body, mtime: Date.now() + items.size }); return res.end();
      case 'MKCOL': if (it) { res.statusCode = 405; return res.end(); } if (!items.get(parent)?.dir) { res.statusCode = 409; return res.end(); }
        items.set(path, { dir: true, mtime: Date.now() }); res.statusCode = 201; return res.end();
      case 'MOVE': {
        const to = pathOf(new URL(req.headers.destination).pathname);
        if (!it) { res.statusCode = 404; return res.end(); }
        if (items.has(to)) { res.statusCode = 412; return res.end(); }
        for (const [k, v] of [...items]) if (k === path || k.startsWith(`${path}/`)) { items.delete(k); items.set(to + k.slice(path.length), v); }
        res.statusCode = 201; return res.end();
      }
      case 'DELETE': for (const k of [...items.keys()]) if (k === path || k.startsWith(`${path}/`)) items.delete(k); res.statusCode = 204; return res.end();
      default: res.statusCode = 405; return res.end(xmlEsc(''));
    }
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ items, base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() })));
}

async function setup(opts = {}) {
  const dav = await fakeDav();
  const s = await startServer({ storageOptions: { secret: 'secret-de-test', ...opts } });
  const admin = s.client();
  assert.equal((await admin.post('/api/auth/register', { username: 'admin', password: 'motdepasse1' })).status, 201);
  return { dav, s, admin, close: () => { s.close(); dav.close(); } };
}
async function addUser(s, admin, username = 'bob') {
  await admin.patch('/api/admin/settings', { signup_open: true });
  const u = s.client();
  assert.equal((await u.post('/api/auth/register', { username, password: 'motdepasse1' })).status, 201);
  return u;
}

test('adresses privées refusées, analyse PROPFIND', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0.0.0.0', 'pas-une-ip'])
    assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) assert.equal(isPrivateAddress(a), false, a);
  assert.throws(() => checkUrl('http://127.0.0.1/dav'), { code: 'EPRIVATE' });
  assert.throws(() => checkUrl('http://[::1]/'), { code: 'EPRIVATE' });
  assert.throws(() => checkUrl('ftp://exemple.org/'), { code: 'EURL' });
  assert.throws(() => checkUrl('https://a:b@exemple.org/'), { code: 'EURL' });
  assert.equal(checkUrl('http://127.0.0.1/dav', { allowPrivate: true }).hostname, '127.0.0.1');
  const r = parseMultistatus('<a:multistatus xmlns:a="DAV:"><a:response><a:href>/x/a%26b.pdf</a:href><a:propstat><a:prop><a:getcontentlength>5</a:getcontentlength></a:prop><a:status>HTTP/1.1 200 OK</a:status></a:propstat></a:response></a:multistatus>');
  assert.deepEqual([r[0].href, r[0].size, r[0].dir], ['/x/a%26b.pdf', 5, false]);
});

test('WebDAV : relier, parcourir, importer, enregistrer, déplacer, copier, supprimer', async () => {
  const { dav, s, admin, close } = await setup();
  try {
    assert.equal((await admin.post('/api/storages', { kind: 'webdav', url: `${dav.base}/dav/`, user: 'alice', password: 'faux' })).status, 424, 'mot de passe faux');
    const c = await admin.post('/api/storages', { kind: 'webdav', name: 'NAS', url: `${dav.base}/dav/`, user: 'alice', password: 'secret' });
    assert.equal(c.status, 201, JSON.stringify(c.data));
    const root = c.data.rootId;
    assert.equal(s.db.prepare('SELECT secret FROM storages').get().secret.startsWith('v1:'), true, 'mot de passe scellé');
    const list = await admin.get('/api/storages');
    assert.equal(list.data.storages.length, 1);
    assert.equal(JSON.stringify(list.data).includes('"secret"'), false, 'mot de passe jamais renvoyé');

    const up = await admin.upload('doc.pdf', PDF('un'), root);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.equal(dav.items.get('doc.pdf').data.toString(), '%PDF-1.7 un');
    assert.equal((await admin.upload('faux.pdf', Buffer.from('pas un pdf'), root)).status, 415, 'signature contrôlée');
    const fs1 = await admin.get(`/api/fs?folder=${root}`);
    assert.deepEqual(fs1.data.files.map((f) => f.name), ['doc.pdf']);
    assert.equal(fs1.data.path[0].name, 'NAS');
    const file = fs1.data.files[0];
    assert.equal((await admin.get(`/api/files/${file.id}/content`)).buf.toString(), '%PDF-1.7 un');
    assert.equal((await admin.get(`/api/files/${file.id}`)).data.storage.name, 'NAS');

    // Enregistrer : refus si le fichier a changé sur le stockage depuis la version connue.
    const stale = await admin.req('PUT', `/api/files/${file.id}/content`, { body: PDF('deux'), headers: { 'x-base-version': 'ancienne' } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.conflict, true);
    const saved = await admin.req('PUT', `/api/files/${file.id}/content`, { body: PDF('deux'), headers: { 'x-base-version': file.versionId } });
    assert.equal(saved.status, 200);
    assert.equal(dav.items.get('doc.pdf').data.toString(), '%PDF-1.7 deux');

    const dir = await admin.post('/api/folders', { parentId: root, name: 'Projets' });
    assert.equal(dir.status, 201);
    assert.equal((await admin.post('/api/folders', { parentId: root, name: 'Projets' })).status, 409);
    const moved = await admin.patch(`/api/files/${file.id}`, { folderId: dir.data.id });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    assert.ok(dav.items.has('Projets/doc.pdf'));
    const renamed = await admin.patch(`/api/files/${moved.data.id}`, { name: 'rapport été.pdf' });
    assert.equal(renamed.status, 200);
    assert.ok(dav.items.has('Projets/rapport été.pdf'));
    assert.equal((await admin.patch(`/api/folders/${dir.data.id}`, { parentId: dir.data.id })).status, 400, 'dossier dans lui-même');
    assert.equal((await admin.patch(`/api/files/${renamed.data.id}`, { folderId: null })).status, 400, 'pas de déplacement entre emplacements');

    // Copie vers Mes fichiers, puis retour (nom déjà pris → « (2) »).
    const toMine = await admin.post(`/api/files/${renamed.data.id}/copy`, { folderId: null });
    assert.equal(toMine.status, 201, JSON.stringify(toMine.data));
    assert.equal(toMine.data.external, undefined);
    assert.equal((await admin.get(`/api/files/${toMine.data.id}/content`)).buf.toString(), '%PDF-1.7 deux');
    const back = await admin.post(`/api/files/${toMine.data.id}/copy`, { folderId: dir.data.id });
    assert.equal(back.status, 201);
    assert.equal(back.data.name, 'rapport été (2).pdf');

    assert.equal((await admin.del(`/api/files/${back.data.id}`)).status, 204);
    assert.equal(dav.items.has('Projets/rapport été (2).pdf'), false);
    assert.equal((await admin.del(`/api/folders/${dir.data.id}`)).status, 204);
    assert.equal(dav.items.has('Projets/rapport été.pdf'), false, 'dossier supprimé avec son contenu');
    assert.equal((await admin.get(`/api/fs?folder=x~inconnu00~`)).status, 404);
    const test1 = await admin.post(`/api/storages/${c.data.id}/test`);
    assert.deepEqual(test1.data.quota, { used: 100, total: 1000 });
    assert.equal((await admin.del(`/api/storages/${c.data.id}`)).status, 204);
    assert.equal((await admin.get(`/api/fs?folder=${root}`)).status, 404);
  } finally { close(); }
});

test('comptes : adresses privées refusées, partage par un administrateur (lecture seule ou écriture), désactivation', async () => {
  const { dav, s, admin, close } = await setup();
  try {
    const bob = await addUser(s, admin);
    const priv = await bob.post('/api/storages', { kind: 'webdav', url: `${dav.base}/dav/`, user: 'alice', password: 'secret' });
    assert.equal(priv.status, 400);
    assert.match(priv.data.error, /réseau privé/);
    const st = (await admin.post('/api/storages', { kind: 'webdav', name: 'Équipe', url: `${dav.base}/dav/`, user: 'alice', password: 'secret' })).data;
    assert.equal((await bob.get(`/api/fs?folder=${st.rootId}`)).status, 404, 'non partagé : invisible');
    assert.equal((await bob.patch(`/api/storages/${st.id}`, { shared: true })).status, 404, 'pas le sien');
    assert.equal((await admin.patch(`/api/storages/${st.id}`, { shared: true })).status, 200);
    const seen = (await bob.get('/api/storages')).data.storages;
    assert.deepEqual(seen.map((x) => [x.name, x.mine, x.readOnly, x.detail]), [['Équipe', false, true, '']]);
    assert.equal((await bob.get(`/api/fs?folder=${st.rootId}`)).status, 200);
    assert.equal((await bob.upload('b.pdf', PDF(), st.rootId)).status, 403, 'lecture seule');
    assert.equal((await bob.del(`/api/storages/${st.id}`)).status, 404);
    await admin.patch(`/api/storages/${st.id}`, { sharedWrite: true });
    assert.equal((await bob.upload('b.pdf', PDF(), st.rootId)).status, 201);
    // Le réglage storage_private_hosts ouvre les adresses privées aux comptes ; storage_user_enabled coupe les stockages personnels.
    await admin.patch('/api/admin/settings', { storage_private_hosts: true });
    const mine = await bob.post('/api/storages', { kind: 'webdav', url: `${dav.base}/dav/`, user: 'alice', password: 'secret' });
    assert.equal(mine.status, 201);
    await admin.patch('/api/admin/settings', { storage_user_enabled: false });
    assert.equal((await bob.post('/api/storages', { kind: 'webdav', url: `${dav.base}/dav/` })).status, 403);
    assert.equal((await bob.get(`/api/fs?folder=${mine.data.rootId}`)).status, 404, 'stockage personnel coupé');
    assert.equal((await bob.get(`/api/fs?folder=${st.rootId}`)).status, 200, 'stockage partagé toujours là');
    const all = (await admin.get('/api/admin/storages')).data;
    assert.equal(all.storages.length, 2);
    assert.equal((await bob.get('/api/admin/storages')).status, 404);
  } finally { close(); }
});

test('Nextcloud : connexion par le navigateur (Login Flow v2), identifiant du compte relevé', async () => {
  const { dav, s, admin, close } = await setup();
  try {
    const start = await admin.post('/api/storages/nextcloud/login', { server: `${dav.base}/index.php/login` });
    assert.equal(start.status, 200, JSON.stringify(start.data));
    assert.match(start.data.loginUrl, /\/login\/v2\/flow\/abc$/);
    assert.deepEqual((await admin.post('/api/storages/nextcloud/poll', { id: start.data.id })).data, { pending: true });
    const done = await admin.post('/api/storages/nextcloud/poll', { id: start.data.id, name: 'Mon Nextcloud' });
    assert.equal(done.status, 201, JSON.stringify(done.data));
    assert.equal(done.data.kind, 'nextcloud');
    const cfg = JSON.parse(s.db.prepare('SELECT config FROM storages').get().config);
    assert.equal(cfg.url, `${dav.base}/remote.php/dav/files/alice/`);
    assert.equal((await admin.upload('n.pdf', PDF(), done.data.rootId)).status, 201);
    assert.ok(dav.items.has('n.pdf'));
    assert.equal((await admin.post('/api/storages/nextcloud/poll', { id: start.data.id })).status, 410, 'usage unique');
  } finally { close(); }
});

test('répertoire du serveur : seulement EXTERNAL_DIRS, seulement l\'administrateur', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'crafty-ext-'));
  writeFileSync(join(dir, 'a.pdf'), PDF('local'));
  writeFileSync(join(dir, '.cache'), 'caché');
  const { s, admin, close } = await setup({ externalDirs: dir });
  try {
    assert.equal((await admin.post('/api/storages', { kind: 'local', root: tmpdir() })).status, 400);
    const st = await admin.post('/api/storages', { kind: 'local', root: dir, name: 'Partage' });
    assert.equal(st.status, 201, JSON.stringify(st.data));
    const l = await admin.get(`/api/fs?folder=${st.data.rootId}`);
    assert.deepEqual(l.data.files.map((f) => f.name), ['a.pdf']);
    assert.equal(l.data.storage.hidden, 1);
    assert.equal((await admin.upload('b.pdf', PDF('b'), st.data.rootId)).status, 201);
    assert.equal(readFileSync(join(dir, 'b.pdf'), 'utf8'), '%PDF-1.7 b');
    const evil = `x~${st.data.id}~${Buffer.from('../x').toString('base64url')}`;
    assert.equal((await admin.get(`/api/files/${evil}/content`)).status, 404, 'remontée refusée');
    await admin.del(`/api/files/${l.data.files[0].id}`);
    assert.equal(existsSync(join(dir, 'a.pdf')), false);
    const bob = await addUser(s, admin);
    assert.equal((await bob.post('/api/storages', { kind: 'local', root: dir })).status, 404);
  } finally { close(); rmSync(dir, { recursive: true, force: true }); }
});

// Faux Google (OAuth + API Drive v3) : assez pour le connecteur (src/storage-gdrive.js).
function fakeGoogle() {
  const files = new Map([['ROOTID', { id: 'ROOTID', name: 'Mon Drive', mimeType: 'application/vnd.google-apps.folder', parents: [] }]]);
  const tokens = new Set(), sessions = new Map();
  const st = { disabled: false, seq: 0, files, lastToken: null };
  const meta = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: !!f.trashed, version: String(f.version || 1),
    modifiedTime: new Date(1797000000000 + (f.version || 1) * 1000).toISOString(), ...(f.data ? { size: String(f.data.length), md5Checksum: `md5-${f.version || 1}` } : {}) });
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), url = new URL(req.url, 'http://x'), base = `http://${req.headers.host}`;
    const send = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body.toString()); st.lastToken = Object.fromEntries(p);
      if (p.get('client_id') !== 'cid.apps.googleusercontent.com' || p.get('client_secret') !== 'cs') return send(401, { error: 'invalid_client' });
      if (p.get('grant_type') === 'authorization_code' && p.get('code') === 'bon-code' && p.get('code_verifier')) { const at = `at${++st.seq}`; tokens.add(at); return send(200, { access_token: at, refresh_token: 'rt1', expires_in: 3600 }); }
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') === 'rt1') { const at = `at${++st.seq}`; tokens.add(at); return send(200, { access_token: at, expires_in: 3600 }); }
      return send(400, { error: 'invalid_grant' });
    }
    if (url.pathname.startsWith('/session/')) { // envoi « resumable » : les octets
      const s = sessions.get(url.pathname.slice(9)); sessions.delete(url.pathname.slice(9));
      if (!s) return send(404, {});
      const f = s.id ? files.get(s.id) : { id: `F${++st.seq}`, ...s.meta, parents: s.meta.parents.map((p) => (p === 'root' ? 'ROOTID' : p)), mimeType: 'application/pdf', version: 0 };
      f.data = body; f.version = (f.version || 0) + 1; files.set(f.id, f);
      return send(200, meta(f));
    }
    if (!tokens.has(String(req.headers.authorization).replace('Bearer ', ''))) return send(401, { error: { code: 401 } });
    if (st.disabled) return send(403, { error: { code: 403, message: 'Google Drive API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }], details: [{ reason: 'SERVICE_DISABLED' }] } });
    const json = () => JSON.parse(body.toString() || '{}');
    const m = /^\/(upload\/)?drive\/v3\/(about|files)(?:\/([\w-]+))?$/.exec(url.pathname);
    if (!m) return send(404, {});
    const [, upload, what, rawId] = m, id = rawId === 'root' ? 'ROOTID' : rawId;
    if (what === 'about') return send(200, { user: { emailAddress: 'drive@example.org' }, storageQuota: { usage: '10', limit: '100' } });
    if (upload) { const k = `s${++st.seq}`; sessions.set(k, id ? { id } : { meta: json() }); return send(200, undefined, { Location: `${base}/session/${k}` }); }
    if (!id && req.method === 'GET') {
      const q = url.searchParams.get('q'), parent = /'([\w-]+)' in parents/.exec(q)[1], name = /name = '((?:\\.|[^'])*)'/.exec(q)?.[1]?.replace(/\\(.)/g, '$1');
      const pid = parent === 'root' ? 'ROOTID' : parent;
      return send(200, { files: [...files.values()].filter((f) => f.parents.includes(pid) && !f.trashed && (name == null || f.name === name)).map(meta) });
    }
    if (!id && req.method === 'POST') { const b = json(), f = { id: `D${++st.seq}`, name: b.name, mimeType: b.mimeType, parents: b.parents.map((p) => (p === 'root' ? 'ROOTID' : p)) }; files.set(f.id, f); return send(200, meta(f)); }
    const f = files.get(id);
    if (!f) return send(404, { error: { code: 404 } });
    if (req.method === 'GET') { if (url.searchParams.get('alt') === 'media') { res.writeHead(200, { 'Content-Length': f.data.length }); return res.end(f.data); } return send(200, meta(f)); }
    if (req.method === 'PATCH') {
      const b = json();
      if (b.name) f.name = b.name;
      if (b.trashed) f.trashed = true;
      if (url.searchParams.get('addParents')) f.parents = [url.searchParams.get('addParents')];
      f.version = (f.version || 1) + 1;
      return send(200, meta(f));
    }
    send(405, {});
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => { const base = `http://127.0.0.1:${srv.address().port}`;
    r({ st, base, ep: { auth: `${base}/auth`, token: `${base}/token`, api: `${base}/drive/v3`, upload: `${base}/upload/drive/v3` }, close: () => srv.close() }); }));
}

test('Google Drive : connexion OAuth (PKCE), parcourir, importer, enregistrer, déplacer, supprimer ; API non activée signalée', async () => {
  const g = await fakeGoogle();
  const { s, admin, close } = await setup({ google: g.ep });
  try {
    assert.equal((await admin.post('/api/storages/google/start', {})).status, 400, 'client OAuth pas encore réglé');
    assert.equal((await admin.req('PUT', '/api/admin/storages/google', { json: { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'cs' } })).status, 200);
    const start = await admin.post('/api/storages/google/start', { name: 'Drive' });
    const u = new URL(start.data.url);
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(u.searchParams.get('access_type'), 'offline');
    assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive');
    assert.match(u.searchParams.get('redirect_uri'), /\/api\/storages\/google\/callback$/);
    const bad = await admin.get(`/api/storages/google/callback?state=autre&code=bon-code`);
    assert.equal(bad.headers.get('location'), '/?storage=state');
    const back = await admin.get(`/api/storages/google/callback?state=${u.searchParams.get('state')}&code=bon-code`);
    assert.equal(back.headers.get('location'), '/?storage=connected');
    assert.equal(g.st.lastToken.redirect_uri, u.searchParams.get('redirect_uri'));
    const replay = await admin.get(`/api/storages/google/callback?state=${u.searchParams.get('state')}&code=bon-code`);
    assert.equal(replay.headers.get('location'), '/?storage=state', 'state à usage unique');
    const st = (await admin.get('/api/storages')).data.storages[0];
    assert.deepEqual([st.kind, st.name, st.detail], ['gdrive', 'Drive', 'drive@example.org']);

    // Contenu existant : un PDF et un document Google (pas d'octets : masqué).
    g.st.files.set('P1', { id: 'P1', name: 'a.pdf', mimeType: 'application/pdf', parents: ['ROOTID'], data: PDF('drive'), version: 1 });
    g.st.files.set('G1', { id: 'G1', name: 'Notes', mimeType: 'application/vnd.google-apps.document', parents: ['ROOTID'] });
    const l = await admin.get(`/api/fs?folder=${st.rootId}`);
    assert.equal(l.status, 200, JSON.stringify(l.data));
    assert.deepEqual(l.data.files.map((f) => f.name), ['a.pdf']);
    assert.equal(l.data.storage.hidden, 1);
    const a = l.data.files[0];
    assert.equal(a.folderId, st.rootId, 'parent = racine du stockage');
    assert.equal((await admin.get(`/api/files/${a.id}/content`)).buf.toString(), '%PDF-1.7 drive');
    const saved = await admin.req('PUT', `/api/files/${a.id}/content`, { body: PDF('v2'), headers: { 'x-base-version': a.versionId } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.equal(g.st.files.get('P1').data.toString(), '%PDF-1.7 v2');
    assert.equal((await admin.req('PUT', `/api/files/${a.id}/content`, { body: PDF('v3'), headers: { 'x-base-version': a.versionId } })).status, 409, 'version périmée');

    const up = await admin.upload('b.pdf', PDF('b'), st.rootId);
    assert.equal(up.status, 201, JSON.stringify(up.data));
    assert.equal((await admin.upload('b.pdf', PDF('b2'), st.rootId)).data.name, 'b (2).pdf');
    const dir = await admin.post('/api/folders', { parentId: st.rootId, name: 'Projets' });
    assert.equal(dir.status, 201, JSON.stringify(dir.data));
    const moved = await admin.patch(`/api/files/${up.data.id}`, { folderId: dir.data.id });
    assert.equal(moved.status, 200, JSON.stringify(moved.data));
    const inDir = await admin.get(`/api/fs?folder=${dir.data.id}`);
    assert.deepEqual(inDir.data.files.map((f) => f.name), ['b.pdf']);
    assert.deepEqual(inDir.data.path.map((p) => p.name), ['Drive', 'Projets']);
    assert.equal((await admin.del(`/api/files/${up.data.id}`)).status, 204);
    assert.equal([...g.st.files.values()].find((f) => f.name === 'b.pdf').trashed, true, 'corbeille de Drive');
    assert.deepEqual((await admin.post(`/api/storages/${st.id}/test`)).data.quota, { used: 10, total: 100 });

    // API Drive non activée dans le projet Google Cloud : message clair, statut 424 (jamais 502, masqué par Cloudflare).
    g.st.disabled = true;
    const off = await admin.get(`/api/fs?folder=${st.rootId}`);
    assert.equal(off.status, 424);
    assert.match(off.data.error, /API Google Drive n'est pas activée/);
    assert.match(off.data.detail, /^EDISABLED: Drive 403 accessNotConfigured/);
    const offEn = await admin.get(`/api/fs?folder=${st.rootId}`, { headers: { 'accept-language': 'en-US' } });
    assert.match(offEn.data.error, /Google Drive API is not enabled/);
  } finally { close(); g.close(); }
});
