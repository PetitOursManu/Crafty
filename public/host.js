// Page hôte : charge /apps/<slug>/?host=parent&control dans une iframe de même origine, ouvre le fichier demandé,
// remplace la boîte « Ouvrir » de l'application par le sélecteur Crafty, et enregistre chaque `save` dans le bon
// fichier du compte (nouvelle version).
// Constats de la phase 0 (FINDINGS.md) : pas d'`id` dans `save`, donc pas de `saved` ; l'application se croit
// enregistrée dès l'envoi, la page tient donc son propre état « non sauvegardé » et l'affiche (alerte rouge).
import { api, h, icon, toast, dialog, confirmDialog, validName, appTile, extOf, accountButton, syncTheme } from '/ui.js';
import { pickFiles } from '/picker.js';
import { restorePrefs } from '/prefs-sync.js';
import { restoreData } from '/appdata-sync.js';
import { mountAgent } from '/agent.js';
import { hostTools } from '/host-agent.js';
import { mountBarTools } from '/bar-tools.js';
import { makeThumb, uploadThumb } from '/explorer-more.js';
import { installInterceptors, dropFile } from '/intercept.js';
import { t, locale, translateDom } from '/i18n.js';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const slug = /^[a-z0-9-]+$/.test(q.get('app') || '') ? q.get('app') : null;
const iframe = $('app');
// docs : nom du document dans l'application → fichier Crafty où l'enregistrer (un par document ouvert).
const state = (window.hostState = { slug, ready: null, readyMs: null, dirty: false, saving: false, unsaved: null, file: null,
  folderId: q.get('folder') || null, saves: [], failed: [], control: undefined, guest: false, docs: {}, autosaves: 0,
  picks: 0, blocked: null, themeApplied: false });
const hostLog = (window.hostLog = []);
let me, app, debug = false, unsavedToast = null, prefsSync = null, dataSync = null;

// ---------- Journal (visible seulement en débogage) ----------
function describe(v) {
  if (v instanceof ArrayBuffer) return `ArrayBuffer(${v.byteLength} octets)`;
  if (v instanceof Blob) return `Blob(${v.size} octets)`;
  return JSON.stringify(v);
}
function log(dir, msg, cls = dir) {
  const text = typeof msg === 'string' ? msg : Object.entries(msg).map(([k, v]) => `${k}: ${describe(v)}`).join(', ');
  const t = performance.now() / 1000;
  hostLog.push({ t, dir, text });
  if (!debug) return;
  const li = h('li', { class: cls }, `${t.toFixed(2)}s ${dir === 'in' ? '←' : dir === 'out' ? '→' : '•'} ${text}`);
  $('log').append(li); li.scrollIntoView({ block: 'end' });
}
function send(kind, fields, transfer = []) {
  const msg = { type: `${slug}:${kind}`, ...fields };
  log('out', msg);
  iframe.contentWindow.postMessage(msg, location.origin, transfer);
}

// ---------- Formats ----------
// extensions : formats que l'application édite et enregistre ; imports : formats qu'elle sait seulement ouvrir
// (listes vérifiées dans l'attribut accept de leur boîte « Ouvrir »).
// « * » dans imports : tout fichier (Craft Anything).
const opens = (a, name) => [...(a.extensions || []), ...(a.imports || [])].some((e) => e === '*' || e === extOf(name));
const edits = (a, name) => (a.extensions || []).includes(extOf(name));

