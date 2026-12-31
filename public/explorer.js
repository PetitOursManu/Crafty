// Accueil (applications, fichiers récents, recherche) et explorateur de fichiers (dossiers, favoris, récents, corbeille ;
// import, glisser-déposer, clic droit, versions).
import {
  api, h, icon, toast, openMenu, menuAt, closeMenus, dialog, confirmDialog, promptDialog, validName,
  appTile, extOf, extColor, formatSize, formatDate, formatDateTime, accountButton, syncTheme,
} from '/ui.js';
import { t, locale, translateDom } from '/i18n.js';
import { mountShell, usageMeter } from '/shell.js';
import { mountAgent } from '/agent.js';
import { explorerTools } from '/explorer-agent.js';
import { trashView, wantThumb, thumbUrl, shareDialog } from '/explorer-more.js';
import { locationsBar, addStorageDialog, storageNotice, listStorages, storageLinks } from '/storages.js';

const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';
// place : vue affichée (« home », « files », « favorites », « recent », « trash ») ; storage : stockage externe du dossier ouvert.
// sel : clés sélectionnées (« d:<id> » dossier, « f:<id> » fichier) ; anchor : point de départ de Maj+clic ;
// checkMode : sélection faite par cases à cocher (la barre d'actions s'affiche dès un élément).
const state = { me: null, apps: [], place: null, category: '', folder: null, path: [], folders: [], files: [], sel: new Set(), anchor: null, checkMode: false,
  view: localStorage.getItem('craft-view') || 'grid', sort: localStorage.getItem('craft-sort') || 'name', filter: '' };

// ---------- Icônes de type ----------
function svg(markup, cls) {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = markup;
  return s;
}
function docIcon(name) {
  const ext = extOf(name).slice(0, 4).toUpperCase();
  const s = svg(`<path class="sheet" d="M8 2h28l14 14v46a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4z"/>
    <path class="fold" d="M36 2v10a4 4 0 0 0 4 4h10"/>
    <path class="lines" d="M13 28h28M13 35h28M13 42h20"/>
    ${ext ? `<rect x="4" y="48" width="${Math.max(24, ext.length * 7 + 10)}" height="14" rx="3" fill="${extColor(extOf(name))}"/>
    <text class="label" x="9" y="58.5"></text>` : ''}`, 'doc');
  s.setAttribute('viewBox', '0 0 54 68');
  const label = s.querySelector('text'); if (label) label.textContent = ext;
  return s;
}
function folderIcon() {
  const s = svg('<path class="back" d="M4 10a4 4 0 0 1 4-4h14l6 6h30a4 4 0 0 1 4 4v4H4z"/><rect class="front" x="4" y="16" width="60" height="38" rx="4"/>', 'folder-ic');
  s.setAttribute('viewBox', '0 0 68 58');
  return s;
}

// ---------- Applications ----------
const appBySlug = (s) => state.apps.find((a) => a.slug === s);
// extensions : formats que l'application édite ; imports : formats qu'elle sait seulement ouvrir (conversion).
const appsFor = (name) => state.apps.filter((a) => a.extensions.includes(extOf(name)));
// « * » dans imports : tout fichier (Craft Anything, qui analyse n'importe quel fichier).
const importersFor = (name) => state.apps.filter((a) => ((a.imports || []).includes(extOf(name)) || (a.imports || []).includes('*')) && !a.extensions.includes(extOf(name)));
// Ouvrir = la dernière application utilisée pour ce fichier si elle lit encore ce format, sinon celle qui l'édite.
function defaultApp(file) {
  const last = appBySlug(file.lastApp);
  if (last && (appsFor(file.name).includes(last) || importersFor(file.name).includes(last))) return last;
  return appsFor(file.name)[0] || null;
}
function hostUrl(slug, params) {
  const p = new URLSearchParams({ app: slug, ...params });
  return `/host.html?${p}`;
}
function openFile(file, slug = defaultApp(file)?.slug) {
  if (!slug) return downloadFile(file);
  location.href = hostUrl(slug, { file: file.id });
}
function downloadFile(file, versionId) {
  const a = h('a', { href: `/api/files/${file.id}/content${versionId ? `?version=${versionId}` : ''}`, download: file.name });
  document.body.append(a); a.click(); a.remove();
}
// Genres (apps.json → category), dans l'ordre d'affichage ; une catégorie inconnue ou absente va dans « Autres ».
const APP_CATEGORIES = [
  ['office', () => t('Bureautique')],
  ['image', () => t('Photo et image')],
  ['design', () => t('Design et illustration')],
  ['3d', () => t('3D et CAO')],
  ['media', () => t('Audio et vidéo')],
  ['tools', () => t('Outils')],
];
const categoryOf = (a) => (APP_CATEGORIES.some(([k]) => k === a.category) ? a.category : '');
const categories = () => [...APP_CATEGORIES, ['', () => t('Autres')]].filter(([k]) => state.apps.some((a) => categoryOf(a) === k));
const ALL = 'all';
function renderApps() {
  const text = state.place === 'home' ? fold(state.filter) : '';
  const order = categories().map(([k]) => k);
  const list = state.apps.filter((a) => (text ? fold(a.name).includes(text) || fold(t(a.description)).includes(text) : state.category === ALL || categoryOf(a) === state.category))
    .sort((a, b) => order.indexOf(categoryOf(a)) - order.indexOf(categoryOf(b)));
  // Un seul genre (compte limité à quelques applications) : rien à filtrer.
  $('catBtn').hidden = !!text || order.length < 2;
  $('catBtn').replaceChildren(h('span', {}, state.category === ALL ? t('Toutes les catégories') : categories().find(([k]) => k === state.category)[1]()), icon('chevronDown'));
  $('appsSection').hidden = !!text && !list.length;
  $('apps').replaceChildren(...(state.apps.length ? list.map((a) => h('li', {},
    h('a', { class: 'app-card', href: hostUrl(a.slug, state.me.guest ? {} : { folder: '' }), title: t(a.description) }, appTile(a), h('span', { class: 'name' }, a.name))))
    : [h('li', { class: 'mut' }, t('Aucune application ne vous est attribuée. Contactez l\'administrateur.'))]));
}
function categoryMenu() {
  const pick = (k) => () => { state.category = k; renderApps(); };
  const item = (k, label) => ({ label, icon: state.category === k ? 'check' : h('span', { class: 'i' }), onClick: pick(k) });
  openMenu([item(ALL, t('Toutes les catégories')), { separator: true }, ...categories().map(([k, label]) => item(k, label()))], menuAt($('catBtn')));
}
// Texte comparé sans casse ni accents (comme /api/search).
const fold = (x) => String(x ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// ---------- Accueil : fichiers récents et recherche ----------
const HOME_RECENTS = 5;
function fileRow(kind, x, { sub = null, when = '', slug } = {}) {
  const isFile = kind === 'f';
  const row = h('button', { type: 'button', class: 'file-row', title: x.name, onclick: () => (isFile ? openFile(x, slug) : openFolder(x.id, { push: true })) },
    h('span', { class: 'thumb' }, isFile && x.thumb ? h('img', { src: thumbUrl(x), alt: '', loading: 'lazy' }) : isFile ? docIcon(x.name) : folderIcon()),
    h('span', { class: 'main' }, h('span', { class: 'name' }, x.name), sub ? h('span', { class: 'sub' }, sub) : null),
    h('span', { class: 'when' }, when));
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); showItemMenu(kind, x, { x: e.clientX, y: e.clientY }); });
  return h('li', {}, row);
}
// Application du dernier usage, si le compte y a encore droit.
const lastSlug = (x) => (appBySlug(x.openedWith) ? x.openedWith : undefined);
function renderRecents() {
  const list = state.recents.slice(0, HOME_RECENTS);
  $('recents').hidden = !!state.filter || !list.length;
  $('recentList').replaceChildren(...list.map((x) => fileRow('f', x, { when: formatDate(x.openedAt), slug: lastSlug(x) })));
}
let searchTimer = null, searchSeq = 0;
function homeSearch() {
  const text = state.filter, my = ++searchSeq;
  clearTimeout(searchTimer);
  renderApps();
  renderRecents();
  if (!text || state.me.guest) { $('results').hidden = true; return; }
  searchTimer = setTimeout(async () => {
    let d;
    try { d = await api(`/api/search?q=${encodeURIComponent(text)}`); } catch (e) { fail(t('Recherche impossible'))(e); return; }
    if (my !== searchSeq || state.place !== 'home') return; // une frappe plus récente, ou une autre vue
    const where = (x) => [t('Mes fichiers'), ...x.in].join(' › ');
    const rows = [...d.folders.map((x) => fileRow('d', x, { sub: where(x) })), ...d.files.map((x) => fileRow('f', x, { sub: where(x), when: formatDate(x.updatedAt) }))];
    $('resultList').replaceChildren(...(rows.length ? rows : [h('li', { class: 'none' }, t('Aucun fichier ni dossier ne contient « {text} ».', { text }))]));
    $('results').hidden = false;
  }, 180);
}
async function showHome({ push = false } = {}) {
  const my = enterPlace('home', '/', push);
  renderApps();
  if (state.me.guest) return;
  const [quick, root] = await Promise.all([api(`/api/quick?limit=${HOME_RECENTS}`), api('/api/fs?folder=root')]);
  if (my !== navSeq) return;
  state.recents = quick.recents;
  state.trash = root.trash;
  renderSide(root.usage);
  renderRecents();
  if (state.filter) homeSearch();
}

