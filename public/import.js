// Réception d'un fichier envoyé par une autre application web (Tossy, par exemple).
// Cette application ouvre /import dans une nouvelle fenêtre (connexion demandée si besoin, puis retour ici) ;
// la page annonce qu'elle est prête à window.opener, reçoit le fichier par postMessage
// ({ type: 'crafty-import:file', v: 1, name, file: Blob }), puis demande à la personne quoi en faire.
// Rien n'est enregistré sans son accord ; le site qui envoie est affiché.
import { h, api, icon, formatSize, extOf, appTile } from '/ui.js';
import { t, translateDom } from '/i18n.js';

translateDom();
const view = document.getElementById('view');
const source = window.opener;
const FOLDER = t('Reçus');
const WAIT_MS = 20_000;

const card = (...kids) => view.replaceChildren(h('div', { class: 'share-card' }, ...kids));
const fail = (msg) => card(h('h1', {}, t('Import impossible')), h('p', { class: 'mut' }, msg));

if (!source) {
  fail(t('Cette page reçoit les fichiers envoyés par une autre application, comme Tossy : ouvrez-la depuis cette application.'));
} else {
  let got = false;
  window.addEventListener('message', (e) => {
    if (got || e.source !== source) return;
    const d = e.data;
    if (!d || typeof d !== 'object' || d.type !== 'crafty-import:file' || !(d.file instanceof Blob)) return;
    got = true;
    offer(e.origin, String(d.name || d.file.name || ''), d.file).catch((err) => fail(err.message));
  });
  // Rien de confidentiel dans ce message : il dit seulement que la page est prête.
  source.postMessage({ type: 'crafty-import:ready', v: 1 }, '*');
  setTimeout(() => { if (!got) fail(t('Aucun fichier reçu. Réessayez depuis l\'application qui l\'envoie.')); }, WAIT_MS);
}

async function offer(origin, rawName, blob) {
  const name = rawName.replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 200) || t('fichier');
  let site = origin;
  try { site = new URL(origin).host; } catch { /* origine opaque */ }
  const me = await api('/api/me');
  const ext = extOf(name);
  const editors = (me.apps || []).filter((a) => a.extensions.includes(ext));
  const importers = (me.apps || []).filter((a) => !editors.includes(a) && a.imports.includes(ext));
  const apps = [...editors, ...importers];
  document.title = `${name} · Crafty`;

  const acts = h('div', { class: 'import-acts' });
  const status = h('p', { class: 'error-text', role: 'alert' });
  const run = async (slug) => {
    for (const b of acts.querySelectorAll('button')) b.disabled = true;
    status.textContent = '';
    try {
      const { file, folder } = await store(name, blob, slug);
      try { source.postMessage({ type: 'crafty-import:done', v: 1 }, origin); } catch { /* fenêtre d'origine fermée */ }
      location.href = slug ? `/host.html?${new URLSearchParams({ app: slug, file: file.id })}` : `/?folder=${encodeURIComponent(folder.id)}`;
    } catch (err) {
      status.textContent = err.message;
      for (const b of acts.querySelectorAll('button')) b.disabled = false;
    }
  };
  apps.forEach((a, i) => acts.append(h('button', { type: 'button', class: i ? 'btn' : 'btn primary', onclick: () => run(a.slug) },
    appTile(a, 'app-tile mini'), t('Ouvrir dans {app}', { app: a.name }))));
  acts.append(
    h('button', { type: 'button', class: apps.length ? 'btn' : 'btn primary', onclick: () => run(null) }, icon('download'), t('Enregistrer seulement')),
    h('button', { type: 'button', class: 'btn ghost', onclick: () => window.close() }, t('Annuler')),
  );
  card(
    h('div', { class: 'share-head' }, h('div', {},
      h('h1', {}, name),
      h('p', { class: 'mut' }, t('Envoyé depuis {site} · {size}', { site, size: formatSize(blob.size) })))),
    h('p', {}, apps.length
      ? t('Ce fichier sera enregistré dans votre dossier « {folder} », puis ouvert.', { folder: FOLDER })
      : t('Aucune de vos applications n\'ouvre ce type de fichier : il peut être enregistré dans votre dossier « {folder} ».', { folder: FOLDER })),
    acts,
    status,
  );
}

// Enregistre le fichier dans le dossier « Reçus » (créé au premier envoi) ; un nom déjà pris y est renommé par le serveur.
async function store(name, blob, slug) {
  const root = await api('/api/fs');
  const folder = root.folders.find((f) => f.name === FOLDER) || await api('/api/folders', { method: 'POST', body: { name: FOLDER } });
  const headers = { 'X-File-Name': encodeURIComponent(name) };
  if (slug) headers['X-App'] = slug;
  const file = await api(`/api/files?folder=${encodeURIComponent(folder.id)}`, { method: 'POST', body: blob, headers });
  return { file, folder };
}