// ---------- En-tête et état ----------
function setStatus() {
  const s = $('status');
  let cls, text;
  if (state.blocked) { cls = ''; text = t('Format non pris en charge'); }
  else if (state.unsaved) { cls = 'error'; text = t('Non sauvegardé'); }
  else if (state.saving) { cls = 'saving'; text = t('Enregistrement…'); }
  else if (state.dirty) { cls = 'dirty'; text = t('Modifications non enregistrées'); }
  else if (state.maybeDirty) { cls = 'dirty'; text = t('Pensez à enregistrer (Ctrl+S)'); }
  else if (state.guest) { cls = ''; text = t('Mode invité : rien n\'est conservé'); }
  else if (state.lastSavedAt) {
    cls = 'ok';
    const time = new Date(state.lastSavedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
    text = state.lastSaveAuto ? t('Enregistré automatiquement · {time}', { time }) : t('Enregistré · {time}', { time });
  }
  else if (state.file) { cls = 'ok'; text = t('Enregistré'); }
  else if (pendingOpen) { cls = ''; text = t('Chargement…'); }
  else { cls = ''; text = t('Nouveau document, pas encore enregistré'); }
  s.className = `status ${cls}`;
  $('statusText').textContent = text;
  s.title = text;
  // Barre réduite : la poignée (logo Crafty) garde l'état du document au survol ; rouge si un enregistrement a échoué.
  const handle = $('barShow'), label = t('Afficher la barre de Crafty');
  handle.className = `bar-handle ${cls}`;
  handle.title = `${label} · ${text}`;
  handle.setAttribute('aria-label', `${label} (${text})`);
}

// ---------- Barre repliable ----------
// Choix de l'utilisateur, gardé dans ce navigateur (craft-bar) : barre réduite = toute la hauteur pour l'application ;
// une poignée en haut au centre rouvre la barre. L'alerte « fichier non sauvegardé » reste une notification, visible dans
// les deux cas.
function setBar(collapsed, { remember = true, focus = false } = {}) {
  document.body.classList.toggle('bar-collapsed', collapsed);
  $('barShow').hidden = !collapsed;
  $('barHide').setAttribute('aria-expanded', String(!collapsed));
  if (remember) try { if (collapsed) localStorage.setItem('craft-bar', 'collapsed'); else localStorage.removeItem('craft-bar'); } catch {}
  if (focus) (collapsed ? $('barShow') : $('barHide')).focus();
}
function initBar() {
  $('barHide').append(icon('chevronUp'));
  $('barHide').onclick = () => setBar(true, { focus: true });
  $('barShow').onclick = () => setBar(false, { focus: true });
  let collapsed = false;
  try { collapsed = localStorage.getItem('craft-bar') === 'collapsed'; } catch {}
  setBar(collapsed, { remember: false });
}
function setDoc(name, path) {
  $('docName').textContent = name;
  $('docPath').textContent = path ?? '';
  document.title = `${name} · ${app.name}`;
}
// Fichier d'un stockage externe : son chemin commence par le nom du stockage (pas par « Mes fichiers »).
const pathText = (file) => (file.storage ? [] : [t('Mes fichiers')]).concat((file.path || []).map((p) => p.name)).join(' › ');
// Le document affiché dans l'en-tête devient `file` (dernier ouvert ou enregistré).
async function showFile(file) {
  if (!file.path) file = await api(`/api/files/${file.id}`);
  state.file = file;
  state.folderId = file.folderId;
  setDoc(file.name, pathText(file));
  $('back').href = `/?folder=${file.folderId || 'root'}`;
  const u = new URL(location.href);
  u.searchParams.set('file', file.id); u.searchParams.delete('folder');
  history.replaceState(null, '', u);
  setStatus();
  if (!state.guest && !file.external) {
    api('/api/recents', { method: 'POST', body: { fileId: file.id, app: slug } }).catch(() => {}); // accès rapide de l'accueil
  }
}
// Miniature du document par l'application (control.thumb : commande qui rend une image PNG en base64), après un enregistrement
// explicite, quand l'application est inactive depuis 3 s et l'assistant au repos : un rendu au milieu d'une série de commandes
// en a fait perdre une (vérifié, DeckCraft et CadCraft) ; jamais à l'ouverture. Vérifié : DeckCraft file.render, CadCraft preview,
// VectorCraft document.serialize png. Ailleurs, l'icône du type reste.
let thumbTimer = null;
function scheduleThumb(delay) {
  if (!app.control?.thumb) return;
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(captureThumb, delay);
}
async function captureThumb() {
  const c = app.control?.thumb, a = iframe.contentWindow?.[slug];
  if (!c || !state.file || state.file.external || !state.ready || typeof a?.execute !== 'function') return;
  if (state.agentBusy || Date.now() - (state.lastInput || 0) < 3000 || document.visibilityState === 'hidden') return scheduleThumb(3000);
  try {
    const r = await apiCall(a, c, {});
    const b64 = r?.[c.field || 'png'];
    if (typeof b64 !== 'string' || !b64) return;
    const png = new Blob([fromB64(b64.replace(/^data:[^,]+,/, ''))], { type: 'image/png' });
    const f = await api(`/api/files/${state.file.id}`); // version courante
    if (await uploadThumb(f, await makeThumb(png))) log('info', 'miniature enregistrée', 'out');
  } catch (e) { log('info', `miniature non faite : ${e.message}`, 'err'); }
}
function track(appName, file) {
  state.docs[appName] = file;
  if (edits(app, file.name) && !file.external) api(`/api/files/${file.id}`, { method: 'PATCH', body: { lastApp: slug } }).catch(() => {});
}

// ---------- Alerte « fichier non sauvegardé » ----------
function showUnsaved() {
  unsavedToast?.close(); unsavedToast = null;
  if (state.unsaved) {
    unsavedToast = toast({ type: 'error', title: t('Attention : fichier non sauvegardé'), closable: true,
      detail: t('{name} : {error}. Vos modifications ne sont que dans cet onglet.', { name: state.unsaved.name, error: state.unsaved.error.replace(/\.$/, '') }),
      actions: [{ label: state.unsaved.retryLabel || t('Réessayer'), onClick: () => state.unsaved?.retry() }] });
  }
  setStatus();
}

// ---------- Format non pris en charge : l'application n'est pas chargée ----------
function showBlocked(file) {
  state.blocked = { name: file.name, ext: extOf(file.name) };
  setDoc(file.name, pathText(file));
  $('back').href = `/?folder=${file.folderId || 'root'}`;
  const others = me.apps.filter((a) => a.slug !== slug && opens(a, file.name));
  const ext = extOf(file.name);
  $('loading').replaceChildren(h('div', { class: 'blocked', role: 'alert' },
    h('h2', {}, ext ? t('{app} n\'ouvre pas les fichiers .{ext}', { app: app.name, ext }) : t('{app} n\'ouvre pas les fichiers sans extension', { app: app.name })),
    h('p', { class: 'mut' }, t('« {name} » ne peut pas être ouvert dans {app}.', { name: file.name, app: app.name }),
      others.length ? t(' Il s\'ouvre avec :') : t(' Aucune de vos applications ne lit ce format ; vous pouvez le télécharger.')),
    h('div', { class: 'blocked-actions' },
      ...others.map((a) => h('a', { class: 'btn primary', href: `/host.html?app=${a.slug}&file=${file.id}` }, appTile(a, 'app-tile mini'), t('Ouvrir dans {app}', { app: a.name }))),
      others.length ? null : h('a', { class: 'btn primary', href: `/api/files/${file.id}/content`, download: file.name }, icon('download'), t('Télécharger')),
      h('a', { class: 'btn', href: $('back').href }, icon('back'), t('Retour à mes fichiers')))));
  $('loading').hidden = false;
  setStatus();
}

// ---------- Ouverture ----------
// Projet qui référence ses médias sans les contenir (apps.json → control.projectMedia : expression dont le groupe 1 est le
// nom du média, en chaîne JSON). Les fichiers Crafty de ce nom (dossier du projet d'abord) partent avant lui par le pont ;
// l'application les range sous ce nom et les trouve en ouvrant le projet (FilmCraft : /files/<nom>, vérifié le 17/11/2026).
// Un média absent de Crafty reste à relier dans l'application (sa boîte « Lier les médias »).
async function sendProjectMedia(file, bytes) {
  const re = app.control?.projectMedia;
  if (!re || !edits(app, file.name)) return;
  let names;
  try { names = [...new Set([...new TextDecoder().decode(bytes).matchAll(new RegExp(re, 'g'))].map((m) => JSON.parse(`"${m[1]}"`)))]; }
  catch (e) { log('info', `control.projectMedia : ${e.message}`, 'err'); return; }
  const missing = [];
  let sent = 0;
  for (const name of names.slice(0, 500)) {
    const found = await api(`/api/files?name=${encodeURIComponent(name)}`).catch(() => []);
    const f = found.find((x) => x.folderId === file.folderId) || found[0];
    if (!f) { missing.push(name); continue; }
    const media = await (await api(`/api/files/${encodeURIComponent(f.id)}/content`, { raw: true })).arrayBuffer();
    send('open', { name, bytes: media }, [media]);
    sent++;
  }
  log('info', `médias du projet : ${sent} envoyé(s) avant lui${missing.length ? `, absents de Crafty : ${missing.join(', ')}` : ''}`, 'out');
  // L'application range les fichiers reçus avant d'ouvrir le projet : on attend qu'elle les liste (API), 10 s au plus.
  const list = () => { try { return iframe.contentWindow?.[slug]?.files?.() || null; } catch { return null; } };
  for (let i = 0; sent && i < 50; i++) {
    const l = list();
    if (!l || names.filter((n) => !missing.includes(n)).every((n) => l.some((x) => String(x.path).endsWith(`/${n}`)))) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (missing.length) toast({ type: 'error', title: missing.length === 1 ? t('1 média du projet est introuvable dans vos fichiers') : t('{n} médias du projet sont introuvables dans vos fichiers', { n: missing.length }),
    detail: t('{names} : reliez-les dans {app} (Fichier › Lier les médias).', { names: missing.slice(0, 5).join(', '), app: app.name }) });
}
async function openStoredFile(file) {
  try {
    const r = await api(`/api/files/${encodeURIComponent(file.id)}/content`, { raw: true });
    const bytes = await r.arrayBuffer();
    await sendProjectMedia(file, bytes);
    send('open', { name: file.name, bytes }, [bytes]);
    track(file.name, file);
    await showFile(file);
    applyAppTheme();
  } catch (e) {
    toast({ type: 'error', title: t('Impossible d\'ouvrir le document'), detail: e.message });
    setDoc(t('Document introuvable'));
    pendingOpen = null; setStatus();
  }
}
async function openLocal(f) {
  if (!opens(app, f.name)) return toast({ type: 'error', title: t('Format non pris en charge'), detail: t('{app} n\'ouvre pas les fichiers .{ext}', { app: app.name, ext: extOf(f.name) || '?' }) });
  const bytes = await f.arrayBuffer();
  send('open', { name: f.name, bytes }, [bytes]);
  setDoc(f.name, t('Fichier de l\'ordinateur'));
  applyAppTheme();
}

// ---------- « Ouvrir » de l'application → sélecteur Crafty ----------
// Les deux applications ouvrent leur boîte de fichiers par click() sur un <input type="file"> (vérifié), avec la liste
// des formats dans accept. Sur la fenêtre de l'iframe (même origine, fichiers de l'application intacts), on remplace
// ce click() : le sélecteur Crafty s'ouvre, puis les fichiers choisis sont remis à l'élément comme si l'utilisateur
// les avait pris sur son disque (DataTransfer + événement change). Annuler envoie l'événement cancel.
function installPicker() {
  const w = iframe.contentWindow;
  if (state.guest || !w?.HTMLInputElement) return;
  installInterceptors(w, {
    pickInput: pickForInput,
    pickHandles,
    // Téléchargement capté (application sans pont, ou export de PdfCraft) : traité comme un save de l'application.
    saveFile: async (name, blob) => { log('info', `téléchargement capté : ${name} (${blob.size} octets)`, 'out');
      // Pendant un enregistrement par l'API, l'application télécharge aussi le fichier (EffectCraft, vérifié) : déjà pris.
      if (apiSaving) return log('info', 'téléchargement ignoré : enregistrement par l\'API en cours', 'out');
      // Copie dans le royaume de la page : un ArrayBuffer de l'iframe échoue aux tests instanceof d'ici.
      onSave({ name, bytes: new Uint8Array(await blob.arrayBuffer()).slice().buffer, saveAs: false, captured: true }); },
    saveLost: (name) => toast({ type: 'error', title: t('Enregistrement non capté'), detail: t('{name} : le fichier n\'a pas pu être récupéré.', { name }) }),
  });
}
// showOpenFilePicker (FilmCraft…) : mêmes fichiers Crafty, rendus sous forme de « poignées ».
async function pickHandles(opts = {}) {
  const w = iframe.contentWindow;
  if (autoPick) { // réouverture par Ctrl+O simulé (SolidCraft : Ctrl+O passe par showOpenFilePicker, vérifié)
    const f = autoPick; autoPick = null;
    const buf = await (await api(`/api/files/${f.id}/content`, { raw: true })).arrayBuffer();
    return [new w.File([buf], f.name, { lastModified: f.updatedAt })];
  }
  const exts = [...new Set((opts.types || []).flatMap((t) => Object.values(t.accept || {}).flat())
    .map((e) => String(e).replace(/^./, '').toLowerCase()).filter((e) => /^[a-z0-9]+$/.test(e)))];
  log('info', `showOpenFilePicker de l'application : ${exts.join(',') || '(tous)'} multiple=${!!opts.multiple}`, 'out');
  state.picks++;
  const files = await pickFiles({ title: t('Ouvrir'), exts, multiple: !!opts.multiple, folderId: state.folderId, appName: app.name });
  if (!files?.length) return null;
  const out = [];
  for (const f of files) {
    const buf = await (await api(`/api/files/${f.id}/content`, { raw: true })).arrayBuffer();
    out.push(new w.File([buf], f.name, { lastModified: f.updatedAt }));
    track(f.name, f);
  }
  if (files.length === 1 && edits(app, files[0].name)) await showFile(files[0]);
  return out;
}
// Boîte « Ouvrir » (son accept contient le format principal de l'application ; boîte multiple seulement si le registre
// le dit : control.openMultiple, CadCraft) : le champ est annulé et chaque document part par le message `open` du pont,
// comme depuis l'explorateur ; l'application le traite alors comme le fichier de la page (vérifié : DeckCraft considère
// un fichier pris dans son champ comme un nouveau fichier, et Ctrl+S redemandait un nom). Autres boîtes (insérer une
// image, des pages…) : les fichiers sont remis au champ.
let autoPick = null; // fichier à remettre sans afficher le sélecteur (ouverture déclenchée par la page)
async function pickForInput(input) {
  const w = iframe.contentWindow;
  if (autoPick) {
    const f = autoPick; autoPick = null;
    log('info', `réouverture : fichier remis au champ de l'application (${f.name})`, 'out');
    const buf = await (await api(`/api/files/${f.id}/content`, { raw: true })).arrayBuffer();
    // Pas de remise immédiate : une application peut brancher son écouteur `change` juste après click()
    // (SolidCraft ignorait un fichier remis sans délai).
    await new Promise((r) => setTimeout(r, 300));
    const dt = new w.DataTransfer();
    dt.items.add(new w.File([buf], f.name, { lastModified: f.updatedAt }));
    input.files = dt.files;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    return;
  }
  const exts = (input.accept || '').split(',').map((s) => s.trim().replace(/^./, '').toLowerCase()).filter((s) => /^[a-z0-9]+$/.test(s));
  // Sans pont (mode interception), pas de message open : le fichier est toujours remis au champ.
  const isOpen = !intercept() && exts.includes(app.extensions?.[0]) && (!input.multiple || !!app.control?.openMultiple);
  state.picks++;
  log('info', `boîte « Ouvrir » de l'application : accept=${input.accept} multiple=${input.multiple} (${isOpen ? 'ouverture' : 'insertion'})`, 'out');
  const files = await pickFiles({ title: isOpen ? t('Ouvrir') : t('Choisir des fichiers'), exts: [...new Set(exts)], multiple: input.multiple,
    folderId: state.folderId, appName: app.name });
  if (!files?.length || isOpen) input.dispatchEvent(new w.Event('cancel', { bubbles: true }));
  if (!files?.length) return;
  try {
    if (isOpen) {
      for (const f of files) await openStoredFile(f);
      return;
    }
    const dt = new w.DataTransfer();
    for (const f of files) {
      const buf = await (await api(`/api/files/${f.id}/content`, { raw: true })).arrayBuffer();
      dt.items.add(new w.File([buf], f.name, { lastModified: f.updatedAt }));
      track(f.name, f);
    }
    input.files = dt.files;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    if (intercept() && files.length === 1 && edits(app, files[0].name)) { state.maybeDirty = false; await showFile(files[0]); }
  } catch (e) {
    toast({ type: 'error', title: t('Impossible de transmettre le fichier'), detail: e.message });
    if (!isOpen) input.dispatchEvent(new w.Event('cancel', { bubbles: true }));
  }
}

// ---------- Enregistrement ----------
async function listFolder(folderId) {
  return api(`/api/fs?folder=${encodeURIComponent(folderId || 'root')}`);
}
// « Enregistrer sous » : le nom est demandé ici (les applications ne le demandent pas dans le navigateur).
function saveAsDialog(suggested) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value: suggested, required: true, maxlength: 255, spellcheck: false });
    const errEl = h('div', { class: 'error-text', role: 'alert' });
    const where = h('div', { class: 'mut' }, t('Dans : …'));
    listFolder(state.folderId).then((d) => { where.textContent = t('Dans : {path}', { path: (d.storage ? [] : [t('Mes fichiers')]).concat(d.path.map((p) => p.name)).join(' › ') }); }).catch(() => {});
    const dlg = dialog({ title: t('Enregistrer sous'),
      body: h('div', { class: 'form' }, h('label', { class: 'field' }, t('Nom du fichier'), input), where, errEl),
      actions: [h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, t('Enregistrer'))],
      onClose: (v) => resolve(v === 'ok' ? dlg.result : null) });
    dlg.querySelector('form').addEventListener('submit', async (e) => {
      if (e.submitter?.value !== 'ok') return;
      e.preventDefault();
      const name = input.value.trim();
      const msg = validName(name);
      if (msg) { errEl.textContent = msg; return; }
      if (extOf(name) !== extOf(suggested)) { errEl.textContent = t('Gardez l\'extension .{ext} : c\'est le format produit par l\'application.', { ext: extOf(suggested) }); return; }
      let replace = false;
      try {
        const d = await listFolder(state.folderId);
        const existing = d.files.find((f) => f.name.toLowerCase() === name.toLowerCase());
        if (existing && existing.id !== state.file?.id) {
          replace = await confirmDialog({ title: t('Remplacer le fichier ?'), message: t('« {name} » existe déjà ici. Le remplacer en créera une nouvelle version (l\'ancienne reste dans l\'historique).', { name: existing.name }), confirm: t('Remplacer') });
          if (!replace) return;
        }
      } catch {}
      dlg.result = { name, replace };
      dlg.close('ok');
    });
    input.focus();
    const dot = suggested.lastIndexOf('.');
    if (dot > 0) input.setSelectionRange(0, dot); else input.select();
  });
}
// Un export ne remplace pas en silence un fichier du même nom : on demande (Remplacer = nouvelle version).
function conflictDialog(name) {
  return new Promise((resolve) => dialog({ title: t('Ce fichier existe déjà'),
    body: h('p', {}, t('« {name} » existe déjà dans ce dossier. Le remplacer en crée une nouvelle version (l\'ancienne reste dans l\'historique).', { name })),
    actions: [h('button', { class: 'btn', value: 'cancel' }, t('Annuler')), h('button', { class: 'btn', value: 'keep' }, t('Garder les deux')),
      h('button', { class: 'btn primary', value: 'replace', autofocus: true }, t('Remplacer'))],
    onClose: (v) => resolve(v || 'cancel') }));
}
// Où vont les octets d'un `save` :
// - format que l'application n'édite pas (PDF ou PNG depuis WordCraft) → export, à côté du document ;
// - Enregistrer sous → nom demandé, nouveau fichier qui devient le document ;
// - document connu (ouvert depuis Crafty, ou déjà enregistré) → nouvelle version de son fichier ;
// - document inconnu (nouveau, ou ouvert depuis l'ordinateur) → nom demandé. Pendant une sauvegarde automatique, on
//   ne surgit pas avec une boîte de dialogue : on le signale (« Enregistrer… »).
async function resolveTarget(msg, { auto = false } = {}) {
  if (!edits(app, msg.name)) {
    const folderId = state.folderId;
    let replace = false;
    try {
      const d = await listFolder(folderId);
      if (d.files.some((f) => f.name.toLowerCase() === msg.name.toLowerCase())) {
        const c = await conflictDialog(msg.name);
        if (c === 'cancel') return { cancel: true };
        replace = c === 'replace';
      }
    } catch {}
    return { kind: 'post', folderId, name: msg.name, replace, adopt: false, exported: true };
  }
  const known = state.docs[msg.name];
  if (known && !msg.saveAs) return { kind: 'put', fileId: known.id, name: known.name, doc: known, auto };
  if (auto) return { defer: true };
  const r = await saveAsDialog(msg.name);
  return r ? { kind: 'post', folderId: state.folderId, name: r.name, replace: r.replace, adopt: true } : null;
}
async function store(target, bytes) {
  if (debug && $('simFail').checked) throw new Error(t('échec simulé (débogage)'));
  const headers = { 'X-App': slug };
  if (target.auto) headers['X-Autosave'] = '1';
  // Stockage externe : version connue envoyée, le serveur refuse si le fichier a changé là-bas entre-temps.
  if (target.kind === 'put' && target.doc?.external && target.doc.versionId && !target.force) headers['X-Base-Version'] = target.doc.versionId;
  if (target.kind === 'put') return api(`/api/files/${target.fileId}/content`, { method: 'PUT', body: bytes, headers });
  headers['X-File-Name'] = encodeURIComponent(target.name);
  return api(`/api/files?folder=${encodeURIComponent(target.folderId || 'root')}${target.replace ? '&replace=1' : ''}`, { method: 'POST', body: bytes, headers });
}
async function saveTo(target, bytes, msg) {
  state.saving = true; setStatus();
  const entry = { name: msg.name, size: bytes.byteLength, id: msg.id, saveAs: msg.saveAs, target: target.kind, auto: !!target.auto };
  state.saves.push(entry);
  try {
    const file = await store(target, bytes);
    entry.status = 'ok'; entry.fileId = file.id;
    for (const k of Object.keys(state.docs)) if (state.docs[k].id === file.id) state.docs[k] = { ...state.docs[k], ...file };
    log('info', `stocké : ${file.name} (${file.versions} version(s))`, 'out');
    if (!target.auto) scheduleThumb(3000);
    dataSync?.flush();
    state.unsaved = null;
    if (!target.exported) { state.lastSavedAt = Date.now(); state.lastSaveAuto = !!target.auto; state.maybeDirty = false; }
    if (target.auto) state.autosaves++;
    if (target.adopt) track(msg.name, file);
    if (!target.exported && file.id !== state.file?.id) await showFile(file);
    if (target.exported) toast({ title: t('Exporté : {name}', { name: file.name }), detail: t('Enregistré à côté du document dans vos fichiers.') });
    if (msg.id !== undefined && msg.id !== null) send('saved', { id: msg.id });
  } catch (e) {
    entry.status = 'error'; entry.error = e.message;
    log('info', `échec du stockage : ${e.message}`, 'err');
    state.unsaved = e.status === 409 && e.data?.conflict
      ? { name: target.name, error: t('le fichier a changé sur le stockage externe depuis son ouverture'), retryLabel: t('Remplacer quand même'), retry: () => saveTo({ ...target, force: true }, bytes, msg) }
      : { name: target.name, error: e.message, retry: () => saveTo(target, bytes, msg) };
  } finally {
    state.saving = false;
    showUnsaved();
  }
}
async function onSave(msg) {
  if (!(msg.bytes instanceof ArrayBuffer)) return log('info', 'save sans octets ignoré', 'err');
  if (state.guest) {
    const url = URL.createObjectURL(new Blob([msg.bytes]));
    const a = h('a', { href: url, download: msg.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    toast({ title: t('Téléchargé : {name}', { name: msg.name }), detail: t('Mode invité : le fichier est dans vos téléchargements.') });
    return;
  }
  // Un save qui arrive juste après notre commande d'enregistrement est la sauvegarde automatique.
  const auto = !!autoPending && Date.now() - autoPending < 15_000 && !msg.saveAs;
  autoPending = 0;
  const target = await resolveTarget(msg, { auto });
  if (target?.cancel) return toast({ title: t('Export annulé'), detail: msg.name });
  if (!target || target.defer) {
    // Nom refusé, ou document jamais enregistré pendant une sauvegarde automatique : l'application se croit
    // enregistrée, on le signale et on propose d'enregistrer.
    state.unsaved = { name: msg.name, error: target?.defer ? t('ce document n\'est pas encore dans vos fichiers') : t('enregistrement annulé'),
      retryLabel: t('Enregistrer…'), retry: () => onSave({ ...msg, bytes: msg.bytes.slice(0) }) };
    showUnsaved();
    return;
  }
  await saveTo(target, msg.bytes, msg);
}
async function onHandoff(msg) {
  // Jamais observé en phase 0 ; prévu : ranger le fichier à côté du document et proposer de l'ouvrir.
  const bytes = msg.bytes ?? (msg.file ? await msg.file.arrayBuffer() : null);
  if (!bytes || state.guest) return toast({ type: 'error', title: t('Fichier transmis non pris en charge'), detail: msg.name });
  try {
    const f = await store({ kind: 'post', folderId: state.folderId, name: msg.name, replace: false }, bytes);
    const target = me.apps.find((a) => edits(a, f.name));
    toast({ title: t('« {name} » enregistré dans vos fichiers', { name: f.name }), detail: target ? t('Il s\'ouvre avec {app}.', { app: target.name }) : null, timeout: 10000,
      actions: target ? [{ label: t('Ouvrir dans {app}', { app: target.name }), onClick: () => window.open(`/host.html?app=${target.slug}&file=${f.id}`, '_blank', 'noopener') }] : [] });
    if (target) send('handoff-done', { name: msg.name, app: target.slug });
  } catch (e) { toast({ type: 'error', title: t('Impossible d\'enregistrer le fichier transmis'), detail: e.message }); }
}

// ---------- Messages de l'application ----------
let pendingOpen = null;
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== iframe.contentWindow) return;
  const msg = event.data;
  if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith(`${slug}:`)) return;
  log('in', msg);
  const kind = msg.type.slice(slug.length + 1);
  if (kind === 'ready') {
    state.ready = { ...msg };
    send('host', { version: '1', handoff: !state.guest });
    onAppReady();
  } else if (kind === 'dirty') {
    state.dirty = !!msg.dirty; setStatus();
    if (state.dirty) { scheduleAutosave(); if (!state.themeApplied) applyAppTheme(); } else clearTimeout(autosaveTimer);
  } else if (kind === 'save') {
    onSave(msg);
  } else if (kind === 'failed') {
    state.failed.push({ ...msg });
    $('loading').hidden = true;
    toast({ type: 'error', title: t('{app} signale une erreur', { app: app.name }), detail: String(msg.error ?? '') });
  } else if (kind === 'handoff') {
    onHandoff(msg);
  }
});