// ---------- Navigation entre les vues ----------
// Chaque vue a son adresse : / · /?folder=<id ou root> · /?favorites=1 · /?recent=1 · /?trash=1.
let trash = null, navSeq = 0;
// Passe à une vue : adresse, barre latérale, recherche. Renvoie un numéro : une réponse arrivée après un autre changement
// de vue est ignorée. Une vue déjà affichée (rechargement après une action) garde sa recherche et sa sélection.
function enterPlace(place, url, push) {
  const same = state.url === url;
  if (push && !same) history.pushState(null, '', url); else if (location.pathname + location.search !== url) history.replaceState(null, '', url);
  state.url = url;
  if (!same) {
    $('search').value = state.filter = '';
    state.sel = new Set(); state.anchor = null; state.checkMode = false;
    if (push) scrollTo(0, 0);
  }
  state.place = place;
  if (place !== 'files') Object.assign(state, { storage: null, folder: null, path: [] });
  if (place === 'home') { document.title = `${t('Accueil')} · Crafty`; Object.assign(state, { folders: [], files: [] }); $('items').replaceChildren(); paintSelection(); }
  $('homeView').hidden = place !== 'home';
  $('filesSection').hidden = place === 'home';
  $('filesSection').dataset.place = place;
  $('searchBox').hidden = place === 'trash';
  $('search').placeholder = place === 'home' ? t('Rechercher…') : place === 'files' ? t('Rechercher dans ce dossier') : t('Rechercher dans cette liste');
  markNav();
  return ++navSeq;
}
// Affiche la vue que désigne l'adresse (arrivée sur la page, boutons Précédent et Suivant).
function route() {
  const qs = new URLSearchParams(location.search);
  if (qs.has('trash')) return showTrash();
  if (qs.has('favorites')) return showList('favorites');
  if (qs.has('recent')) return showList('recent');
  if (qs.has('folder')) return openFolder(qs.get('folder'));
  return showHome();
}
const places = { home: showHome, files: (o) => openFolder(null, o), favorites: (o) => showList('favorites', o), recent: (o) => showList('recent', o), trash: showTrash };
// Relit la vue affichée après une action.
function reload() { return state.place === 'files' ? openFolder(state.folder?.id ?? null) : places[state.place](); }

