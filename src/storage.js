// Stockages externes (décision du 12/12/2026) : un compte relie des espaces de fichiers hors de Crafty (Nextcloud, WebDAV,
// Google Drive ; pour l'administrateur, un répertoire du serveur). Chacun apparaît comme un emplacement de plus à côté de
// « Mes fichiers » : parcourir, ouvrir dans une application, enregistrer, importer, renommer, déplacer, supprimer.
// - Le navigateur ne parle qu'à Crafty : le serveur relaie (identifiants scellés par CRAFTY_SECRET, jamais renvoyés).
// - Un élément externe porte un identifiant « x~<stockage>~<jeton> » ; les routes de fichiers habituelles (/api/fs,
//   /api/files/…, /api/folders/…) le reconnaissent ici, avant src/files.js, et rendent les mêmes formes de réponse.
// - Pas de versions, de corbeille, de miniatures, de favoris ni de liens de partage sur un stockage externe (le stockage
//   a les siens) ; pas de quota Crafty ; taille maximale et contrôle de signature comme pour « Mes fichiers ».
// - Accès : le propriétaire ; pour le stockage d'un administrateur marqué « partagé », tous les comptes (lecture seule, ou
//   écriture si shared_write). Sinon 404, comme un fichier d'autrui. Les requêtes partent avec les droits du propriétaire.
// - Adresses privées (src/net.js) : permises pour le stockage d'un administrateur, ou si storage_private_hosts.
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, unlink } from 'node:fs/promises';
import { delimiter, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { makeSealer } from './secrets.js';
import { request as netRequest, checkUrl } from './net.js';
import { webdavConnector } from './storage-webdav.js';
import { localConnector } from './storage-local.js';
import { gdriveConnector, googleToken, GOOGLE, GOOGLE_SCOPE } from './storage-gdrive.js';
import { cleanName } from './files.js';
import { rateLimiter } from './auth.js';

export const STORAGE_KINDS = ['nextcloud', 'webdav', 'gdrive', 'local'];
export const isExternalId = (id) => typeof id === 'string' && id.startsWith('x~');
const xid = (sid, tok) => `x~${sid}~${tok ?? ''}`;
const parseId = (id) => { const m = /^x~([A-Za-z0-9_-]{6,24})~([A-Za-z0-9_-]{0,4096})$/.exec(String(id)); return m ? { sid: m[1], tok: m[2] } : null; };
const err = (status, error, extra) => Object.assign(new Error(error), { status, expose: true, extra });
const GOOGLE_CALLBACK = '/api/storages/google/callback';
const MAX_PER_USER = 20;

// Erreur d'un connecteur ou du réseau → refus lisible (traduit à la sortie par src/i18n.js). Statut 424 (dépendance en
// échec) pour une faute du stockage, jamais 502 ni 504 : derrière Cloudflare, une réponse 502 ou 504 de l'origine est
// remplacée par sa propre page, et le message de Crafty n'arrivait plus au navigateur (« Erreur 502 », vu le 12/12/2026).
// detail : réponse du stockage (code et message, sans secret), pour comprendre un refus ; aussi écrite dans le journal du serveur.
const detail = (e) => ({ detail: `${e.code}: ${String(e.message || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 300)}` });
const UNREACHABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_SSL_WRONG_VERSION_NUMBER']);
export function storageError(e) {
  if (e?.expose) return e;
  switch (e?.code) {
    case 'ENOENT': case 'ENOTDIR': return err(404, 'Introuvable sur le stockage externe.');
    case 'EEXIST': return err(409, 'Un élément porte déjà ce nom ici.');
    case 'EAUTH': case 'EACCES': case 'EPERM': return err(424, 'Le stockage externe a refusé l\'accès (identifiants ou droits).', detail(e));
    case 'EDISABLED': return err(424, 'L\'API Google Drive n\'est pas activée dans le projet Google Cloud : APIs & Services › Library › Google Drive API › Enable.', detail(e));
    case 'EREAUTH': return err(424, 'L\'accès à Google Drive a expiré ou a été retiré : reconnectez ce stockage.');
    case 'EFULL': case 'ENOSPC': return err(507, 'Le stockage externe est plein ou refuse ce fichier.');
    case 'EPRIVATE': return err(400, 'Adresse refusée : elle désigne un réseau privé ou local.');
    case 'EURL': return err(400, 'Adresse du stockage invalide.');
    case 'EREDIRECT': return err(424, 'Le stockage externe redirige vers une autre adresse : donnez son adresse exacte.');
    case 'ETIMEDOUT': return err(424, 'Le stockage externe ne répond pas.');
    case 'EBUSY': return err(429, 'Le stockage externe limite les requêtes : réessayez dans un instant.');
    case 'ETOOBIG': case 'EPROTO': return err(424, 'Réponse inattendue du stockage externe.', detail(e));
    default: return UNREACHABLE.has(e?.code) ? err(424, 'Stockage externe injoignable.', detail(e)) : null;
  }
}

export function createStorage({ db, log, files, settings, secret = process.env.CRAFTY_SECRET || '', origin = process.env.PUBLIC_ORIGIN || '',
  externalDirs = process.env.EXTERNAL_DIRS || '', google = GOOGLE, request = netRequest }) {
  origin = String(origin).replace(/\/+$/, '');
  const sealer = makeSealer(secret, 'crafty-storages');
  const dirs = String(externalDirs).split(delimiter).map((s) => s.trim()).filter(Boolean).map((d) => resolve(d));
  const SELECT = `SELECT s.*, u.username owner, u.role owner_role, u.disabled owner_disabled FROM storages s JOIN users u ON u.id = s.user_id`;
  const q = {
    byId: db.prepare(`${SELECT} WHERE s.id = ?`),
    visible: db.prepare(`${SELECT} WHERE s.user_id = @id OR (s.shared = 1 AND u.role = 'admin' AND u.disabled = 0)
      ORDER BY (s.user_id = @id) DESC, s.name COLLATE NOCASE`),
    all: db.prepare(`${SELECT} ORDER BY u.username COLLATE NOCASE, s.name COLLATE NOCASE`),
    count: db.prepare('SELECT COUNT(*) n FROM storages WHERE user_id = ?'),
    insert: db.prepare(`INSERT INTO storages (id, user_id, kind, name, config, secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    del: db.prepare('DELETE FROM storages WHERE id = ?'),
    setError: db.prepare('UPDATE storages SET last_error = ? WHERE id = ?'),
    getGoogle: db.prepare("SELECT value FROM settings WHERE key = 'storage_google'"),
    setGoogle: db.prepare("INSERT INTO settings (key, value) VALUES ('storage_google', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  };
  const outLimit = rateLimiter(30, 60_000); // créations, essais, connexions : requêtes sortantes déclenchées à la demande

  // ---------- Droits ----------
  const privateFor = (role) => role === 'admin' || !!settings().storage_private_hosts;
  const canAdd = (user) => user.role === 'admin' || !!settings().storage_user_enabled;
  // Utilisable par ce compte : le sien (si les stockages personnels sont permis), ou celui d'un administrateur actif, partagé.
  const usable = (row, user) => !!row && (row.user_id === user.id ? canAdd(user) : !!row.shared && row.owner_role === 'admin' && !row.owner_disabled);

  // ---------- Google : identifiants de l'application OAuth (réglés par l'administrateur) ----------
  const googleConfig = () => { let c = {}; try { c = JSON.parse(q.getGoogle.get()?.value || '{}'); } catch {} return { clientId: c.clientId || '', secret: c.secret || '' }; };
  const googleClient = () => { const c = googleConfig(); return { clientId: c.clientId, clientSecret: sealer.open(c.secret) }; };
  const googleReady = () => { const c = googleClient(); return !!(c.clientId && c.clientSecret); };
  const baseOf = (req) => origin || `${req.protocol}://${req.get('host')}`;
  const googleRequest = (url, o = {}) => request(url, { ...o, allowPrivate: true }); // adresses fixes de Google, pas d'un utilisateur

  // ---------- Connecteurs (un par stockage, refait quand sa ligne change) ----------
  const conns = new Map();
  function connector(row) {
    const priv = privateFor(row.owner_role), hit = conns.get(row.id);
    if (hit && hit.stamp === row.updated_at && hit.priv === priv) return hit.conn;
    let cfg = {}, sec = {};
    try { cfg = JSON.parse(row.config); sec = JSON.parse(sealer.open(row.secret) || '{}'); } catch {}
    let conn;
    if (row.kind === 'local') {
      if (!dirs.includes(resolve(String(cfg.root || '')))) throw err(424, 'Ce répertoire du serveur n\'est plus autorisé (EXTERNAL_DIRS).');
      conn = localConnector(cfg);
    } else if (row.kind === 'gdrive') conn = gdriveConnector(cfg, sec, { request: googleRequest, ep: google, client: googleClient, cache: {} });
    else conn = webdavConnector(cfg, sec, { request: (url, o = {}) => request(url, { ...o, allowPrivate: priv }) });
    conns.set(row.id, { stamp: row.updated_at, priv, conn });
    return conn;
  }
  // Ouvre l'élément désigné par un identifiant externe pour ce compte (404 s'il n'y a pas droit).
  function open(user, id, { write = false } = {}) {
    const p = parseId(id);
    const row = p && q.byId.get(p.sid);
    if (!usable(row, user)) throw err(404, 'Stockage introuvable.');
    const mine = row.user_id === user.id, readOnly = !mine && !row.shared_write;
    if (write && readOnly) throw err(403, 'Ce stockage est en lecture seule.');
    return { row, sid: row.id, tok: p.tok, mine, readOnly, conn: connector(row) };
  }
  // Appel d'un connecteur : erreur traduite ; un refus d'accès est noté sur le stockage (affiché dans la liste).
  async function run(row, fn) {
    try {
      const r = await fn();
      if (row.last_error) { q.setError.run(null, row.id); row.last_error = null; }
      return r;
    } catch (e) {
      if (!e?.expose && e?.code !== 'ENOENT') console.warn(`stockage ${row.kind} ${row.id} : ${e?.code} ${String(e?.message).slice(0, 300)}`);
      if (e?.code === 'EAUTH' || e?.code === 'EREAUTH') q.setError.run(e.code === 'EREAUTH' ? 'reauth' : 'auth', row.id);
      throw storageError(e) || e;
    }
  }

  // ---------- Formes de réponse (les mêmes que src/files.js) ----------
  const fileJson = (sid, e) => ({ id: xid(sid, e.tok), name: e.name, folderId: xid(sid, e.parent ?? ''), size: e.size, lastApp: null, versions: 1,
    createdAt: e.mtime, updatedAt: e.mtime, versionId: e.etag || String(e.mtime || ''), thumb: null, external: true });
  const folderJson = (sid, e) => ({ id: xid(sid, e.tok), name: e.name, parentId: xid(sid, e.parent ?? ''), createdAt: e.mtime, updatedAt: e.mtime, external: true });
  const brief = (o) => ({ id: o.sid, rootId: xid(o.sid, ''), name: o.row.name, kind: o.row.kind, readOnly: o.readOnly });
  const pathJson = (o, trail) => [{ id: xid(o.sid, ''), name: o.row.name }, ...trail.map((n) => ({ id: xid(o.sid, n.tok), name: n.name }))];
  function detailOf(row) {
    let c = {};
    try { c = JSON.parse(row.config); } catch {}
    if (row.kind === 'gdrive') return c.email || '';
    if (row.kind === 'local') return c.root || '';
    try { const u = new URL(c.server || c.url); return `${c.user ? `${c.user} · ` : ''}${u.host}${row.kind === 'webdav' ? u.pathname.replace(/\/$/, '') : ''}`; } catch { return ''; }
  }
  const storageJson = (row, user) => {
    const mine = row.user_id === user.id;
    return { id: row.id, rootId: xid(row.id, ''), kind: row.kind, name: row.name, mine, owner: mine ? null : row.owner, shared: !!row.shared,
      sharedWrite: !!row.shared_write, readOnly: !mine && !row.shared_write, usable: usable(row, user), error: row.last_error || null,
      detail: mine || user.role === 'admin' ? detailOf(row) : '', secretUnreadable: mine && !!row.secret && !sealer.open(row.secret), createdAt: row.created_at };
  };
  const newId = () => randomBytes(9).toString('base64url');
  const nameOf = (v, fallback) => { const n = cleanName(typeof v === 'string' ? v : '') || fallback; if (!n || n.length > 60) throw err(400, 'Nom du stockage invalide (60 caractères au plus).'); return n; };
  function insert(user, kind, name, cfg, sec) {
    if (q.count.get(user.id).n >= MAX_PER_USER) throw err(400, 'Trop de stockages externes pour ce compte.');
    const id = newId(), now = Date.now();
    q.insert.run(id, user.id, kind, name, JSON.stringify(cfg), sealer.seal(JSON.stringify(sec)), now, now);
    return q.byId.get(id);
  }

  // ---------- Création : WebDAV, Nextcloud, répertoire du serveur ----------
  const text = (v, max) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length > max) throw err(400, 'Valeur trop longue.'); return s; };
  function checkedUrl(raw, user) {
    try { const u = checkUrl(raw, { allowPrivate: privateFor(user.role) }); u.hash = ''; u.search = ''; return u; }
    catch (e) { throw storageError(e) || e; }
  }
  // Adresse d'un Nextcloud telle que les gens la collent (page de connexion, tableau de bord…) → sa racine.
  function nextcloudBase(raw, user) {
    let s = text(raw, 500);
    if (s && !/^https?:\/\//i.test(s)) s = `https://${s}`;
    const u = checkedUrl(s, user);
    u.pathname = u.pathname.replace(/\/(index\.php|remote\.php|login|apps|ocs|settings)(\/.*)?$/i, '').replace(/\/+$/, '');
    return u.href.replace(/\/+$/, '');
  }
  const basic = (user, password) => ({ Authorization: `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}` });
  // Identifiant du compte Nextcloud (le chemin WebDAV le demande ; il peut différer du nom saisi : adresse e-mail…).
  async function nextcloudUserId(server, login, password, priv) {
    const r = await request(`${server}/ocs/v2.php/cloud/user?format=json`, { headers: { 'OCS-APIRequest': 'true', Accept: 'application/json', ...basic(login, password) }, allowPrivate: priv });
    if (r.status === 401) { r.drain(); throw Object.assign(new Error('refus 401'), { code: 'EAUTH' }); }
    const d = r.status === 200 ? await r.json() : (r.drain(), null);
    const id = d?.ocs?.data?.id;
    return typeof id === 'string' && id ? id : login;
  }
  async function nextcloudStorage(user, { server, login, password, name }) {
    const priv = privateFor(user.role);
    let uid;
    try { uid = await nextcloudUserId(server, login, password, priv); } catch (e) { throw storageError(e) || e; }
    const cfg = { url: `${server}/remote.php/dav/files/${encodeURIComponent(uid)}/`, user: login, server };
    try { await webdavConnector(cfg, { password }, { request: (url, o = {}) => request(url, { ...o, allowPrivate: priv }) }).check(); }
    catch (e) { throw storageError(e) || e; }
    return insert(user, 'nextcloud', nameOf(name, 'Nextcloud'), cfg, { password });
  }
  async function create(user, b = {}) {
    if (!canAdd(user)) throw err(403, 'L\'administrateur n\'autorise pas les stockages externes personnels.');
    const kind = b.kind;
    if (kind === 'webdav') {
      const u = checkedUrl(text(b.url, 1000), user);
      const cfg = { url: u.href.endsWith('/') ? u.href : `${u.href}/`, user: text(b.user, 200) }, sec = { password: typeof b.password === 'string' ? b.password.slice(0, 500) : '' };
      try { await webdavConnector(cfg, sec, { request: (url, o = {}) => request(url, { ...o, allowPrivate: privateFor(user.role) }) }).check(); }
      catch (e) { throw storageError(e) || e; }
      return insert(user, 'webdav', nameOf(b.name, u.hostname), cfg, sec);
    }
    if (kind === 'nextcloud') {
      const login = text(b.user, 200), password = typeof b.password === 'string' ? b.password.slice(0, 500) : '';
      if (!login || !password) throw err(400, 'Identifiant et mot de passe d\'application requis.');
      return nextcloudStorage(user, { server: nextcloudBase(b.server, user), login, password, name: b.name });
    }
    if (kind === 'local') {
      if (user.role !== 'admin') throw err(404, 'Introuvable.');
      const root = resolve(text(b.root, 1000) || '.');
      if (!dirs.includes(root)) throw err(400, 'Répertoire non autorisé : il doit figurer dans EXTERNAL_DIRS.');
      try { await localConnector({ root }).check(); } catch (e) { throw storageError(e) || e; }
      return insert(user, 'local', nameOf(b.name, root.split(/[\\/]/).filter(Boolean).pop() || 'Serveur'), { root }, {});
    }
    throw err(400, 'Type de stockage inconnu.');
  }

  // ---------- Nextcloud : connexion sans saisir de mot de passe (Login Flow v2) ----------
  // Crafty demande une session de connexion au Nextcloud ; l'utilisateur l'approuve dans son navigateur ; Crafty reçoit un
  // mot de passe d'application en interrogeant l'adresse de suivi. Les adresses rendues doivent être sur le même hôte.
  const flows = new Map(); // id → { userId, server, pollUrl, token, exp }
  const sweep = (m) => { const now = Date.now(); for (const [k, v] of m) if (v.exp < now) m.delete(k); };
  async function nextcloudLogin(user, rawServer) {
    if (!canAdd(user)) throw err(403, 'L\'administrateur n\'autorise pas les stockages externes personnels.');
    const server = nextcloudBase(rawServer, user), host = new URL(server).hostname;
    let d;
    try {
      const r = await request(`${server}/index.php/login/v2`, { method: 'POST', headers: { Accept: 'application/json' }, allowPrivate: privateFor(user.role) });
      d = r.status === 200 ? await r.json() : (r.drain(), null);
    } catch (e) { throw storageError(e) || e; }
    let login, poll;
    try { login = new URL(d.login); poll = new URL(d.poll.endpoint); } catch { throw err(424, 'Cette adresse ne répond pas comme un Nextcloud.'); }
    if (typeof d.poll.token !== 'string' || login.hostname !== host || poll.hostname !== host || !/^https?:$/.test(login.protocol))
      throw err(424, 'Cette adresse ne répond pas comme un Nextcloud.');
    sweep(flows);
    const id = randomBytes(18).toString('base64url');
    flows.set(id, { userId: user.id, server, pollUrl: `${new URL(server).origin}${poll.pathname}`, token: d.poll.token, exp: Date.now() + 20 * 60_000 });
    return { id, loginUrl: login.href };
  }
  async function nextcloudPoll(user, id, name) {
    const f = flows.get(String(id));
    if (!f || f.userId !== user.id || f.exp < Date.now()) throw err(410, 'La connexion à Nextcloud a expiré : recommencez.');
    let d;
    try {
      const r = await request(f.pollUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ token: f.token }).toString(), allowPrivate: privateFor(user.role) });
      if (r.status === 404) { r.drain(); return null; } // pas encore approuvée
      d = r.status === 200 ? await r.json() : (r.drain(), null);
    } catch (e) { throw storageError(e) || e; }
    if (typeof d?.loginName !== 'string' || typeof d?.appPassword !== 'string') throw err(424, 'Cette adresse ne répond pas comme un Nextcloud.');
    flows.delete(String(id));
    return nextcloudStorage(user, { server: f.server, login: d.loginName, password: d.appPassword, name });
  }

  // ---------- Google Drive : OAuth 2.0 (code + PKCE), jeton de renouvellement scellé ----------
  const states = new Map(); // state → { userId, verifier, name, storageId, redirectUri, exp }
  function googleStart(req, b = {}) {
    if (!canAdd(req.user)) throw err(403, 'L\'administrateur n\'autorise pas les stockages externes personnels.');
    if (!googleReady()) throw err(400, 'Google Drive n\'est pas réglé : voir Administration → Stockages.');
    let storageId = null;
    if (b.storageId) { // reconnexion d'un stockage existant
      const row = q.byId.get(String(b.storageId));
      if (!row || row.user_id !== req.user.id || row.kind !== 'gdrive') throw err(404, 'Stockage introuvable.');
      storageId = row.id;
    }
    sweep(states);
    const state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url');
    const redirectUri = `${baseOf(req)}${GOOGLE_CALLBACK}`;
    states.set(state, { userId: req.user.id, verifier, name: storageId ? null : nameOf(b.name, 'Google Drive'), storageId, redirectUri, exp: Date.now() + 10 * 60_000 });
    const p = new URLSearchParams({ client_id: googleClient().clientId, redirect_uri: redirectUri, response_type: 'code', scope: GOOGLE_SCOPE, access_type: 'offline',
      prompt: 'consent', include_granted_scopes: 'false', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return { url: `${google.auth}?${p}` };
  }
  // Retour de Google (GET : exception assumée à « pas d'état modifié en GET », comme les autres retours de connexion).
  async function googleCallback(req) {
    const st = states.get(String(req.query.state || ''));
    states.delete(String(req.query.state || ''));
    if (!st || st.exp < Date.now() || !req.user || st.userId !== req.user.id) return 'state';
    if (req.query.error || typeof req.query.code !== 'string') return 'denied';
    const { clientId, clientSecret } = googleClient();
    let tok, about;
    try {
      tok = await googleToken(googleRequest, google, { grant_type: 'authorization_code', code: req.query.code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: st.redirectUri, code_verifier: st.verifier });
      if (!tok.refresh_token) return 'norefresh';
      const r = await googleRequest(`${google.api}/about?fields=${encodeURIComponent('user(emailAddress)')}`, { headers: { Authorization: `Bearer ${tok.access_token}` } });
      about = r.status === 200 ? await r.json() : (r.drain(), null);
    } catch { return 'error'; }
    const cfg = { email: String(about?.user?.emailAddress || '').slice(0, 200) }, sec = sealer.seal(JSON.stringify({ refresh: tok.refresh_token }));
    if (st.storageId) {
      const row = q.byId.get(st.storageId);
      if (!row || row.user_id !== req.user.id) return 'state';
      db.prepare('UPDATE storages SET config = ?, secret = ?, last_error = NULL, updated_at = ? WHERE id = ?').run(JSON.stringify(cfg), sec, Date.now(), row.id);
      log.audit(req, 'storage.update', row.id, { name: row.name, kind: 'gdrive', reconnect: true });
      return 'connected';
    }
    if (q.count.get(req.user.id).n >= MAX_PER_USER) return 'error';
    const id = newId(), now = Date.now();
    q.insert.run(id, req.user.id, 'gdrive', st.name, JSON.stringify(cfg), sec, now, now);
    log.audit(req, 'storage.create', id, { name: st.name, kind: 'gdrive' });
    return 'connected';
  }

  // ---------- Modification, suppression ----------
  const owned = (user, sid) => { const row = q.byId.get(String(sid)); if (!row || row.user_id !== user.id) throw err(404, 'Stockage introuvable.'); return row; };
  async function update(user, sid, b = {}) {
    const row = owned(user, sid), sets = {};
    if (b.name !== undefined) sets.name = nameOf(b.name, null);
    if (b.shared !== undefined || b.sharedWrite !== undefined) {
      if (user.role !== 'admin') throw err(403, 'Seul un administrateur peut partager un stockage.');
      if (b.shared !== undefined) sets.shared = b.shared ? 1 : 0;
      if (b.sharedWrite !== undefined) sets.shared_write = b.sharedWrite ? 1 : 0;
    }
    if (b.password !== undefined) { // nouveau mot de passe (WebDAV, Nextcloud) : essayé avant d'être gardé
      if (!['webdav', 'nextcloud'].includes(row.kind) || typeof b.password !== 'string' || b.password.length > 500) throw err(400, 'Mot de passe invalide.');
      const cfg = JSON.parse(row.config), sec = { password: b.password };
      try { await webdavConnector(cfg, sec, { request: (url, o = {}) => request(url, { ...o, allowPrivate: privateFor(row.owner_role) }) }).check(); }
      catch (e) { throw storageError(e) || e; }
      sets.secret = sealer.seal(JSON.stringify(sec));
      sets.last_error = null;
    }
    const keys = Object.keys(sets);
    if (keys.length) db.prepare(`UPDATE storages SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @now WHERE id = @id`).run({ ...sets, now: Date.now(), id: row.id });
    return q.byId.get(row.id);
  }
  function remove(row) {
    q.del.run(row.id);
    conns.delete(row.id);
  }

  // ---------- Copie d'un fichier entre deux emplacements (Mes fichiers ↔ stockage, ou d'un stockage à un autre) ----------
  async function download(stream, tmp, max) {
    const hash = createHash('sha256');
    let size = 0;
    try {
      await pipeline(stream, async function* limit(src) {
        for await (const c of src) { size += c.length; if (size > max) throw err(413, 'Fichier trop gros.'); hash.update(c); yield c; }
      }, createWriteStream(tmp, { flags: 'wx' }));
    } catch (e) { await unlink(tmp).catch(() => {}); throw storageError(e) || e; }
    return { tmp, size, sha256: hash.digest('hex') };
  }
  async function freeName(o, parentTok, name) {
    const dot = name.lastIndexOf('.'), base = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2; i < 50; i++) { const n = `${base} (${i})${ext}`; if (!(await o.conn.child(parentTok, n))) return n; }
    throw err(409, 'Trop de fichiers portant ce nom.');
  }
  async function copy(req, srcId, dstId) {
    const user = req.user, max = settings().max_file_size;
    let name, body, temp = null; // body : { tmp | file, size, sha256 }
    if (isExternalId(srcId)) {
      const o = open(user, srcId);
      const e = await run(o.row, () => o.conn.stat(o.tok));
      if (!e || e.dir) throw err(404, 'Fichier introuvable.');
      if (e.size > max) throw err(413, 'Fichier trop gros.');
      name = cleanName(e.name);
      if (!name) throw err(400, 'Nom de fichier invalide.');
      const { stream } = await run(o.row, () => o.conn.read(o.tok));
      body = await download(stream, files.tmpFile(), max);
      temp = body.tmp;
    } else {
      const f = files.fileOf(user, srcId), v = f.version_id && files.versionOf(f.version_id);
      if (!v) throw err(404, 'Contenu introuvable.');
      name = f.name;
      body = { file: files.blobPath(v.id), size: v.size, sha256: v.sha256 };
    }
    try {
      if (isExternalId(dstId)) {
        const d = open(user, dstId, { write: true });
        const e = await run(d.row, async () => {
          const n = (await d.conn.child(d.tok, name)) ? await freeName(d, d.tok, name) : name;
          return d.conn.create(d.tok, n, { file: body.tmp || body.file, size: body.size });
        });
        log.audit(req, 'file.copy', null, { name: e.name, size: body.size, to: d.row.name });
        return fileJson(d.sid, e);
      }
      const folder = files.folderOf(user, dstId);
      const { used, quota } = files.usage(user);
      if (used + body.size > quota) throw err(507, 'Espace de stockage plein.');
      if (!body.tmp) { body.tmp = files.tmpFile(); await copyFile(body.file, body.tmp); temp = body.tmp; }
      const r = await files.storeNew(user, folder, name, body, null);
      temp = null; // rangé (renommé) par storeNew
      log.audit(req, 'file.copy', r.file.id, { name: r.name, size: body.size });
      return files.fileJson(r.file);
    } finally { if (temp) await unlink(temp).catch(() => {}); }
  }

  // ---------- Routes ----------
  function routes(app, { requireUser, requireAdmin, json }) {
    const wrap = (fn) => async (req, res, next) => {
      try { await fn(req, res); } catch (e0) {
        const e = storageError(e0);
        if (res.headersSent) return res.destroy();
        if (e) return res.status(e.status).json({ error: e.message, ...(e.extra || {}) });
        if (e0?.code === 'SQLITE_CONSTRAINT_UNIQUE') return res.status(409).json({ error: 'Un élément porte déjà ce nom ici.' });
        next(e0);
      }
    };
    // Route de fichiers : traitée ici si l'identifiant est externe, sinon laissée à la route suivante (src/files.js), avant
    // même requireUser (pas de double décompte du débit).
    const ext = (pick, fn) => [(req, res, next) => (isExternalId(pick(req)) ? next() : next('route')), requireUser, wrap(fn)];
    const limited = (req) => { if (!outLimit(`st:${req.user.id}`)) throw err(429, 'Trop de requêtes.'); };
    const quotas = new Map(); // sid → { at, value }

    // --- Stockages du compte ---
    app.get('/api/storages', requireUser, (req, res) => {
      const u = req.user, admin = u.role === 'admin';
      res.set('Cache-Control', 'no-store').json({
        storages: q.visible.all({ id: u.id }).map((r) => storageJson(r, u)).filter((s) => s.mine || s.usable),
        canAdd: canAdd(u), privateHosts: privateFor(u.role), encrypted: sealer.encrypted,
        kinds: [{ id: 'nextcloud', available: true }, { id: 'gdrive', available: googleReady() }, { id: 'webdav', available: true },
          ...(admin ? [{ id: 'local', available: dirs.length > 0, dirs }] : [])],
      });
    });
    app.post('/api/storages/nextcloud/login', requireUser, json, wrap(async (req, res) => { limited(req); res.json(await nextcloudLogin(req.user, req.body?.server)); }));
    app.post('/api/storages/nextcloud/poll', requireUser, json, wrap(async (req, res) => {
      const row = await nextcloudPoll(req.user, req.body?.id, req.body?.name);
      if (!row) return res.json({ pending: true });
      log.audit(req, 'storage.create', row.id, { name: row.name, kind: row.kind });
      res.status(201).json(storageJson(row, req.user));
    }));
    app.post('/api/storages/google/start', requireUser, json, wrap((req, res) => { limited(req); res.json(googleStart(req, req.body || {})); }));
    app.get(GOOGLE_CALLBACK, async (req, res) => {
      if (!req.user) return res.redirect(302, '/login.html?next=%2F');
      let code = 'error';
      try { code = await googleCallback(req); } catch (e) { console.error(e); }
      res.redirect(302, `/?storage=${code}`);
    });
    app.post('/api/storages', requireUser, json, wrap(async (req, res) => {
      limited(req);
      const row = await create(req.user, req.body || {});
      log.audit(req, 'storage.create', row.id, { name: row.name, kind: row.kind });
      res.status(201).json(storageJson(row, req.user));
    }));
    app.patch('/api/storages/:sid', requireUser, json, wrap(async (req, res) => {
      const row = await update(req.user, req.params.sid, req.body || {});
      log.audit(req, 'storage.update', row.id, { name: row.name, shared: !!row.shared, sharedWrite: !!row.shared_write, password: req.body?.password !== undefined ? '(changé)' : undefined });
      res.json(storageJson(row, req.user));
    }));
    app.delete('/api/storages/:sid', requireUser, wrap((req, res) => {
      const row = owned(req.user, req.params.sid);
      remove(row);
      log.audit(req, 'storage.delete', row.id, { name: row.name, kind: row.kind });
      res.status(204).end();
    }));
    app.post('/api/storages/:sid/test', requireUser, wrap(async (req, res) => {
      limited(req);
      const o = open(req.user, xid(req.params.sid, ''));
      await run(o.row, () => o.conn.check());
      const quota = await o.conn.quota().catch(() => null);
      res.json({ ok: true, quota });
    }));
    // Espace du stockage (jauge de l'accueil) : gardé une minute.
    app.get('/api/storages/:sid/usage', requireUser, wrap(async (req, res) => {
      const o = open(req.user, xid(req.params.sid, ''));
      let hit = quotas.get(o.sid);
      if (!hit || hit.at < Date.now() - 60_000) { hit = { at: Date.now(), value: await o.conn.quota().catch(() => null) }; quotas.set(o.sid, hit); }
      res.set('Cache-Control', 'no-store').json(hit.value || {});
    }));

    // --- Administration ---
    app.get('/api/admin/storages', requireAdmin, (req, res) => {
      const c = googleConfig();
      res.set('Cache-Control', 'no-store').json({
        google: { clientId: c.clientId, hasSecret: !!sealer.open(c.secret), secretUnreadable: !!c.secret && !sealer.open(c.secret), redirectUri: `${baseOf(req)}${GOOGLE_CALLBACK}`, publicOrigin: !!origin },
        encrypted: sealer.encrypted, localDirs: dirs,
        storages: q.all.all().map((r) => ({ id: r.id, kind: r.kind, name: r.name, owner: r.owner, ownerId: r.user_id, shared: !!r.shared, sharedWrite: !!r.shared_write,
          detail: detailOf(r), error: r.last_error || null, createdAt: r.created_at })),
      });
    });
    app.put('/api/admin/storages/google', requireAdmin, json, wrap((req, res) => {
      const c = googleConfig(), b = req.body || {};
      if (b.clientId !== undefined) { c.clientId = text(b.clientId, 300); if (c.clientId && !/^[\w.-]+$/.test(c.clientId)) throw err(400, 'Identifiant client Google invalide.'); }
      if (b.clientSecret !== undefined) c.secret = b.clientSecret ? sealer.seal(text(b.clientSecret, 300)) : ''; // absent : inchangé ; vide : retiré
      q.setGoogle.run(JSON.stringify(c));
      log.audit(req, 'admin.storage', null, { google: !!c.clientId, secret: b.clientSecret !== undefined ? '(changé)' : undefined });
      res.json({ clientId: c.clientId, hasSecret: !!sealer.open(c.secret) });
    }));
    app.delete('/api/admin/storages/:sid', requireAdmin, wrap((req, res) => {
      const row = q.byId.get(String(req.params.sid));
      if (!row) throw err(404, 'Stockage introuvable.');
      remove(row);
      log.audit(req, 'storage.delete', row.id, { name: row.name, kind: row.kind, owner: row.owner });
      res.status(204).end();
    }));

    // --- Copie (toute combinaison d'emplacements) ---
    app.post('/api/files/:id/copy', requireUser, json, wrap(async (req, res) => {
      const dst = req.body?.folderId ?? null;
      if (dst !== null && typeof dst !== 'string') throw err(400, 'Dossier invalide.');
      res.status(201).json(await copy(req, req.params.id, dst));
    }));

    // --- Routes de fichiers, pour un identifiant externe ---
    app.get('/api/fs', ...ext((req) => req.query.folder, async (req, res) => {
      const o = open(req.user, req.query.folder);
      const [l, trail] = await run(o.row, async () => [await o.conn.list(o.tok), await o.conn.trail(o.tok)]);
      const path = pathJson(o, trail), self = path.at(-1);
      res.set('Cache-Control', 'no-store').json({
        folder: { id: self.id, name: self.name, parentId: path.length > 1 ? path.at(-2).id : null, external: true }, path,
        folders: l.folders.map((e) => ({ ...folderJson(o.sid, e), favorite: false })), files: l.files.map((e) => ({ ...fileJson(o.sid, e), favorite: false })),
        usage: files.usage(req.user), trash: { days: 0, count: 0 }, storage: { ...brief(o), hidden: l.hidden || 0 },
      });
    }));
    app.post('/api/folders', json, ...ext((req) => req.body?.parentId, async (req, res) => {
      const o = open(req.user, req.body.parentId, { write: true });
      const name = cleanName(req.body?.name);
      if (!name) throw err(400, 'Nom de dossier invalide.');
      const e = await run(o.row, async () => {
        if (await o.conn.child(o.tok, name)) throw err(409, 'Un élément porte déjà ce nom ici.');
        return o.conn.mkdir(o.tok, name);
      });
      log.audit(req, 'folder.create', null, { name, storage: o.row.name });
      res.status(201).json(folderJson(o.sid, e));
    }));
    // Renommer ou déplacer (dans le même stockage) un fichier ou un dossier.
    const patch = (isFile) => async (req, res) => {
      const b = req.body || {}, target = isFile ? b.folderId : b.parentId;
      const o = open(req.user, req.params.id, { write: b.name !== undefined || target !== undefined });
      if (!o.tok) throw err(400, 'La racine d\'un stockage ne se modifie pas ici.');
      let e = await run(o.row, () => o.conn.stat(o.tok));
      if (!e || e.dir === isFile) throw err(404, isFile ? 'Fichier introuvable.' : 'Dossier introuvable.');
      if (target !== undefined) {
        const t = parseId(target);
        if (!t || t.sid !== o.sid) throw err(400, 'Déplacement entre deux emplacements impossible : utilisez « Copier vers… ».');
        if (t.tok !== (e.parent ?? '')) e = await run(o.row, async () => {
          if (!isFile && await o.conn.isAncestor(o.tok, t.tok)) throw err(400, 'Impossible de déplacer un dossier dans lui-même.');
          if (await o.conn.child(t.tok, e.name)) throw err(409, 'Un élément porte déjà ce nom ici.');
          return o.conn.move(e.tok, t.tok);
        });
      }
      if (b.name !== undefined) {
        const name = cleanName(b.name);
        if (!name) throw err(400, isFile ? 'Nom de fichier invalide.' : 'Nom de dossier invalide.');
        if (name !== e.name) e = await run(o.row, async () => {
          const other = await o.conn.child(e.parent ?? '', name);
          if (other && other.tok !== e.tok) throw err(409, 'Un élément porte déjà ce nom ici.');
          return o.conn.rename(e.tok, name);
        });
      }
      if (b.name !== undefined || target !== undefined) log.audit(req, isFile ? 'file.update' : 'folder.update', null, { name: e.name, storage: o.row.name });
      res.json(isFile ? fileJson(o.sid, e) : folderJson(o.sid, e));
    };
    const del = (isFile) => async (req, res) => {
      const o = open(req.user, req.params.id, { write: true });
      if (!o.tok) throw err(400, 'La racine d\'un stockage ne se modifie pas ici.');
      const e = await run(o.row, () => o.conn.stat(o.tok));
      if (!e || e.dir === isFile) throw err(404, isFile ? 'Fichier introuvable.' : 'Dossier introuvable.');
      await run(o.row, () => o.conn.remove(o.tok));
      log.audit(req, isFile ? 'file.delete' : 'folder.delete', null, { name: e.name, storage: o.row.name });
      res.status(204).end();
    };
    app.patch('/api/folders/:id', json, ...ext((req) => req.params.id, patch(false)));
    app.delete('/api/folders/:id', ...ext((req) => req.params.id, del(false)));
    app.patch('/api/files/:id', json, ...ext((req) => req.params.id, patch(true)));
    app.delete('/api/files/:id', ...ext((req) => req.params.id, del(true)));

    // Envoi d'un nouveau fichier dans un dossier externe. ?replace=1 : remplace le fichier du même nom.
    app.post('/api/files', ...ext((req) => req.query.folder, async (req, res) => {
      const o = open(req.user, req.query.folder, { write: true });
      let name;
      try { name = cleanName(decodeURIComponent(String(req.headers['x-file-name'] || ''))); } catch { name = null; }
      if (!name) throw err(400, 'Nom de fichier invalide.');
      const body = await files.receive(req, req.user, name, { quota: false });
      try {
        let replaced = false;
        const e = await run(o.row, async () => {
          const cur = await o.conn.child(o.tok, name);
          if (cur?.dir) throw err(409, 'Un élément porte déjà ce nom ici.');
          const src = { file: body.tmp, size: body.size };
          if (cur && req.query.replace) { replaced = true; return o.conn.update(cur.tok, src); }
          return o.conn.create(o.tok, cur ? await freeName(o, o.tok, name) : name, src);
        });
        log.audit(req, replaced ? 'file.save' : 'file.upload', null, { name: e.name, size: body.size, storage: o.row.name });
        res.status(replaced ? 200 : 201).json(fileJson(o.sid, e));
      } finally { await unlink(body.tmp).catch(() => {}); }
    }));
    app.get('/api/files/:id', ...ext((req) => req.params.id, async (req, res) => {
      const o = open(req.user, req.params.id);
      const [e, trail] = await run(o.row, async () => { const s = await o.conn.stat(o.tok); return [s, s && !s.dir ? await o.conn.trail(s.parent ?? '') : []]; });
      if (!e || e.dir || !o.tok) throw err(404, 'Fichier introuvable.');
      res.set('Cache-Control', 'no-store').json({ ...fileJson(o.sid, e), path: pathJson(o, trail), storage: brief(o) });
    }));
    app.get('/api/files/:id/content', ...ext((req) => req.params.id, async (req, res) => {
      const o = open(req.user, req.params.id);
      const e = await run(o.row, () => o.conn.stat(o.tok));
      if (!e || e.dir || !o.tok) throw err(404, 'Fichier introuvable.');
      if (e.size > settings().max_file_size) throw err(413, 'Fichier trop gros.');
      const { stream, size } = await run(o.row, () => o.conn.read(o.tok));
      res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(e.name)}` });
      if (size != null) res.set('Content-Length', String(size));
      await pipeline(stream, res);
    }));
    // Enregistrer : remplace le contenu sur le stockage. X-Base-Version (version connue de la page) : refus 409 si le
    // fichier a changé entre-temps sur le stockage (client de synchronisation, autre personne…).
    app.put('/api/files/:id/content', ...ext((req) => req.params.id, async (req, res) => {
      const o = open(req.user, req.params.id, { write: true });
      const cur = await run(o.row, () => o.conn.stat(o.tok));
      if (!cur || cur.dir || !o.tok) throw err(404, 'Fichier introuvable.');
      const known = req.headers['x-base-version'];
      if (typeof known === 'string' && known && known !== fileJson(o.sid, cur).versionId)
        throw err(409, 'Ce fichier a changé sur le stockage externe depuis son ouverture.', { conflict: true });
      const body = await files.receive(req, req.user, cur.name, { quota: false });
      try {
        const e = await run(o.row, () => o.conn.update(o.tok, { file: body.tmp, size: body.size }));
        log.audit(req, req.headers['x-autosave'] === '1' ? 'file.autosave' : 'file.save', null, { name: e.name, size: body.size, storage: o.row.name, app: files.appHeader(req) });
        res.json(fileJson(o.sid, e));
      } finally { await unlink(body.tmp).catch(() => {}); }
    }));
  }

  return { routes, isExternalId, encrypted: sealer.encrypted, googleReady };
}