// Démarrage commun : pont (message ready) ou interception (chargement de l'iframe, canvas présent).
function onAppReady() {
  state.readyMs = Math.round(performance.now() - t0);
  $('loading').hidden = true;
  installPicker();
  if (pendingOpen) (intercept() ? openByDrop(pendingOpen) : openStoredFile(pendingOpen));
  watchInput();
  // Dernière activité dans l'application (miniatures : jamais pendant qu'on s'en sert).
  try { for (const t of ['keydown', 'pointerdown', 'wheel']) iframe.contentDocument.addEventListener(t, () => { state.lastInput = Date.now(); }, { capture: true, passive: true }); } catch {}
  waitControl();
  applyAppTheme();
}
// Mode interception : l'application n'a pas de pont. Prête quand son wasm est initialisé : window.wasmBindings (pages
// générées par trunk, vérifié sur six) ou son API window.<app> (EffectCraft), puis un court délai pour la première
// image. Au-delà de 90 s (SolidCraft : wasm de 167 Mo, plus de 25 s au premier chargement), prête dès que son canvas est là ; abandon après 3 min.
const intercept = () => app?.mode === 'intercept';
async function waitInterceptReady() {
  for (let i = 0; i < 1800; i++) { // 3 min : premier chargement sur un réseau lent
    const w = iframe.contentWindow, d = iframe.contentDocument;
    // API : request() (EffectCraft) ou command() (LightCraft : posée une fois le wasm initialisé, vérifié).
    const started = w && (w.wasmBindings || typeof w[slug]?.request === 'function' || typeof w[slug]?.command === 'function');
    if (started || (i > 900 && d?.querySelector('canvas'))) {
      await new Promise((r) => setTimeout(r, 2000));
      state.ready = { mode: 'intercept', signal: started ? 'wasm' : 'canvas' };
      return onAppReady();
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  state.failed.push({ error: 'application non démarrée en 3 min' });
  $('loadingText').textContent = t('{app} ne démarre pas.', { app: app.name });
}
// Ouvrir un fichier stocké sans message open : glisser-déposer simulé sur l'application.
async function openByDrop(file) {
  try {
    const w = iframe.contentWindow;
    const buf = await (await api(`/api/files/${encodeURIComponent(file.id)}/content`, { raw: true })).arrayBuffer();
    if (typeof app.control?.open === 'object') {
      // Réouverture par l'API de l'application (VectorCraft : document.open {name, dataBase64}, vérifié).
      const a = w[slug];
      if (typeof a?.execute !== 'function') throw new Error(t("l'API de l'application n'est pas disponible"));
      // EffectCraft : son système de fichiers en mémoire reçoit le fichier par addFile(url, nom), puis file.open {path}.
      const c = app.control.open, vars = { '{name}': file.name };
      if (JSON.stringify(c.params || {}).includes('{base64}')) vars['{base64}'] = toB64(buf);
      if (c.fetch) vars['{path}'] = await a[c.fetch](`/api/files/${encodeURIComponent(file.id)}/content`, file.name);
      await apiCall(a, c, vars);
      apiPath = vars['{path}'] || null;
    } else if (app.control?.open === 'keys') {
      // Ctrl+O simulé : l'application ouvre sa boîte, pickForInput y remet ce fichier. L'application ne prend les
      // touches qu'une fois son interface prête et son canvas focalisé (vérifié) : on réessaie toutes les 2 s, 30 s au plus.
      // Sans geste de l'utilisateur, la bibliothèque rfd n'appelle pas click() : elle affiche sa fenêtre HTML de repli
      // (#rfd-overlay : champ fichier, Ok, Cancel ; vérifié avec TextureCraft). On y remet le fichier et on valide.
      autoPick = file;
      const viaOverlay = async () => {
        const ov = w.document.getElementById('rfd-overlay');
        const input = ov?.querySelector('input[type=file]');
        if (!input) return false;
        autoPick = null;
        const dt = new w.DataTransfer();
        dt.items.add(new w.File([buf], file.name, { lastModified: file.updatedAt }));
        input.files = dt.files;
        input.dispatchEvent(new w.Event('change', { bubbles: true }));
        log('info', `réouverture : fenêtre de repli de l'application remplie (${file.name})`, 'out');
        [...ov.querySelectorAll('button')].find((b) => /^ok$/i.test(b.textContent.trim()))?.click();
        return true;
      };
      // Une application occupée (TextureCraft calcule ses textures au démarrage) met les touches en attente et les traite
      // toutes d'un coup (vérifié : six fenêtres empilées) : chaque essai attend que ses images s'enchaînent de nouveau.
      const fluid = () => new Promise((r) => {
        let n = 0; const t0 = performance.now();
        const f = () => (++n >= 10 ? r(performance.now() - t0 < 1500) : w.requestAnimationFrame(f)); // ≥ 7 images/s
        w.requestAnimationFrame(f);
      });
      const until = Date.now() + 120_000;
      for (let i = 0; i < 6 && autoPick === file && Date.now() < until; i++) {
        while (Date.now() < until && !(await fluid())) await new Promise((r) => setTimeout(r, 250));
        if (await viaOverlay()) break;
        log('info', `réouverture : Ctrl+O simulé (essai ${i + 1})`, 'out');
        const target = w.document.querySelector('canvas') || w.document.body;
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '0');
        target.focus?.();
        for (const type of ['keydown', 'keyup']) {
          target.dispatchEvent(new w.KeyboardEvent(type, { key: 'o', code: 'KeyO', keyCode: 79, which: 79, ctrlKey: true, bubbles: true, cancelable: true }));
        }
        for (let t = 0; t < 50 && autoPick === file; t++) { // 5 s
          if (await viaOverlay()) break;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      if (autoPick === file) { autoPick = null; toast({ type: 'error', title: t("Impossible d'ouvrir le document"), detail: t('{app} n\'a pas ouvert sa boîte Ouvrir.', { app: app.name }) }); return; }
    } else dropFile(w, new w.File([buf], file.name, { lastModified: file.updatedAt }));
    track(file.name, file);
    state.maybeDirty = false;
    state.reopened = file.id;
    await showFile(file);
  } catch (e) { toast({ type: 'error', title: t("Impossible d'ouvrir le document"), detail: e.message }); }
}
// ---------- Assistant IA : pilotage et enregistrement ----------
const agentApi = () => { const a = iframe.contentWindow?.[slug]; return !!state.ready && typeof a?.commands === 'function' && typeof a?.execute === 'function'; };
// Enregistrer pour l'assistant : commande de l'application (pont), API (control.saveData), sinon Ctrl+S simulé.
// Attend l'issue jusqu'à 20 s ; un nouveau document attend son nom dans la boîte « Enregistrer sous ».
async function agentSave() {
  if (state.guest) throw new Error(t("mode invité : rien n'est conservé"));
  if (!state.ready) throw new Error(t("l'application n'est pas encore prête"));
  const n = state.saves.length, a = iframe.contentWindow?.[slug];
  if (intercept() && app.control?.saveData) saveByApi();
  else if (!intercept() && typeof a?.execute === 'function') await saveCall(a);
  else {
    const w = iframe.contentWindow, target = w.document.querySelector('canvas') || w.document.body;
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '0');
    target.focus?.();
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(new w.KeyboardEvent(type, { key: 's', code: 'KeyS', keyCode: 83, which: 83, ctrlKey: true, bubbles: true, cancelable: true }));
  }
  for (let i = 0; i < 100 && !(state.saves.length > n && state.saves.at(-1).status); i++) await new Promise((r) => setTimeout(r, 200));
  if (state.saves.length === n) return { pending: true, note: document.querySelector('dialog[open]') ? "l'utilisateur doit choisir un nom dans la boîte « Enregistrer sous »" : 'enregistrement demandé, pas encore reçu' };
  const last = state.saves.at(-1);
  return { status: last.status, name: state.file?.name || last.name, error: last.error };
}
// Ctrl+S tenu par Crafty (control.saveData, VectorCraft) : l'application sérialise le document par son API, sans sa boîte
// « Enregistrer sous » (son document rouvert n'a pas de chemin dans un navigateur : chaque Ctrl+S la rouvrait, vérifié),
// et l'enregistrement va au fichier Crafty ouvert. Ctrl+Maj+S reste à l'application (capté comme téléchargement).
let apiSaving = false; // vrai pendant saveByApi (téléchargements de l'application ignorés)
let apiPath = null; // chemin du document dans le système de fichiers en mémoire de l'application (EffectCraft)
async function saveByApi() {
  const c = app.control.saveData, a = iframe.contentWindow?.[slug];
  if (typeof a?.execute !== 'function') return;
  try {
    let name = docName();
    if (!name && c.title) name = (await apiCall(a, c.title, {}).catch(() => null))?.[c.title.field || 'title']; // nouveau document : son titre
    name = String(name || 'document').replace(/[\\/:*?"<>|]/g, '_');
    if (!/\.[a-z0-9]+$/i.test(name)) name = `${name}.${app.extensions?.[0]}`;
    const path = apiPath || `/${name}`;
    apiSaving = true;
    const r = await apiCall(a, c, { '{name}': name, '{path}': path }).finally(() => setTimeout(() => { apiSaving = false; }, 1500));
    let bytes;
    if (c.read) { // l'application écrit dans son système de fichiers : on relit le fichier (copie dans ce contexte-ci)
      apiPath = r?.path || path;
      bytes = new Uint8Array(await a[c.read](apiPath)).buffer;
    } else {
      const b64 = r?.[c.field || 'dataBase64'];
      if (typeof b64 !== 'string') throw new Error(r?.pending ? t('l\'application attend : {what}', { what: r.pending }) : t('pas de contenu rendu'));
      bytes = fromB64(b64);
    }
    log('info', `enregistrement par l'API : ${name} (${bytes.byteLength} octets)`, 'out');
    await onSave({ name, bytes, saveAs: false, captured: true });
  } catch (e) { toast({ type: 'error', title: t("Impossible d'enregistrer"), detail: e?.message ?? String(e) }); }
}
// Sans pont, l'état « modifié » est inconnu : une frappe ou un clic dans l'application depuis le dernier enregistrement
// est compté comme une modification possible (avertissement avant de quitter).
function watchInput() {
  if (!intercept() || state.guest || !app.extensions?.length) return; // sans format édité (Craft Anything) : rien à enregistrer
  const d = iframe.contentDocument;
  if (app.control?.saveData) {
    iframe.contentWindow.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !/^[sS]$/.test(e.key)) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (e.type === 'keydown' && !e.repeat) saveByApi();
    }, true);
    for (const t of ['keyup', 'keypress']) iframe.contentWindow.addEventListener(t, (e) => {
      if ((e.ctrlKey || e.metaKey) && /^[sS]$/.test(e.key)) e.stopImmediatePropagation();
    }, true);
  }
  const mark = (e) => {
    if (e.type === 'keydown' && (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta' || ((e.ctrlKey || e.metaKey) && /^[sS]$/.test(e.key)))) return;
    if (!state.maybeDirty) { state.maybeDirty = true; setStatus(); }
  };
  d.addEventListener('keydown', mark, true);
  d.addEventListener('pointerdown', mark, true);
}

// ---------- Thème de l'application ----------
// Elle suit le thème du système, pas celui de la page (color-scheme de l'iframe ignoré, vérifié). On lui applique le
// choix du compte avec sa propre commande via window.<app> (?control, décision du 14/11/2026). WordCraft refuse
// tant qu'aucun document n'est ouvert : quelques essais courts, puis on réessaie à l'ouverture d'un document ou à la
// prochaine modification (pas de boucle de fond). Commandes par application dans apps.json (control.theme) ; une
// application sans « system » (DeckCraft) reçoit clair ou sombre selon le système.
function themeCommand() {
  const t = app.control?.theme;
  if (!t) return null;
  const choice = window.craftTheme.get();
  const resolved = choice === 'system' && !t.system ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : choice;
  return t[resolved] || null;
}
let themeRun = 0;
async function applyAppTheme() {
  const cmd = themeCommand();
  if (!cmd || !state.ready) return;
  const run = ++themeRun;
  for (let i = 0; i < 5 && run === themeRun; i++) {
    const a = iframe.contentWindow?.[slug];
    if (typeof a?.execute === 'function') {
      try {
        await a.execute(...cmd);
        state.themeApplied = true;
        log('info', `thème de l'application : ${window.craftTheme.get()}`, 'out');
        return;
      } catch (e) { log('info', `thème de l'application refusé : ${e?.message ?? e}`, 'err'); }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
addEventListener('craft-theme-change', () => { state.themeApplied = false; applyAppTheme(); });

// ---------- Sauvegarde automatique ----------
// Sur dirty:true, après le délai réglé par l'admin (me.autosave, en secondes), la commande d'enregistrement de
// l'application (apps.json control.save : file.save, qsave pour CadCraft) : l'application
// envoie un save sans boîte de dialogue (vérifié en phase 0). Seulement si un document de l'onglet est déjà stocké.
// Un onglet masqué ne répond pas : on relance au retour au premier plan.
// control.save (apps.json) : un id de commande (execute), { command, params } ou { request, params } ; dans params,
// « {name} » devient le nom du document actif dans l'application. Vérifié : FigCraft refuse file.save sur un document
// ouvert par la page (ui.key Ctrl+S à la place) ; CadCraft refuse qsave sans path (qsave {path: nom}).
// Paramètres de commande du registre : « {name} » (nom du document), « {base64} » (contenu du fichier).
function ctlParams(params, vars) {
  const walk = (v) => typeof v === 'string' ? (v in vars ? vars[v] : v.replaceAll('{name}', vars['{name}'] ?? ''))
    : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  return walk(params || {});
}
const toB64 = (buf) => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const fromB64 = (b64) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
const docName = () => Object.keys(state.docs).find((k) => state.docs[k].id === state.file?.id) || state.file?.name || '';
const apiCall = (a, c, vars) => (c.request ? a.request(c.request, ctlParams(c.params, vars)) : a.execute(c.command, ctlParams(c.params, vars)));

function saveCall(a) {
  const save = app.control?.save || 'file.save';
  if (typeof save === 'string') return a.execute(save);
  const name = Object.keys(state.docs).find((k) => state.docs[k].id === state.file?.id) || state.file?.name || '';
  const params = JSON.parse(JSON.stringify(save.params || {}).replaceAll('{name}', name.replace(/["\\]/g, '')));
  return save.request ? a.request(save.request, params) : a.execute(save.command, params);
}
let autosaveTimer = null, autoPending = 0, autoFailures = 0;
function scheduleAutosave(delay = (me?.autosave ?? 0) * 1000) {
  clearTimeout(autosaveTimer);
  if (!delay || state.guest || !Object.keys(state.docs).length) return;
  autosaveTimer = setTimeout(runAutosave, delay * 4 ** Math.min(autoFailures, 3)); // ralenti après un échec
}
async function runAutosave() {
  if (!state.dirty || state.saving || document.querySelector('dialog[open]')) return state.dirty && scheduleAutosave();
  if (document.visibilityState === 'hidden') return; // relancé par visibilitychange
  const a = iframe.contentWindow?.[slug];
  if (typeof a?.execute !== 'function') return;
  autoPending = Date.now();
  log('info', 'sauvegarde automatique', 'out');
  try {
    await saveCall(a);
    autoFailures = 0;
  } catch (e) {
    autoPending = 0;
    autoFailures++;
    log('info', `sauvegarde automatique : ${e?.message ?? e}`, 'err');
    if (autoFailures <= 3) scheduleAutosave();
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.dirty) scheduleAutosave(3000); });

async function waitControl() {
  for (let i = 0; i < 200; i++) {
    if (typeof iframe.contentWindow[slug]?.request === 'function') { state.control = true; return; }
    await new Promise((r) => setTimeout(r, 50));
  }
  state.control = false;
}
addEventListener('beforeunload', (e) => { if (state.dirty || state.unsaved || state.maybeDirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------- Démarrage ----------
let t0 = performance.now();
async function main() {
  translateDom();
  initBar();
  me = await api('/api/me');
  syncTheme(me);
  state.guest = !!me.guest;
  $('back').append(icon('back'));
  $('account').replaceWith(accountButton(me));
  app = me.apps.find((a) => a.slug === slug);
  if (!app) {
    $('loading').replaceChildren(h('p', {}, t('Cette application n\'est pas disponible pour votre compte.')), h('a', { class: 'btn', href: '/' }, t('Retour')));
    setDoc(t('Application indisponible')); app = { name: 'Craft' }; return;
  }
  debug = q.has('debug') && me.user?.role === 'admin';
  $('debug').hidden = !debug;
  $('clearLog').onclick = () => { $('log').textContent = ''; };
  $('appTile').replaceWith(appTile(app));
  $('loadingText').textContent = t('Chargement de {app}…', { app: app.name });
  if (state.folderId) $('back').href = `/?folder=${encodeURIComponent(state.folderId)}`;
  if (state.guest) {
    $('localOpen').hidden = false;
    $('localFile').accept = (app.imports || []).includes('*') ? '' : [...app.extensions, ...(app.imports || [])].map((e) => `.${e}`).join(',');
    $('localFile').onchange = (e) => { const f = e.target.files[0]; if (f) openLocal(f); e.target.value = ''; };
  }
  // Document demandé : vérifié avant de charger l'application (un format qu'elle ne lit pas n'est jamais envoyé).
  if (q.get('file') && !state.guest) {
    setDoc(t('Ouverture…'));
    try { pendingOpen = await api(`/api/files/${encodeURIComponent(q.get('file'))}`); }
    catch (e) {
      $('loading').replaceChildren(h('div', { class: 'blocked', role: 'alert' }, h('h2', {}, t('Document introuvable')),
        h('p', { class: 'mut' }, e.message), h('div', { class: 'blocked-actions' }, h('a', { class: 'btn', href: '/?folder=root' }, icon('back'), t('Retour à mes fichiers')))));
      setDoc(t('Document introuvable')); return;
    }
    if (!opens(app, pendingOpen.name)) return showBlocked(pendingOpen);
    setDoc(pendingOpen.name, pathText(pendingOpen));
    $('back').href = `/?folder=${pendingOpen.folderId || 'root'}`;
  } else setDoc(t('Nouveau document'));
  setStatus();
  // Réglages de l'application du compte remis dans le navigateur avant son chargement (prefs-sync.js).
  try { prefsSync = await restorePrefs(me, app); } catch (e) { log('info', `réglages non restaurés : ${e.message}`, 'err'); }
  window.craftPrefsFlush = () => prefsSync?.flush();
  // Données de l'application gardées dans le navigateur (app.data) : celles de ce compte (appdata-sync.js).
  window.craftDataFlush = () => dataSync?.flush();
  try { dataSync = await restoreData(me, app, (m) => log('info', m, 'out')); }
  catch (e) { log('info', `données non restaurées : ${e.message}`, 'err'); toast({ type: 'error', title: t("Données de l'application non restaurées"), detail: e.message }); }
  // URL de l'application : ?host=parent, nom de l'auteur pour les commentaires, ?control, drapeaux de rendu.
  // Mode interception : pas de ?host=parent (l'application n'a pas de pont).
  const src = new URLSearchParams(intercept() ? {} : { host: 'parent' });
  if (me.user) src.set('author', me.user.username);
  src.append('control', ''); // window.<app> : thème et sauvegarde automatique
  for (const f of ['webgl', 'cpu']) if (q.has(f)) src.append(f, '');
  t0 = performance.now();
  iframe.src = `/apps/${slug}/?${src.toString().replace(/=(&|$)/g, '$1')}`;
  if (intercept()) waitInterceptReady();
  mountBarTools($('barTools'), app.tools || []); // calculatrice, unités, couleurs (apps.json)
  if (!state.guest) mountAgent({ button: $('agentBtn'), onBusy: (v) => { state.agentBusy = v; }, context: () => ({ page: 'app', app: slug, appName: app.name, document: state.file?.name || null, hasApi: agentApi() }), tools: hostTools({
    slug, appName: app.name, api: () => iframe.contentWindow?.[slug], hasApi: agentApi, docName: () => state.file?.name || '', file: () => state.file,
    status: () => $('statusText').textContent, save: agentSave,
    touched: () => { state.lastInput = Date.now(); if (intercept() && !state.maybeDirty) { state.maybeDirty = true; setStatus(); } },
    renamed: async () => { const f = await api(`/api/files/${state.file.id}`); for (const k of Object.keys(state.docs)) if (state.docs[k].id === f.id) state.docs[k] = f; state.docs[f.name] = f; await showFile(f); },
  }) }).catch(() => {});
  setTimeout(() => { if (!state.ready && !state.failed.length && !state.blocked) $('loadingText').textContent = t('{app} met du temps à démarrer… (premier chargement : environ 15 Mo)', { app: app.name }); }, 15000);
}
main().catch((e) => { if (e.status !== 401) toast({ type: 'error', title: t('Chargement impossible'), detail: e.message }); });
window.hostApi = { send, openStoredFile, get api() { return iframe.contentWindow[slug]; } };