async function openFolder(folderId, { push = false } = {}) {
  const id = folderId && folderId !== 'root' ? folderId : null;
  const my = enterPlace('files', `/?folder=${encodeURIComponent(id || 'root')}`, push);
  const data = await api(`/api/fs?folder=${encodeURIComponent(id || 'root')}`);
  if (my !== navSeq) return;
  Object.assign(state, { folder: data.folder, path: data.path, folders: data.folders, files: data.files, storage: data.storage || null });
  if (data.trash) state.trash = data.trash;
  $('newFolder').disabled = $('upload').disabled = !!state.storage?.readOnly;
  $('uploadBtn').classList.toggle('disabled', !!state.storage?.readOnly);
  keepSelection();
  if (state.storage) { storageUsage(state.storage.id); if (!state.navTrash) navTrash(); } else renderSide(data.usage);
  markNav();
  renderCrumbs();
  render();
  document.title = `${data.folder ? data.folder.name : t('Mes fichiers')} · Crafty`;
}
// Favoris et fichiers récents : mêmes éléments, menus et sélection qu'un dossier, venus de tous les dossiers.
async function showList(place, { push = false } = {}) {
  const my = enterPlace(place, place === 'recent' ? '/?recent=1' : '/?favorites=1', push);
  const [quick, root] = await Promise.all([api('/api/quick?limit=50'), api('/api/fs?folder=root')]);
  if (my !== navSeq) return;
  const favs = quick.favorites;
  Object.assign(state, place === 'recent' ? { folders: [], files: quick.recents }
    : { folders: favs.filter((x) => x.type === 'folder'), files: favs.filter((x) => x.type === 'file') });
  state.trash = root.trash;
  keepSelection();
  renderSide(root.usage);
  const title = place === 'recent' ? t('Fichiers récents') : t('Favoris');
  $('crumbs').replaceChildren(h('button', { type: 'button', 'aria-current': 'location' }, title));
  $('h-files').textContent = title;
  render();
  document.title = `${title} · Crafty`;
}
function keepSelection() {
  for (const k of state.sel) if (!findItem(k)) state.sel.delete(k);
  if (state.anchor && !findItem(state.anchor)) state.anchor = null;
}
const findItem = (key) => {
  const [kind, id] = key.split(':');
  return kind === 'd' ? state.folders.find((f) => f.id === id) : state.files.find((f) => f.id === id);
};
// ---------- Barre latérale ----------
function renderSide(usage) {
  if (usage) { $('usage').replaceChildren(...usageMeter(usage)); $('usage').hidden = false; }
  // Un stockage externe n'a pas de corbeille Crafty (state.trash à 0) : le menu garde celle du compte.
  if (!state.storage) state.navTrash = state.trash;
  const tr = state.navTrash || state.trash || { days: 0, count: 0 };
  $('trashBtn').hidden = !tr.days && !tr.count;
  $('trashBtn').querySelector('.count')?.remove();
  if (tr.count) $('trashBtn').append(h('span', { class: 'count' }, String(tr.count)));
}
function markNav() {
  const sid = state.place === 'files' ? state.storage?.id ?? null : null;
  for (const a of document.querySelectorAll('#sidebar .side-link[data-place], #sidebar .side-link[data-storage]')) {
    const on = a.dataset.storage ? a.dataset.storage === String(sid) : sid === null && a.dataset.place === (state.place === 'recent' ? 'home' : state.place);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}
// Jauge d'un stockage externe : son propre espace (s'il le donne), sinon rien.
async function storageUsage(sid) {
  let u = null;
  try { u = await api(`/api/storages/${sid}/usage`); } catch {}
  if (state.storage?.id !== sid) return;
  if (u?.used != null && u.total) renderSide({ used: u.used, quota: u.total }); else $('usage').hidden = true;
}
// Stockages externes du compte, et « Ajouter un stockage » (gestion : Paramètres › Stockages externes).
async function renderStorages() {
  const links = await storageLinks({
    onOpen: (s) => goTo(s.rootId),
    onAdd: () => addStorageDialog({ me: state.me, changed: async () => { await listStorages(true); await renderStorages(); } }),
  });
  $('storageNav').hidden = !links.length;
  $('storageNav').replaceChildren(...links);
  markNav();
}
const goTo = (id) => openFolder(id, { push: true }).catch((e) => toast({ type: 'error', title: t('Emplacement inaccessible'), detail: e.message }));
// Corbeille : à la place du dossier.
async function showTrash({ push = false } = {}) {
  const my = enterPlace('trash', '/?trash=1', push);
  Object.assign(state, { folders: [], files: [] });
  $('crumbs').replaceChildren(h('button', { type: 'button', 'aria-current': 'location' }, t('Corbeille')));
  $('h-files').textContent = t('Corbeille');
  $('listHead').hidden = $('searchAll').hidden = $('lassoHint').hidden = true; // pas de sélection dans la corbeille
  document.title = `${t('Corbeille')} · Crafty`;
  paintSelection();
  await trash.render(() => my === navSeq);
  if (my !== navSeq) return;
  await refreshSide();
}
// Page ouverte directement sur un stockage : la corbeille du compte n'est pas encore connue.
async function navTrash() {
  try { state.navTrash = (await api('/api/fs?folder=root')).trash; renderSide(); } catch {}
}
async function refreshSide() {
  const d = await api('/api/fs?folder=root');
  state.navTrash = d.trash;
  if (!state.storage) state.trash = d.trash;
  renderSide(state.storage ? null : d.usage);
}
function renderCrumbs() {
  const parts = state.storage ? state.path : [{ id: null, name: t('Mes fichiers') }, ...state.path];
  const nav = $('crumbs');
  nav.replaceChildren();
  parts.forEach((p, i) => {
    if (i) nav.append(icon('chevron', 'sep'));
    const b = h('button', { type: 'button', 'aria-current': i === parts.length - 1 ? 'location' : null, onclick: () => openFolder(p.id, { push: true }) }, p.name);
    dropTarget(b, p.id);
    nav.append(b);
  });
  $('h-files').textContent = parts.at(-1)?.name || t('Mes fichiers');
}

// ---------- Rendu des éléments ----------
function sorted(list, isFolder) {
  const by = state.sort, f = fold(state.filter);
  const out = list.filter((x) => !f || fold(x.name).includes(f));
  if (state.place === 'recent') return out; // dernier ouvert d'abord (ordre du serveur)
  out.sort((a, b) => by === 'date' ? b.updatedAt - a.updatedAt : by === 'size' && !isFolder ? b.size - a.size
    : a.name.localeCompare(b.name, locale, { numeric: true, sensitivity: 'base' }));
  return out;
}
function render() {
  if (state.place === 'home') return homeSearch();
  if (state.place === 'trash') return;
  const items = $('items');
  items.className = `items ${state.view}`;
  $('listHead').hidden = state.view !== 'list';
  $('viewGrid').setAttribute('aria-pressed', String(state.view === 'grid'));
  $('viewList').setAttribute('aria-pressed', String(state.view === 'list'));
  const folders = sorted(state.folders, true), files = sorted(state.files, false), n = folders.length + files.length;
  items.replaceChildren(...folders.map((f) => itemEl('d', f)), ...files.map((f) => itemEl('f', f)));
  paintSelection();
  $('listHead').hidden ||= !n;
  let lassoKnown = false;
  try { lassoKnown = !!localStorage.getItem('craft-lasso-known'); } catch {}
  $('lassoHint').hidden = lassoKnown || n < 2;
  const [title, text] = state.filter ? [state.place === 'files' ? t('Aucun résultat dans ce dossier.') : t('Aucun résultat dans cette liste.'), '']
    : state.place === 'favorites' ? [t('Pas encore de favori.'), t('Clic droit sur un fichier ou un dossier, puis « Ajouter aux favoris ».')]
      : state.place === 'recent' ? [t('Aucun fichier récent.'), t('Les fichiers ouverts dans une application apparaîtront ici.')]
        : [t('Ce dossier est vide.'), state.storage?.readOnly ? t('Ce stockage est en lecture seule.') : t('Glissez des fichiers ici, ou utilisez « Importer ».')];
  showEmpty(!n, title, text, !!state.filter && !state.storage);
}
function showEmpty(on, title = '', text = '', everywhere = false) {
  $('empty').hidden = !on;
  $('empty').querySelector('strong').textContent = title;
  $('empty').querySelector('.mut').textContent = text;
  $('searchAll').hidden = !everywhere;
}
function itemEl(kind, x) {
  const key = `${kind}:${x.id}`;
  const isFile = kind === 'f';
  const app = isFile ? defaultApp(x) : null;
  const more = h('button', { type: 'button', class: 'btn icon ghost more', tabindex: -1, 'aria-label': t('Actions pour {name}', { name: x.name }),
    onclick: (e) => { e.stopPropagation(); contextFor(key, kind, x, menuAt(more)); } }, icon('more'));
  // Case à cocher : ajoute ou retire l'élément sans toucher au reste de la sélection.
  const check = h('span', { class: 'check', role: 'checkbox', 'aria-checked': String(state.sel.has(key)), 'aria-label': t('Sélectionner {name}', { name: x.name }),
    title: t('Sélectionner'), onclick: (e) => { e.stopPropagation(); state.checkMode = true; toggle(key); el.focus({ preventScroll: true }); } }, icon('check'));
  check.addEventListener('dblclick', (e) => e.stopPropagation());
  const el = h('div', { class: 'item', role: 'option', tabindex: 0, 'aria-selected': String(state.sel.has(key)), draggable: 'true',
    dataset: { key }, title: isFile ? `${x.name}\n${t('{size} · modifié {date}', { size: formatSize(x.size), date: formatDateTime(x.updatedAt) })}${app ? `\n${t('Ouvrir avec {app}', { app: app.name })}` : ''}` : x.name },
    check,
    h('div', { class: 'main' }, h('div', { class: `thumb${isFile && x.thumb ? ' has-img' : ''}` }, isFile && x.thumb ? h('img', { src: thumbUrl(x), alt: '', loading: 'lazy', draggable: 'false' }) : isFile ? docIcon(x.name) : folderIcon(),
        x.favorite ? h('span', { class: 'fav', title: t('Favori'), 'aria-label': t('Favori') }, '★') : null),
      h('div', { class: 'name' }, x.name)),
    h('div', { class: 'meta' }, isFile ? `${formatSize(x.size)} · ${formatDate(x.updatedAt)}` : t('Dossier')),
    h('div', { class: 'col date' }, formatDate(x.updatedAt)),
    h('div', { class: 'col' }, isFile ? formatSize(x.size) : '—'),
    more);
  // Grille : pas de .main en ligne
  // Clic : cet élément seul ; Ctrl+clic : ajouter ou retirer ; Maj+clic : plage depuis le dernier élément cliqué.
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey) toggle(key);
    else if (e.shiftKey && state.anchor) selectRange(state.anchor, key, e.ctrlKey || e.metaKey);
    else selectOnly(key);
    el.focus({ preventScroll: true });
  });
  el.addEventListener('dblclick', (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; isFile ? openItem(x) : openFolder(x.id, { push: true }); });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); contextFor(key, kind, x, { x: e.clientX, y: e.clientY }); });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); isFile ? openItem(x) : openFolder(x.id, { push: true }); }
    else if (e.key === 'F2') { e.preventDefault(); rename(kind, x); }
    else if (e.key === 'Delete') { e.preventDefault(); state.sel.size > 1 && state.sel.has(key) ? removeMany(selectedItems()) : remove(kind, x); }
    else if (e.key === ' ') { e.preventDefault(); state.checkMode = true; toggle(key); }
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); contextFor(key, kind, x, menuAt(el)); }
    else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) { e.preventDefault(); moveFocus(el, e.key, e.shiftKey); }
  });
  // Glisser un élément sur un dossier = déplacer (toute la sélection si l'élément en fait partie).
  el.addEventListener('dragstart', (e) => {
    if (!state.sel.has(key)) selectOnly(key);
    const list = selectedItems().map(({ kind: k, x: it }) => ({ kind: k, id: it.id }));
    e.dataTransfer.setData('application/x-craft', JSON.stringify(list));
    e.dataTransfer.effectAllowed = 'move';
    if (list.length > 1) {
      const ghost = h('div', { class: 'drag-count' }, t('{n} éléments', { n: list.length }));
      document.body.append(ghost); e.dataTransfer.setDragImage(ghost, 10, 10); setTimeout(() => ghost.remove());
    }
  });
  if (!isFile) dropTarget(el, x.id);
  // Miniature d'une image, faite quand l'élément devient visible.
  if (isFile && !x.thumb && !x.external) wantThumb(el, x, (v) => { x.thumb = v; const th = el.querySelector('.thumb'); th.classList.add('has-img'); th.firstChild.replaceWith(h('img', { src: thumbUrl(x), alt: '', loading: 'lazy', draggable: 'false' })); });
  return el;
}
// Fichiers récents : rouvert dans l'application de la dernière fois, pas dans celle par défaut.
const openItem = (x) => openFile(x, (state.place === 'recent' && lastSlug(x)) || defaultApp(x)?.slug);
async function toggleFavorite(kind, x) {
  try {
    await api('/api/favorites', { method: 'PUT', body: { type: kind === 'd' ? 'folder' : 'file', id: x.id, on: !x.favorite } });
    x.favorite = !x.favorite;
    if (state.place === 'favorites') await reload(); else render();
  } catch (e) { fail(t('Favori non enregistré'))(e); }
}
function moveFocus(el, key, extend = false) {
  const all = [...$('items').children];
  const i = all.indexOf(el);
  let step = 1;
  if (state.view === 'grid' && (key === 'ArrowDown' || key === 'ArrowUp')) {
    const top = el.offsetTop; step = all.filter((x) => x.offsetTop === top).length || 1;
  }
  const j = key === 'ArrowRight' || key === 'ArrowDown' ? i + step : i - step;
  const next = all[Math.max(0, Math.min(all.length - 1, j))];
  if (!next) return;
  next.focus();
  if (extend && state.anchor) selectRange(state.anchor, next.dataset.key); else selectOnly(next.dataset.key);
}

