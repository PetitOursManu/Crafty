// Correcty : réglage par l'admin (adresse, jeton scellé, jamais renvoyé), accès par compte, relais vers le serveur
// Correcty avec le jeton et un identifiant de poste par compte, erreurs traduites, rien d'autre transmis.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

const TOKEN = 'jeton-correcty-TRES-SECRET-0123456789';
let s, admin, user, calls = [], reply = null;
const fakeFetch = async (url, init) => {
  calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
  if (reply) return reply(url, init);
  const path = new URL(url).pathname;
  if (init.headers.Authorization !== `Bearer ${TOKEN}` && path !== '/api/health') return Response.json({ error: 'unauthorized', message: 'Token invalide.' }, { status: 401 });
  if (path === '/api/health') return Response.json({ status: 'ok', languagetool: { status: 'ok' }, llm: { status: 'ok' }, limits: { maxTextLength: 8000 } });
  if (path === '/api/config') return Response.json({ maxTextLength: 8000, modes: ['corriger', 'clair', 'falc', 'formel', 'amical', 'concis'], llm: { status: 'ok', provider: 'x', model: 'y' } });
  if (path === '/api/check') return Response.json({ language: { code: 'fr', name: 'French' }, errors: [{ id: 'e1', offset: 8, length: 5, message: 'Accord', shortMessage: '', category: 'grammaire', categoryLabel: 'Grammaire', ruleId: 'R', replacements: ['allé'], source: 'languagetool' }] });
  if (path === '/api/rewrite') return Response.json({ original: 'a', rewritten: 'b', mode: 'falc', diff: [], warnings: [] });
  return Response.json({ error: 'not_found', message: 'Route inconnue.' }, { status: 404 });
};
before(async () => {
  s = await startServer({ correctyOptions: { fetchImpl: fakeFetch, secret: 'secret-de-test' } });
  admin = s.client(); user = s.client();
  await admin.post('/api/auth/register', { username: 'alice', password: 'motdepasse1' });
  await admin.patch('/api/admin/settings', { signup_open: true });
  user.ip = '198.51.100.21';
  await user.post('/api/auth/register', { username: 'bruno', password: 'motdepasse1' });
});
after(() => s.close());

test('réglage : jeton scellé, jamais renvoyé ; adresse normalisée ; réservé à l\'admin', async () => {
  assert.deepEqual((await user.get('/api/correcty')).data, { available: false });
  assert.equal((await user.req('PUT', '/api/admin/correcty', { json: { enabled: true } })).status, 404);
  assert.equal((await admin.req('PUT', '/api/admin/correcty', { json: { url: 'ftp://x' } })).status, 400);
  assert.equal((await admin.req('PUT', '/api/admin/correcty', { json: { token: 'court' } })).status, 400);
  const r = await admin.req('PUT', '/api/admin/correcty', { json: { enabled: true, url: 'https://correcty.example.com/api/', token: TOKEN } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.url, r.data.hasToken, r.data.ready, r.data.encrypted], ['https://correcty.example.com', true, true, true]);
  assert.ok(!JSON.stringify(r.data).includes('SECRET'), 'jeton renvoyé au navigateur');
  const stored = s.db.prepare("SELECT value FROM settings WHERE key = 'correcty'").get().value;
  assert.ok(!stored.includes('SECRET'), 'jeton en clair dans la base');
  // Sans « token » : jeton inchangé.
  await admin.req('PUT', '/api/admin/correcty', { json: { everyone: true } });
  assert.equal((await admin.get('/api/admin/correcty')).data.hasToken, true);
  const audit = s.db.prepare("SELECT detail FROM audit WHERE action = 'admin.correcty'").all().map((a) => a.detail).join();
  assert.ok(!audit.includes('SECRET'), 'jeton dans le journal');
});

test('essai depuis l\'admin : santé et jeton vérifiés', async () => {
  const r = await admin.post('/api/admin/correcty/test', {});
  assert.equal(r.status, 200);
  assert.deepEqual([r.data.languagetool, r.data.llm, r.data.maxTextLength], ['ok', 'ok', 8000]);
  reply = () => Response.json({ error: 'unauthorized', message: 'Token invalide.' }, { status: 401 });
  try {
    const bad = await admin.post('/api/admin/correcty/test', {});
    assert.equal(bad.status, 502);
    assert.match(bad.data.error, /Jeton Correcty refusé/);
  } finally { reply = null; }
});

test('relais : jeton et poste par compte, texte seul transmis, réponse rendue telle quelle', async () => {
  const conf = (await user.get('/api/correcty')).data;
  assert.deepEqual([conf.available, conf.maxTextLength, conf.llm, conf.modes.length], [true, 8000, 'ok', 6]);
  calls = [];
  const r = await user.post('/api/correcty/check', { text: 'Je suis aller au marché', language: 'fr', extra: 'ignoré' });
  assert.equal(r.status, 200);
  assert.equal(r.data.errors[0].replacements[0], 'allé');
  const c = calls[0];
  assert.equal(c.url, 'https://correcty.example.com/api/check');
  assert.equal(c.init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(c.body, { text: 'Je suis aller au marché', language: 'fr' });
  assert.match(c.init.headers['X-Correcty-Client'], /^crafty-[0-9a-f]{24}$/);
  await admin.post('/api/correcty/check', { text: 'Bonjour' });
  assert.notEqual(calls[1].init.headers['X-Correcty-Client'], c.init.headers['X-Correcty-Client'], 'un poste par compte');
  // Reformulation : mode vérifié.
  assert.equal((await user.post('/api/correcty/rewrite', { text: 'a', mode: 'pirate' })).status, 400);
  assert.equal((await user.post('/api/correcty/rewrite', { text: 'a', mode: 'falc' })).data.rewritten, 'b');
  assert.equal((await user.post('/api/correcty/check', { text: '   ' })).status, 400);
  assert.equal((await user.post('/api/correcty/check', { text: 'a', language: '../x' })).status, 400);
  // Contrôle d'origine comme toute requête qui écrit.
  assert.equal((await user.req('POST', '/api/correcty/check', { json: { text: 'a' }, origin: false })).status, 403);
});

test('erreurs de Correcty : débit, indisponible ; accès limité aux comptes choisis', async () => {
  reply = () => Response.json({ error: 'rate_limited', message: 'Trop de requêtes, réessayez dans une minute.' }, { status: 429 });
  try { const r = await user.post('/api/correcty/check', { text: 'a' }); assert.equal(r.status, 429); assert.match(r.data.error, /Trop de requêtes/); }
  finally { reply = null; }
  reply = () => { throw new TypeError('fetch failed'); };
  try { const r = await user.post('/api/correcty/check', { text: 'a' }); assert.equal(r.status, 502); assert.match(r.data.error, /injoignable/); }
  finally { reply = null; }
  await admin.req('PUT', '/api/admin/correcty', { json: { everyone: false, users: [] } });
  assert.deepEqual((await user.get('/api/correcty')).data, { available: false });
  assert.equal((await user.post('/api/correcty/check', { text: 'a' })).status, 404);
  assert.equal((await admin.get('/api/correcty')).data.available, true, 'l\'admin y a toujours droit');
  await admin.req('PUT', '/api/admin/correcty', { json: { token: '' } });
  assert.equal((await admin.get('/api/correcty')).data.available, false, 'sans jeton : indisponible');
});
