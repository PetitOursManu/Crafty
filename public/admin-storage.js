// Administration → Stockages : qui peut relier des stockages externes, adresses privées, application OAuth de Google Drive,
// répertoires du serveur (EXTERNAL_DIRS) et liste de tous les stockages reliés (src/storage.js).
import { api, h, icon, toast, confirmDialog, formatDateTime } from '/ui.js';
import { t } from '/i18n.js';
import { kindLabel, kindIcon } from '/storages.js';

function switchRow(title, hint, checked, onChange) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked, onchange: () => onChange(input.checked) });
  return h('label', { class: 'switch-row' }, h('div', {}, h('strong', {}, title), h('div', { class: 'mut' }, hint)), h('span', { class: 'switch' }, input, h('span')));
}

export async function renderStorage(el, { settings, onSettings }) {
  const d = await api('/api/admin/storages');
  const fail = (title) => (e) => toast({ type: 'error', title, detail: e.message });
  const patch = async (b) => { try { onSettings(await api('/api/admin/settings', { method: 'PATCH', body: b })); toast({ title: t('Réglages enregistrés.') }); } catch (e) { fail(t('Modification impossible'))(e); } };

  // Google Drive : identifiants de l'application OAuth créée par l'administrateur dans Google Cloud.
  const clientId = h('input', { type: 'text', value: d.google.clientId, autocomplete: 'off', spellcheck: false, placeholder: '…apps.googleusercontent.com' });
  const secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: d.google.hasSecret ? t('inchangé') : '' });
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const gform = h('form', { class: 'form' },
    h('label', { class: 'field' }, t('Identifiant client'), clientId),
    h('label', { class: 'field' }, t('Secret client'), secret, h('span', { class: 'hint' }, d.google.secretUnreadable ? t('Secret illisible (CRAFTY_SECRET changé) : saisissez-le de nouveau.') : t('Laissé vide : inchangé.'))),
    errEl, h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', type: 'submit' }, t('Enregistrer')),
      d.google.hasSecret ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        try { await api('/api/admin/storages/google', { method: 'PUT', body: { clientId: '', clientSecret: '' } }); toast({ title: t('Google Drive désactivé.') }); await renderStorage(el, { settings, onSettings }); } catch (e) { fail(t('Modification impossible'))(e); }
      } }, t('Retirer')) : null));
  gform.onsubmit = async (e) => {
    e.preventDefault();
    const body = { clientId: clientId.value.trim() };
    if (secret.value) body.clientSecret = secret.value;
    try { await api('/api/admin/storages/google', { method: 'PUT', body }); errEl.textContent = ''; toast({ title: t('Google Drive réglé.') }); await renderStorage(el, { settings, onSettings }); }
    catch (x) { errEl.textContent = x.message; }
  };

  const rows = d.storages.map((s) => h('tr', {},
    h('td', {}, h('div', { class: 'who' }, icon(kindIcon(s.kind)), h('div', {}, h('strong', {}, s.name), h('div', { class: 'mut' }, [kindLabel(s.kind), s.detail].filter(Boolean).join(' · '))))),
    h('td', {}, s.owner),
    h('td', {}, s.shared ? h('span', { class: 'badge accent' }, s.sharedWrite ? t('partagé en écriture') : t('partagé en lecture')) : h('span', { class: 'mut' }, '—'),
      s.error ? h('span', { class: 'badge danger' }, s.error === 'reauth' ? t('Connexion à refaire') : t('Accès refusé')) : null),
    h('td', { class: 'mut' }, formatDateTime(s.createdAt)),
    h('td', { class: 'actions' }, h('button', { class: 'btn icon ghost danger', type: 'button', title: t('Retirer'), 'aria-label': t('Retirer {name}', { name: s.name }), onclick: async () => {
      if (!(await confirmDialog({ title: t('Retirer « {name} » ?', { name: s.name }), danger: true, confirm: t('Retirer'),
        message: t('Crafty oublie ce stockage de {owner} et ses identifiants. Les fichiers qui s\'y trouvent ne sont pas touchés.', { owner: s.owner }) }))) return;
      try { await api(`/api/admin/storages/${s.id}`, { method: 'DELETE' }); await renderStorage(el, { settings, onSettings }); } catch (e) { fail(t('Impossible de retirer le stockage'))(e); }
    } }, icon('trash')))));

  el.replaceChildren(
    h('div', { class: 'card' }, h('h3', {}, t('Accès')),
      switchRow(t('Stockages personnels'), t('Chaque compte peut relier ses propres stockages (Nextcloud, WebDAV, Google Drive). Les administrateurs le peuvent toujours.'), settings.storage_user_enabled, (v) => patch({ storage_user_enabled: v })),
      switchRow(t('Adresses privées pour tous'), t('Permet aux simples comptes de relier un stockage sur le réseau local du serveur (10.x, 192.168.x, localhost…). Désactivé : seuls les administrateurs le peuvent, ce qui évite qu\'un compte se serve de Crafty pour sonder le réseau interne.'), settings.storage_private_hosts, (v) => patch({ storage_private_hosts: v })),
      h('p', { class: 'mut' }, t('Pour ouvrir un de vos stockages aux autres comptes : menu du compte › Stockages externes, case « Accessible aux autres comptes ».')),
      h('div', {}, h('a', { class: 'btn', href: '/?storages=1' }, icon('cloud'), t('Gérer mes stockages')))),
    h('div', { class: 'card' }, h('h3', {}, 'Google Drive'),
      h('p', { class: 'mut' }, t('Créez un client OAuth « Application Web » dans Google Cloud (API Google Drive activée), avec cette adresse de redirection autorisée :')),
      h('p', {}, h('code', {}, d.google.redirectUri)),
      d.google.publicOrigin ? null : h('p', { class: 'hint' }, t('PUBLIC_ORIGIN n\'est pas défini : l\'adresse est celle de cette page. Définissez-la en production.')),
      gform),
    h('div', { class: 'card' }, h('h3', {}, t('Répertoires du serveur')),
      d.localDirs.length ? h('ul', {}, ...d.localDirs.map((x) => h('li', {}, h('code', {}, x))))
        : h('p', { class: 'mut' }, t('Aucun. Pour relier un répertoire monté dans le conteneur (NAS, disque), listez-le dans EXTERNAL_DIRS (séparateur « : »).'))),
    d.encrypted ? null : h('div', { class: 'card' }, h('p', {}, h('span', { class: 'badge warn' }, t('en clair')), ' ', t('CRAFTY_SECRET n\'est pas défini : les identifiants des stockages sont gardés en clair dans la base.'))),
    h('div', { class: 'card' }, h('h3', {}, t('Stockages reliés')),
      rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
        h('thead', {}, h('tr', {}, h('th', {}, t('Stockage')), h('th', {}, t('Compte')), h('th', {}, t('Partage')), h('th', {}, t('Ajouté')), h('th', {}, h('span', { class: 'visually-hidden' }, t('Actions'))))),
        h('tbody', {}, ...rows))) : h('p', { class: 'mut' }, t('Aucun stockage relié.'))));
}