// ---------- Sélection ----------
const orderedKeys = () => [...$('items').children].map((el) => el.dataset.key);
function selectedItems() {
  return orderedKeys().filter((k) => state.sel.has(k)).map((k) => ({ key: k, kind: k[0], x: findItem(k) })).filter((s) => s.x);
}
function selectOnly(key) { state.sel = new Set(key ? [key] : []); state.anchor = key; state.checkMode = false; paintSelection(); }
function toggle(key) { state.sel.has(key) ? state.sel.delete(key) : state.sel.add(key); state.anchor = key; paintSelection(); }
function selectRange(from, to, add = false) {
  const keys = orderedKeys(), a = keys.indexOf(from), b = keys.indexOf(to);
  if (a < 0 || b < 0) return selectOnly(to);
  if (!add) state.sel = new Set();
  for (const k of keys.slice(Math.min(a, b), Math.max(a, b) + 1)) state.sel.add(k);
  paintSelection();
}
function selectAll() { state.sel = new Set(orderedKeys()); paintSelection(); }
function clearSelection() { state.sel = new Set(); state.anchor = null; state.checkMode = false; paintSelection(); }
// Met à jour l'affichage (éléments, cases, case « tout », barre d'actions) sans tout redessiner.
function paintSelection() {
  const n = state.sel.size;
  if (!n) state.checkMode = false;
  for (const el of $('items').children) {
    const on = state.sel.has(el.dataset.key);
    el.setAttribute('aria-selected', String(on));
    el.querySelector('.check')?.setAttribute('aria-checked', String(on));
  }
  $('items').classList.toggle('selecting', n > 0);
  const total = $('items').children.length;
  const all = $('selectAll');
  if (all) all.setAttribute('aria-checked', !n ? 'false' : n === total ? 'true' : 'mixed');
  const bar = $('selBar');
  const show = n > 1 || (n === 1 && state.checkMode);
  bar.hidden = !show;
  if (!show) return;
  const items = selectedItems(), files = items.filter((s) => s.kind === 'f');
  $('selCount').textContent = n > 1 ? t('{n} éléments sélectionnés', { n }) : t('{n} élément sélectionné', { n });
  $('selDownload').disabled = !files.length;
  $('selDownload').title = files.length ? `${files.length > 1 ? t('Télécharger {n} fichiers', { n: files.length }) : t('Télécharger {n} fichier', { n: files.length })}${files.length < n ? ` ${t('(les dossiers sont ignorés)')}` : ''}` : t('Aucun fichier dans la sélection');
}
// Menu contextuel : celui de l'élément, ou celui de la sélection si l'élément en fait partie avec d'autres.
function contextFor(key, kind, x, at) {
  if (state.sel.has(key) && state.sel.size > 1) return showSelectionMenu(at);
  selectOnly(key);
  showItemMenu(kind, x, at);
}
function showSelectionMenu(at) {
  const items = selectedItems(), files = items.filter((s) => s.kind === 'f');
  openMenu([
    { heading: t('{n} éléments', { n: items.length }) },
    { label: t('Télécharger'), icon: 'download', hint: files.length < items.length ? (files.length > 1 ? t('{n} fichiers', { n: files.length }) : t('{n} fichier', { n: files.length })) : null,
      disabled: !files.length, onClick: () => downloadMany(files) },
    { label: t('Déplacer vers…'), icon: 'move', onClick: () => moveDialog(items) },
    { label: t('Copier vers…'), icon: 'copy', hint: files.length < items.length ? (files.length > 1 ? t('{n} fichiers', { n: files.length }) : t('{n} fichier', { n: files.length })) : null,
      disabled: !files.length, onClick: () => moveDialog(files, { copy: true }) },
    { separator: true },
    { label: t('Supprimer'), icon: 'trash', danger: true, hint: t('Suppr'), onClick: () => removeMany(items) },
  ], at);
}

