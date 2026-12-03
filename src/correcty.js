// Correcty (PetitOursManu/Correcty : correcteur et assistant de rédaction en français, LanguageTool + LLM facultatif) :
// le serveur relaie /api/check, /api/analyze et /api/rewrite vers le serveur Correcty réglé dans l'administration.
// Le jeton d'accès (APP_ACCESS_TOKEN de Correcty) reste sur le serveur, scellé par CRAFTY_SECRET, jamais renvoyé au
// navigateur ; le navigateur ne parle qu'à Crafty (CSP connect-src 'self' inchangée). Aucun texte n'est stocké ni
// journalisé. Chaque compte a son propre identifiant de poste (en-tête X-Correcty-Client) : Correcty limite le débit par
// IP + poste, et tous les comptes arrivent de l'IP du serveur Crafty.
import { createHash } from 'node:crypto';
import { makeSealer } from './secrets.js';

const DEFAULTS = { enabled: false, url: '', token: '', everyone: true, users: [] };
export const CORRECTY_MODES = ['corriger', 'clair', 'falc', 'formel', 'amical', 'concis'];
const LANG = /^(auto|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/;
const MAX_TEXT = 100_000; // borne de Crafty ; la vraie limite est celle de Correcty (MAX_TEXT_LENGTH, lue dans /api/config)

export function createCorrecty({ db, log, secret = process.env.CRAFTY_SECRET || '', fetchImpl = globalThis.fetch }) {
  const q = {
    get: db.prepare("SELECT value FROM settings WHERE key = 'correcty'"),
    set: db.prepare("INSERT INTO settings (key, value) VALUES ('correcty', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"),
  };
  const { seal, open, encrypted } = makeSealer(secret, 'crafty-correcty-token');
  const config = () => { const r = q.get.get(); return { ...DEFAULTS, ...(r ? JSON.parse(r.value) : {}) }; };
  const err = (status, error) => Object.assign(new Error(error), { status, expose: true });
  const ready = (c) => !!(c.enabled && c.url && open(c.token));
  const allowed = (c, user) => !!user && ready(c) && (user.role === 'admin' || c.everyone || c.users.includes(user.id));
  const clientId = (user) => `crafty-${createHash('sha256').update(`crafty-correcty:${user.id}`).digest('hex').slice(0, 24)}`;

  // Appel au serveur Correcty ; ses erreurs ({ error, message }) deviennent { status, error } en français.
  async function call(c, path, { method = 'GET', body, user, timeoutMs = 20_000, auth = true } = {}) {
    const headers = { Accept: 'application/json' };
    if (auth) headers.Authorization = `Bearer ${open(c.token)}`;
    if (user) headers['X-Correcty-Client'] = clientId(user);
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetchImpl(`${c.url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw err(502, e.name === 'TimeoutError' ? 'Correcty ne répond pas (délai dépassé).' : 'Correcty est injoignable.');
    }
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (r.status === 401) throw err(502, 'Jeton Correcty refusé : vérifiez-le dans l\'administration.');
    if (r.status === 429) throw err(429, json?.message || 'Trop de requêtes vers Correcty, réessayez dans une minute.');
    if (!r.ok && !(path === '/api/health' && json)) {
      const msg = typeof json?.message === 'string' ? json.message.slice(0, 300) : `Correcty : erreur ${r.status}.`;
      throw err(r.status >= 400 && r.status < 500 ? 400 : 502, msg);
    }
    if (!json || typeof json !== 'object') throw err(502, 'Réponse de Correcty illisible.');
    return { status: r.status, json };
  }

  // Limites et modes de Correcty (GET /api/config), gardés une minute.
  let cached = null;
  async function upstreamConfig(c, user) {
    const key = `${c.url}|${c.token}`;
    if (cached?.key === key && Date.now() - cached.at < 60_000) return cached.value;
    const { json } = await call(c, '/api/config', { user });
    const value = {
      maxTextLength: Number.isInteger(json.maxTextLength) && json.maxTextLength > 0 ? Math.min(json.maxTextLength, MAX_TEXT) : 10_000,
      modes: Array.isArray(json.modes) ? json.modes.filter((m) => CORRECTY_MODES.includes(m)) : CORRECTY_MODES,
      llm: ['ok', 'disabled', 'misconfigured', 'unavailable'].includes(json.llm?.status) ? json.llm.status : 'disabled',
    };
    cached = { key, at: Date.now(), value };
    return value;
  }

  // --- Administration ---
  const adminView = (c = config()) => ({ enabled: c.enabled, url: c.url, everyone: c.everyone, users: c.users, encrypted,
    hasToken: !!open(c.token), tokenUnreadable: !!c.token && !open(c.token), ready: ready(c) });
  function updateConfig(actor, b = {}) {
    const c = config();
    if ('enabled' in b) c.enabled = !!b.enabled;
    if ('url' in b) {
      const u = String(b.url || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
      if (u && !/^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/.test(u)) throw err(400, 'Adresse invalide (http ou https).');
      c.url = u;
    }
    if ('token' in b) { // absent : inchangé ; vide : retiré
      const tok = String(b.token || '').trim();
      if (tok && (tok.length < 16 || tok.length > 512 || /[\s,]/.test(tok))) throw err(400, 'Jeton invalide (16 caractères au moins, sans espace ni virgule).');
      c.token = tok ? seal(tok) : '';
    }
    if ('everyone' in b) c.everyone = !!b.everyone;
    if ('users' in b) { if (!Array.isArray(b.users) || !b.users.every(Number.isInteger)) throw err(400, 'Liste de comptes invalide.'); c.users = [...new Set(b.users)]; }
    q.set.run(JSON.stringify(c));
    cached = null;
    log.audit(actor, 'admin.correcty', null, { enabled: c.enabled, url: c.url, everyone: c.everyone, token: 'token' in b ? (b.token ? 'changé' : 'retiré') : undefined });
    return adminView(c);
  }
  // Essai : santé (sans jeton : LanguageTool, LLM) puis /api/config (avec jeton : il est valide).
  async function test() {
    const c = config();
    if (!c.url) throw err(400, 'Adresse de Correcty manquante.');
    if (!open(c.token)) throw err(400, 'Jeton Correcty manquant.');
    const t0 = Date.now();
    const health = (await call(c, '/api/health', { auth: false, timeoutMs: 15_000 })).json;
    cached = null;
    const conf = await upstreamConfig(c, null);
    return { ok: true, ms: Date.now() - t0, languagetool: health.languagetool?.status === 'ok' ? 'ok' : 'unavailable', llm: conf.llm,
      maxTextLength: conf.maxTextLength };
  }

  function routes(app, { requireUser, requireAdmin, json }) {
    const wrap = (fn) => async (req, res, next) => {
      try { await fn(req, res); }
      catch (e) { if (e.expose) return res.status(e.status).json({ error: e.message }); next(e); }
    };
    app.get('/api/admin/correcty', requireAdmin, (req, res) => res.set('Cache-Control', 'no-store').json(adminView()));
    app.put('/api/admin/correcty', requireAdmin, json, wrap((req, res) => res.json(updateConfig(req, req.body || {}))));
    app.post('/api/admin/correcty/test', requireAdmin, wrap(async (req, res) => res.json(await test())));

    // --- Comptes autorisés ---
    app.get('/api/correcty', requireUser, wrap(async (req, res) => {
      const c = config();
      res.set('Cache-Control', 'no-store');
      if (!allowed(c, req.user)) return res.json({ available: false });
      try { res.json({ available: true, ...(await upstreamConfig(c, req.user)) }); }
      catch (e) { if (!e.expose) throw e; res.json({ available: true, error: e.message, maxTextLength: 10_000, modes: CORRECTY_MODES, llm: 'disabled' }); }
    }));
    const relay = (path, timeoutMs, pick) => wrap(async (req, res) => {
      const c = config();
      if (!allowed(c, req.user)) return res.status(404).json({ error: 'Introuvable.' });
      const b = req.body || {};
      if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > MAX_TEXT) return res.status(400).json({ error: 'Texte vide ou trop long.' });
      const body = pick(b);
      if (!body) return res.status(400).json({ error: 'Requête invalide.' });
      res.set('Cache-Control', 'no-store').json((await call(c, path, { method: 'POST', body, user: req.user, timeoutMs })).json);
    });
    const withLang = (b) => (b.language === undefined || LANG.test(String(b.language)) ? { text: b.text, ...(b.language ? { language: b.language } : {}) } : null);
    app.post('/api/correcty/check', requireUser, json, relay('/api/check', 30_000, withLang));
    app.post('/api/correcty/analyze', requireUser, json, relay('/api/analyze', 120_000, withLang));
    app.post('/api/correcty/rewrite', requireUser, json, relay('/api/rewrite', 120_000, (b) => (CORRECTY_MODES.includes(b.mode) ? { text: b.text, mode: b.mode } : null)));
  }
  return { routes, config, adminView, updateConfig, test, allowed: (user) => allowed(config(), user) };
}
