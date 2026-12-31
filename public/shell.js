// Coque commune à l'accueil, aux paramètres et à l'administration : icônes des pages, tiroir de la barre latérale sur un
// écran étroit, jauge d'espace, et navigation des réglages (compte, puis administration pour un administrateur).
import { h, icon, formatSize } from '/ui.js';
import { t } from '/i18n.js';

const $ = (id) => document.getElementById(id);

// Icônes déclarées dans les pages par data-icon ; bouton du tiroir (#navBtn), voile (#scrim), Échap, et fermeture après un choix.
export function mountShell() {
  for (const el of document.querySelectorAll('[data-icon]')) el.replaceWith(icon(el.dataset.icon, el.className));
  const btn = $('navBtn'), side = $('sidebar');
  if (!btn || !side) return;
  const set = (open, focus = true) => {
    document.body.classList.toggle('nav-open', open);
    btn.setAttribute('aria-expanded', String(open));
    if (focus) (open ? side.querySelector('a, button') : btn).focus();
  };
  btn.onclick = () => set(!document.body.classList.contains('nav-open'));
  $('scrim').onclick = () => set(false);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('nav-open')) set(false); });
  side.addEventListener('click', (e) => { if (e.target.closest('.side-link') && document.body.classList.contains('nav-open')) set(false, false); });
}

// Jauge d'espace (bas de la barre latérale, page Compte). u : { used, quota }.
export function usageMeter(u) {
  const ratio = u.quota ? Math.min(1, u.used / u.quota) : 0;
  const bar = h('div', { class: `meter${ratio > .95 ? ' full' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': u.quota, 'aria-valuenow': u.used,
    'aria-label': t('Espace utilisé') }, h('span'));
  bar.firstChild.style.width = `${(ratio * 100).toFixed(1)}%`;
  return [h('span', {}, t('{used} sur {quota}', { used: formatSize(u.used), quota: formatSize(u.quota) })), bar];
}

// Réglages : une seule navigation pour les deux pages. settings.html : ce que chacun règle pour soi ; admin.html : ce qui vaut
// pour tout le service (page refusée par le serveur à un simple compte).
export const ACCOUNT_SECTIONS = [
  ['account', 'user', () => t('Compte')],
  ['appearance', 'sun', () => t('Apparence')],
  ['security', 'lock', () => t('Connexion et sécurité')],
  ['storages', 'cloud', () => t('Stockages externes')],
];
export const ADMIN_GROUPS = [
  [() => t('Personnes'), [
    ['users', 'users', () => t('Comptes')],
    ['access', 'door', () => t('Inscription et invités')],
    ['sso', 'key', () => t('Connexion unique')],
  ]],
  [() => t('Contenu'), [
    ['files', 'folder', () => t('Fichiers et partage')],
    ['storage', 'cloud', () => t('Stockages')],
    ['ai', 'sparkles', () => t('Assistant IA')],
  ]],
  [() => t('Serveur'), [
    ['system', 'server', () => t('Système')],
    ['audit', 'journal', () => t('Journal')],
  ]],
];

// page : « settings » ou « admin ». show(id) affiche une section de cette page. aliases : anciennes ancres → section.
// Renvoie select(id) ; l'ancre de l'adresse désigne la section (liens partageables, bouton Précédent).
export function settingsNav({ me, page, show, aliases = {} }) {
  const admin = me.user.role === 'admin';
  const links = new Map();
  const link = (p, [id, ic, label]) => {
    const a = h('a', { class: 'side-link', href: `/${p}.html#${id}` }, icon(ic), h('span', { class: 'lbl' }, label()));
    if (p === page) links.set(id, a);
    return a;
  };
  const group = (title, p, list) => h('nav', { class: 'side-nav sub', 'aria-label': title }, h('p', { class: 'side-h', 'aria-hidden': 'true' }, title), ...list.map((s) => link(p, s)));
  $('settingsNav').replaceChildren(
    h('div', { class: 'side-nav' }, h('a', { class: 'side-link', href: '/' }, icon('back'), h('span', { class: 'lbl' }, t('Retour à l\'accueil')))),
    h('div', { class: 'side-groups' }, group(t('Mon compte'), 'settings', ACCOUNT_SECTIONS),
      ...(admin ? ADMIN_GROUPS.map(([title, list]) => group(title(), 'admin', list)) : [])));
  const fromHash = () => {
    const id = location.hash.slice(1);
    return links.has(id) ? id : links.has(aliases[id]) ? aliases[id] : links.keys().next().value;
  };
  const apply = () => {
    const id = fromHash();
    for (const [k, a] of links) if (k === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    if (location.hash.slice(1) !== id) history.replaceState(null, '', `#${id}`);
    document.title = `${links.get(id).textContent} · Crafty`;
    scrollTo(0, 0);
    show(id);
  };
  window.addEventListener('hashchange', apply);
  apply();
}