// Sélection au lasso (comme sur le bureau) : glisser depuis n'importe quel endroit vide de la page (marges, sous les
// fichiers), pas seulement depuis la zone des fichiers. Ctrl ou Maj : ajoute à la sélection.
const NOT_EMPTY = '.item, button, input, select, textarea, a, label, .list-head, dialog, .sel-bar, .menu, #toasts, aside.agent, .sidebar, .scrim, .topbar';
const isEmptySpot = (t) => !t.closest(NOT_EMPTY);
function installLasso(area) {
  let drag = null, justDragged = false;
  const pageRect = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) });
  const update = () => {
    const r = pageRect(drag.start, drag.cur);
    Object.assign(drag.box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.right - r.left}px`, height: `${r.bottom - r.top}px` });
    state.sel = new Set(drag.base);
    for (const el of $('items').children) {
      const b = el.getBoundingClientRect();
      const hit = b.left + scrollX < r.right && b.right + scrollX > r.left && b.top + scrollY < r.bottom && b.bottom + scrollY > r.top;
      if (hit) state.sel.add(el.dataset.key);
    }
    paintSelection();
  };
  // Défilement automatique près des bords de la fenêtre pendant le lasso.
  const autoscroll = () => {
    if (!drag) return;
    const y = drag.clientY, edge = 40;
    const dy = y < edge ? -12 : y > innerHeight - edge ? 12 : 0;
    if (dy && drag.active) { scrollBy(0, dy); drag.cur = { x: drag.clientX + scrollX, y: drag.clientY + scrollY }; update(); }
    drag.raf = requestAnimationFrame(autoscroll);
  };
  area.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.pointerType === 'touch' || !isEmptySpot(e.target) || state.place === 'trash' || !$('items').children.length) return;
    const start = { x: e.clientX + scrollX, y: e.clientY + scrollY };
    drag = { start, cur: start, clientX: e.clientX, clientY: e.clientY, active: false, box: null,
      base: e.ctrlKey || e.metaKey || e.shiftKey ? new Set(state.sel) : new Set() };
    area.setPointerCapture(e.pointerId);
    drag.raf = requestAnimationFrame(autoscroll);
  });
  area.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.clientX = e.clientX; drag.clientY = e.clientY;
    drag.cur = { x: e.clientX + scrollX, y: e.clientY + scrollY };
    if (!drag.active) {
      if (Math.hypot(drag.cur.x - drag.start.x, drag.cur.y - drag.start.y) < 5) return;
      drag.active = true;
      drag.box = h('div', { class: 'lasso' });
      document.body.append(drag.box);
      document.body.classList.add('lassoing');
      closeMenus();
      try { localStorage.setItem('craft-lasso-known', '1'); } catch {}
      $('lassoHint').hidden = true;
    }
    e.preventDefault();
    update();
  });
  const end = () => {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    if (drag.active) {
      drag.box.remove(); document.body.classList.remove('lassoing'); justDragged = true; setTimeout(() => { justDragged = false; });
      if (state.sel.size) state.anchor = selectedItems().at(-1)?.key ?? null;
    }
    drag = null;
  };
  area.addEventListener('pointerup', end);
  area.addEventListener('pointercancel', end);
  return () => justDragged; // vrai juste après un lasso : le clic qui suit ne doit pas tout désélectionner
}

// ---------- Menus ----------
// Hors d'un dossier (récents, favoris, recherche) : aller là où l'élément est rangé.
const reveal = (key, parentId) => (state.place === 'files' ? null : { label: t('Afficher dans son dossier'), icon: 'folder', onClick: async () => {
  await goTo(parentId ?? null);
  if (state.place !== 'files' || !findItem(key)) return;
  selectOnly(key);
  document.querySelector(`.item[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
} });
function showItemMenu(kind, x, at) {
  const ro = !!state.storage?.readOnly, external = !!x.external;
  if (kind === 'd') {
    return openMenu([
      { label: t('Ouvrir'), icon: 'open', onClick: () => openFolder(x.id, { push: true }) },
      reveal(`d:${x.id}`, x.parentId),
      external ? null : { label: x.favorite ? t('Retirer des favoris') : t('Ajouter aux favoris'), icon: 'star', onClick: () => toggleFavorite(kind, x) },
      ro ? null : { separator: true },
      ro ? null : { label: t('Renommer'), icon: 'edit', hint: 'F2', onClick: () => rename(kind, x) },
      ro ? null : { label: t('Déplacer vers…'), icon: 'move', onClick: () => moveDialog([{ kind, x }]) },
      ro ? null : { separator: true },
      ro ? null : { label: t('Supprimer'), icon: 'trash', danger: true, hint: t('Suppr'), onClick: () => remove(kind, x) },
    ], at);
  }
  const def = defaultApp(x);
  const compatible = appsFor(x.name);
  const importers = importersFor(x.name);
  const withApp = (a) => ({ label: a.name, icon: appTile(a, 'app-tile mini'), onClick: () => openFile(x, a.slug) });
  const ext = extOf(x.name);
  // Seules les applications qui lisent ce format sont proposées (les autres afficheraient une erreur).
  openMenu([
    def ? { label: t('Ouvrir dans {app}', { app: def.name }), icon: 'open', hint: t('Entrée'), onClick: () => openFile(x, def.slug) }
      : { label: ext ? t('Aucune application n\'ouvre les fichiers .{ext}', { ext }) : t('Aucune application n\'ouvre les fichiers sans extension'), icon: 'open', disabled: true },
    compatible.length + importers.length ? { label: t('Ouvrir avec'), icon: 'grid', submenu: [
      ...compatible.map(withApp),
      importers.length && compatible.length ? { separator: true } : null,
      importers.length ? { heading: t('Convertir avec') } : null,
      ...importers.map(withApp),
    ] } : null,
    reveal(`f:${x.id}`, x.folderId),
    { separator: true },
    { label: t('Télécharger'), icon: 'download', onClick: () => downloadFile(x) },
    external ? null : { label: t('Partager…'), icon: 'share', onClick: () => shareDialog(x) },
    external ? null : { label: x.favorite ? t('Retirer des favoris') : t('Ajouter aux favoris'), icon: 'star', onClick: () => toggleFavorite(kind, x) },
    external ? null : { label: t('Versions…'), icon: 'history', hint: `${x.versions ?? 1}`, onClick: () => versionsDialog(x) },
    ro ? null : { label: t('Renommer'), icon: 'edit', hint: 'F2', onClick: () => rename(kind, x) },
    ro ? null : { label: t('Déplacer vers…'), icon: 'move', onClick: () => moveDialog([{ kind, x }]) },
    { label: t('Copier vers…'), icon: 'copy', onClick: () => moveDialog([{ kind, x }], { copy: true }) },
    ro ? null : { separator: true },
    ro ? null : { label: t('Supprimer'), icon: 'trash', danger: true, hint: t('Suppr'), onClick: () => remove(kind, x) },
  ], at);
}
function showAreaMenu(at) {
  if (state.place === 'trash') return;
  const add = canUpload();
  openMenu([
    add && { label: t('Nouveau dossier'), icon: 'folderPlus', onClick: newFolder },
    add && { label: t('Importer des fichiers…'), icon: 'upload', onClick: () => $('upload').click() },
    add && { separator: true },
    { label: state.view === 'grid' ? t('Affichage en liste') : t('Affichage en grille'), icon: state.view === 'grid' ? 'list' : 'grid', onClick: () => setView(state.view === 'grid' ? 'list' : 'grid') },
  ], at);
}

// ---------- Actions ----------
const fail = (title) => (e) => toast({ type: 'error', title, detail: e.message });
async function newFolder() {
  const name = await promptDialog({ title: t('Nouveau dossier'), label: t('Nom du dossier'), value: t('Nouveau dossier'), confirm: t('Créer'), validate: validName });
  if (!name) return;
  try { const f = await api('/api/folders', { method: 'POST', body: { parentId: state.folder?.id ?? null, name } }); await reload(); selectOnly(`d:${f.id}`); }
  catch (e) { fail(t('Impossible de créer le dossier'))(e); }
}
async function rename(kind, x) {
  const name = await promptDialog({ title: kind === 'd' ? t('Renommer le dossier') : t('Renommer le fichier'), label: t('Nouveau nom'), value: x.name,
    confirm: t('Renommer'), selectBase: kind === 'f', validate: validName });
  if (!name || name === x.name) return;
  if (kind === 'f' && extOf(name) !== extOf(x.name) && !(await confirmDialog({ title: t('Changer l\'extension ?'),
    message: t('« .{old} » deviendra « .{next} ». Le fichier risque de ne plus s\'ouvrir dans la bonne application.', { old: extOf(x.name), next: extOf(name) || t('aucune') }), confirm: t('Changer') }))) return;
  try { await api(`/api/${kind === 'd' ? 'folders' : 'files'}/${x.id}`, { method: 'PATCH', body: { name } }); await reload(); }
  catch (e) { fail(t('Impossible de renommer'))(e); }
}
const remove = (kind, x) => deleteItems([{ kind, x }]);
// Supprimer : vers la corbeille (sans confirmation, avec « Annuler ») ; corbeille désactivée par l'admin : définitif, confirmé.
async function deleteItems(items) {
  const toTrash = (state.trash?.days ?? 0) > 0;
  if (!toTrash) {
    const folders = items.filter((s) => s.kind === 'd').length, one = items[0];
    const ok = await confirmDialog({ title: items.length > 1 ? t('Supprimer {n} éléments ?', { n: items.length }) : one.kind === 'd' ? t('Supprimer le dossier ?') : t('Supprimer le fichier ?'),
      message: items.length > 1 ? (!folders ? t('{n} éléments seront supprimés définitivement, versions comprises.', { n: items.length })
        : folders > 1 ? t('{n} éléments, dont {f} dossiers avec tout leur contenu, seront supprimés définitivement, versions comprises.', { n: items.length, f: folders })
          : t('{n} éléments, dont {f} dossier avec tout leur contenu, seront supprimés définitivement, versions comprises.', { n: items.length, f: folders }))
        : one.kind === 'd' ? t('« {name} » et tout son contenu (fichiers, sous-dossiers, versions) seront supprimés définitivement.', { name: one.x.name })
          : t('« {name} » et ses {n} version(s) seront supprimés définitivement.', { name: one.x.name, n: one.x.versions ?? 1 }), confirm: t('Supprimer'), danger: true });
    if (!ok) return;
  }
  const errors = [], done = [];
  for (const { kind, x } of items) {
    try { await api(`/api/${kind === 'd' ? 'folders' : 'files'}/${x.id}`, { method: 'DELETE' }); done.push({ type: kind === 'd' ? 'folder' : 'file', id: x.id, name: x.name }); state.sel.delete(`${kind}:${x.id}`); }
    catch (e) { if (e.status !== 404) errors.push(t('{name} : {error}', { name: x.name, error: e.message })); } // 404 : déjà parti avec un dossier supprimé
  }
  await reload();
  if (done.length) {
    const one = done.length === 1, vars = { name: done[0].name, n: done.length };
    toast(toTrash ? { title: one ? t('« {name} » placé dans la corbeille.', vars) : t('{n} éléments placés dans la corbeille.', vars), timeout: 8000,
      actions: [{ label: t('Annuler'), onClick: async () => { try { await api('/api/trash/restore', { method: 'POST', body: { items: done } }); await reload(); } catch (e) { fail(t('Impossible de restaurer'))(e); } } }] }
      : { title: one ? t('« {name} » supprimé.', vars) : t('{n} éléments supprimés.', vars) });
  }
  for (const e of errors) toast({ type: 'error', title: t('Impossible de supprimer'), detail: e });
}
// Déplace une liste [{ kind, id, name? }] ; un dossier n'est jamais déplacé dans lui-même ; erreurs regroupées.
async function moveItems(list, targetId) {
  const todo = list.filter((it) => !(it.kind === 'd' && it.id === targetId));
  const errors = [];
  for (const it of todo) {
    try { await api(`/api/${it.kind === 'd' ? 'folders' : 'files'}/${it.id}`, { method: 'PATCH', body: it.kind === 'd' ? { parentId: targetId } : { folderId: targetId } }); }
    catch (e) { errors.push(t('{name} : {error}', { name: it.name || findItem(`${it.kind}:${it.id}`)?.name || it.id, error: e.message })); }
  }
  await reload();
  if (todo.length > 1 && todo.length > errors.length) { const n = todo.length - errors.length; toast({ title: n > 1 ? t('{n} éléments déplacés.', { n }) : t('{n} élément déplacé.', { n }) }); }
  for (const e of errors) toast({ type: 'error', title: t('Impossible de déplacer'), detail: e });
}
const removeMany = (items) => deleteItems(items);
async function downloadMany(files) {
  for (const [i, { x }] of files.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 400)); // le navigateur peut demander d'autoriser plusieurs téléchargements
    downloadFile(x);
  }
}
// Déplacer (dans le même emplacement) ou copier des fichiers (vers n'importe quel emplacement où l'on peut écrire).
async function copyItems(items, targetId) {
  const tst = toast({ title: items.length > 1 ? t('Copie de {n} fichiers…', { n: items.length }) : t('Copie de « {name} »…', { name: items[0].x.name }), timeout: 0, closable: false });
  let ok = 0;
  const errors = [];
  for (const { x } of items) {
    try { await api(`/api/files/${encodeURIComponent(x.id)}/copy`, { method: 'POST', body: { folderId: targetId } }); ok++; }
    catch (e) { errors.push(t('{name} : {error}', { name: x.name, error: e.message })); }
  }
  tst.close();
  if (ok) toast({ title: ok > 1 ? t('{n} fichiers copiés.', { n: ok }) : t('{n} fichier copié.', { n: ok }) });
  for (const e of errors) toast({ type: 'error', title: t('Copie impossible'), detail: e });
  await reload();
}
function moveDialog(items, { copy = false } = {}) {
  let cur = null;
  const kind = items.length === 1 ? items[0].kind : null, x = items[0].x;
  const movingFolders = new Set(items.filter((s) => s.kind === 'd').map((s) => s.x.id));
  const list = h('ul', { class: 'picker-list' });
  const where = h('div', { class: 'mut' });
  const locs = h('div');
  const go = async (id) => {
    let d;
    try { d = await api(`/api/fs?folder=${encodeURIComponent(id || 'root')}`); } catch (e) { toast({ type: 'error', title: t('Emplacement inaccessible'), detail: e.message }); return; }
    cur = d.folder?.id ?? null;
    where.textContent = (d.storage ? d.path.map((p) => p.name) : [t('Mes fichiers'), ...d.path.map((p) => p.name)]).join(' › ');
    if (copy) locationsBar({ current: d.storage?.id ?? null, onGo: (rid) => go(rid), writable: true }).then((b) => locs.replaceChildren(...(b ? [b] : [])));
    const up = d.path.length ? d.path[d.path.length - 2]?.id ?? null : undefined;
    list.replaceChildren(
      up !== undefined ? h('li', {}, h('button', { type: 'button', onclick: () => go(up) }, icon('back'), t('Dossier parent'))) : null,
      ...d.folders.map((f) => h('li', {}, h('button', { type: 'button', disabled: movingFolders.has(f.id), onclick: () => go(f.id) }, folderIcon(), f.name))));
    if (!list.children.length) list.append(h('li', { class: 'mut' }, t('Aucun sous-dossier.')));
  };
  const title = copy ? (kind ? t('Copier « {name} »', { name: x.name }) : t('Copier {n} fichiers', { n: items.length }))
    : kind ? t('Déplacer « {name} »', { name: x.name }) : t('Déplacer {n} éléments', { n: items.length });
  dialog({ title, body: h('div', { class: 'picker' }, locs, where, list),
    actions: [h('button', { class: 'btn', value: 'cancel' }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, copy ? t('Copier ici') : t('Déplacer ici'))],
    onClose: (v) => { if (v !== 'ok') return; if (copy) copyItems(items, cur); else moveItems(items.map((s) => ({ kind: s.kind, id: s.x.id, name: s.x.name })), cur); } });
  go(state.folder?.id ?? null);
}
async function versionsDialog(file) {
  const list = h('ul', { class: 'versions' }, h('li', { class: 'mut' }, t('Chargement…')));
  const dlg = dialog({ title: t('Versions de « {name} »', { name: file.name }), wide: true,
    body: h('div', {}, h('p', { class: 'mut' }, t('Chaque enregistrement crée une version. Les plus anciennes sont effacées au-delà de la limite fixée par l\'administrateur.')), list),
    actions: [h('button', { class: 'btn', value: 'close' }, t('Fermer'))] });
  const fill = async () => {
    const vs = await api(`/api/files/${file.id}/versions`);
    list.replaceChildren(...vs.map((v) => h('li', {},
      h('div', { class: 'v-main' }, h('strong', {}, `${t('Version {n}', { n: v.n })} `, v.current ? h('span', { class: 'badge accent' }, t('actuelle')) : null, ' ',
          v.auto ? h('span', { class: 'badge', title: t('Sauvegarde automatique, mise à jour jusqu\'au prochain « Enregistrer »') }, t('auto')) : null),
        h('span', { class: 'v-meta' }, `${formatDateTime(v.createdAt)} · ${formatSize(v.size)}${v.app ? ` · ${appBySlug(v.app)?.name || v.app}` : ''}`)),
      h('button', { class: 'btn sm', type: 'button', onclick: () => downloadFile(file, v.id) }, icon('download'), t('Télécharger')),
      v.current ? null : h('button', { class: 'btn sm', type: 'button', onclick: async () => {
        try { await api(`/api/files/${file.id}/versions/${v.id}/restore`, { method: 'POST' }); toast({ title: t('Version {n} restaurée', { n: v.n }), detail: t('Elle devient la version actuelle ; l\'historique est conservé.') }); await fill(); await reload(); }
        catch (e) { fail(t('Restauration impossible'))(e); }
      } }, icon('history'), t('Restaurer')))));
  };
  fill().catch((e) => { list.replaceChildren(h('li', { class: 'error-text' }, e.message)); });
  return dlg;
}

// ---------- Import (bouton et glisser-déposer) ----------
function uploadOne(file, folderId, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/files?folder=${encodeURIComponent(folderId || 'root')}`);
    x.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch {}
      x.status >= 200 && x.status < 300 ? resolve(d) : reject(new Error(d?.error || t('Erreur {status}', { status: x.status }))); };
    x.onerror = () => reject(new Error(t('Serveur injoignable.')));
    x.send(file);
  });
}
// Import possible : dans un dossier où l'on peut écrire, ou depuis l'accueil (à la racine de Mes fichiers).
const canUpload = () => !state.me.guest && (state.place === 'home' || (state.place === 'files' && !state.storage?.readOnly));
async function upload(fileList, folderId = state.folder?.id ?? null) {
  const files = [...fileList].filter((f) => f.size > 0 || f.type);
  if (!files.length) return;
  const tst = toast({ title: files.length > 1 ? t('Import de {n} fichiers…', { n: files.length }) : t('Import de {n} fichier…', { n: files.length }), detail: '', progress: 0, timeout: 0, closable: false });
  let ok = 0;
  const errors = [];
  for (const [i, f] of files.entries()) {
    tst.update({ detail: `${i + 1}/${files.length} · ${f.name}` });
    try { await uploadOne(f, folderId, (p) => tst.update({ progress: (i + p) / files.length })); ok++; }
    catch (e) { errors.push(t('{name} : {error}', { name: f.name, error: e.message })); }
  }
  tst.close();
  if (ok) toast({ title: ok > 1 ? t('{n} fichiers importés.', { n: ok }) : t('{n} fichier importé.', { n: ok }) });
  for (const e of errors) toast({ type: 'error', title: t('Import impossible'), detail: e });
  if (ok && state.place === 'home') await openFolder(folderId, { push: true }); else await reload(); // depuis l'accueil : montrer où il est
}
function dropTarget(el, folderId, allowed = () => true) {
  el.addEventListener('dragover', (e) => {
    const types = e.dataTransfer.types;
    if (!allowed() || (!types.includes('Files') && !types.includes('application/x-craft'))) return;
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = types.includes('Files') ? 'copy' : 'move';
    el.classList.add('drop-target');
    if (types.includes('Files')) showDropHint(folderId);
  });
  el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
  el.addEventListener('drop', (e) => {
    if (!allowed()) return;
    e.preventDefault(); e.stopPropagation();
    el.classList.remove('drop-target'); endDrag();
    if (e.dataTransfer.files.length) return upload(e.dataTransfer.files, folderId);
    const d = e.dataTransfer.getData('application/x-craft');
    if (d) { const parsed = JSON.parse(d); moveItems(Array.isArray(parsed) ? parsed : [parsed], folderId); }
  });
}
function showDropHint(folderId) {
  const name = folderId === null ? t('Mes fichiers') : folderId === state.folder?.id ? state.folder.name
    : state.folders.find((f) => f.id === folderId)?.name || state.path.find((p) => p.id === folderId)?.name;
  $('dropHint').textContent = t('Déposer dans « {name} »', { name });
  $('dropHint').hidden = false;
}
let dragDepth = 0;
function endDrag() { dragDepth = 0; $('page').classList.remove('dragging'); $('dropHint').hidden = true; }

// ---------- Réglages d'affichage ----------
function setView(v) { state.view = v; try { localStorage.setItem('craft-view', v); } catch {} render(); }

// ---------- Démarrage ----------
async function main() {
  translateDom();
  mountShell();
  state.me = await api('/api/me');
  syncTheme(state.me);
  state.apps = state.me.apps;
  state.recents = [];
  state.category = ALL;
  $('account').replaceWith(accountButton(state.me));
  $('catBtn').onclick = categoryMenu;
  $('search').oninput = () => { state.filter = $('search').value.trim(); render(); };
  if (state.me.guest) { // pas de fichiers : seulement les applications, et l'invitation à se connecter
    for (const el of document.querySelectorAll('#mainNav [data-place]:not([data-place=home])')) el.hidden = true;
    $('guestSection').hidden = false;
    return showHome();
  }
  $('newFolder').append(icon('folderPlus'), h('span', { class: 'lbl' }, t('Nouveau dossier')));
  $('uploadBtn').prepend(icon('upload'), t('Importer'));
  $('viewGrid').onclick = () => setView('grid');
  $('viewList').onclick = () => setView('list');
  $('sort').value = state.sort;
  $('sort').onchange = () => { state.sort = $('sort').value; try { localStorage.setItem('craft-sort', state.sort); } catch {} render(); };
  $('newFolder').onclick = newFolder;
  $('upload').onchange = (e) => { upload(e.target.files); e.target.value = ''; };
  $('searchAll').onclick = async () => { const text = state.filter; await showHome({ push: true }); $('search').value = state.filter = text; $('search').focus(); render(); };
  $('area').addEventListener('contextmenu', (e) => { e.preventDefault(); showAreaMenu({ x: e.clientX, y: e.clientY }); });
  // Barre latérale et « Voir tout » : changement de vue sans recharger la page (Ctrl+clic et clic du milieu restent au navigateur).
  const follow = (a, place) => a.addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return;
    e.preventDefault();
    places[place]({ push: true }).catch(fail(t('Chargement impossible')));
  });
  for (const a of document.querySelectorAll('#mainNav [data-place]')) follow(a, a.dataset.place);
  follow($('recentAll'), 'recent');
  dropTarget($('navFiles'), null, () => !state.storage);
  const afterLasso = installLasso(document.body); // toute la page, marges latérales comprises
  document.body.addEventListener('click', (e) => { if (afterLasso() || e.ctrlKey || e.metaKey || e.shiftKey || !isEmptySpot(e.target)) return; clearSelection(); closeMenus(); });
  // Barre d'actions de la sélection, et case « tout sélectionner » de la vue en liste.
  $('selDownload').prepend(icon('download')); $('selMove').prepend(icon('move')); $('selDelete').prepend(icon('trash'));
  $('selClear').append(icon('close'));
  $('selDownload').onclick = () => downloadMany(selectedItems().filter((s) => s.kind === 'f'));
  $('selMove').onclick = () => moveDialog(selectedItems());
  $('selDelete').onclick = () => removeMany(selectedItems());
  $('selAll').onclick = selectAll;
  $('selClear').onclick = clearSelection;
  $('selectAll').append(icon('check'));
  $('selectAll').onclick = () => { state.checkMode = true; state.sel.size === $('items').children.length ? clearSelection() : selectAll(); };
  // Fichiers venus de l'ordinateur : toute la page est une zone de dépôt (dossier ouvert ; depuis l'accueil, la racine).
  // Ailleurs (favoris, corbeille…), le dépôt est refusé au lieu de laisser le navigateur quitter la page pour ouvrir le fichier.
  const page = $('page'), fromOs = (e) => e.dataTransfer.types.includes('Files');
  page.addEventListener('dragenter', (e) => { if (!fromOs(e) || !canUpload()) return; dragDepth++; page.classList.add('dragging'); showDropHint(state.folder?.id ?? null); });
  page.addEventListener('dragleave', (e) => { if (fromOs(e) && --dragDepth <= 0) endDrag(); });
  document.addEventListener('dragover', (e) => { if (!fromOs(e)) return; e.preventDefault(); if (!canUpload() || !page.contains(e.target)) e.dataTransfer.dropEffect = 'none'; else showDropHint(state.folder?.id ?? null); });
  document.addEventListener('drop', (e) => { if (!fromOs(e)) return; e.preventDefault(); endDrag(); if (canUpload() && page.contains(e.target)) upload(e.dataTransfer.files); });
  window.addEventListener('dragend', endDrag);
  window.addEventListener('popstate', () => route()?.catch(fail(t('Chargement impossible'))));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, dialog, .menu')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.place !== 'trash') { e.preventDefault(); $('search').focus(); }
    if (state.place === 'home' || state.place === 'trash') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && $('items').children.length) { e.preventDefault(); selectAll(); }
    if (e.key === 'Escape' && state.sel.size) clearSelection();
    if (e.key === 'Backspace' && state.path.length) { e.preventDefault(); openFolder(state.path[state.path.length - 2]?.id ?? null, { push: true }); }
  });
  trash = trashView({ docIcon, folderIcon, showEmpty, refreshCount: refreshSide });
  const qs = new URLSearchParams(location.search);
  if (qs.has('storages')) { location.replace('/settings.html#storages'); return; } // ancienne adresse de la gestion des stockages
  // Retours de Dashy et de Kosmy Board (liaison du compte) : le message lit l'adresse, à faire avant route() qui la remplace.
  if (qs.has('sso') || qs.has('kosmy')) try { const m = await import('/account.js'); m.ssoNotice(); m.kosmyNotice(); } catch {}
  if (qs.has('storage')) storageNotice(); // retour de Google (stockage Google Drive)
  renderStorages().catch(() => {});
  await route();
  // Assistant IA (si l'admin l'a ouvert à ce compte) : outils de l'explorateur. Ceux qui montrent des fichiers quittent l'accueil.
  const inFiles = async () => { if (state.place === 'home' || state.place === 'trash') await openFolder(null, { push: true }); };
  mountAgent({
    button: $('agentBtn'),
    context: () => ({ page: 'home', folder: ['Mes fichiers', ...state.path.map((p) => p.name)].join(' / ') }),
    tools: explorerTools({
      reload,
      show: async (id) => { await openFolder(id, { push: true }); return state.folder?.name || 'Mes fichiers'; },
      filter: async (text) => { await inFiles(); $('search').value = state.filter = text; render(); return $('items').children.length; },
      select: async (keys) => { await inFiles(); state.sel = new Set(keys.filter((k) => findItem(k))); state.checkMode = true; paintSelection(); return state.sel.size; },
      unselect: (k) => state.sel.delete(k),
      open: (f, slug) => openFile(f, slug),
      apps: () => state.apps,
    }),
  }).catch(() => {});
}
main().catch((e) => { if (e.status !== 401) toast({ type: 'error', title: t('Chargement impossible'), detail: e.message }); });
