// Administration → Stockages : qui peut relier des stockages externes, adresses privées, application OAuth de Google Drive,
// répertoires du serveur (EXTERNAL_DIRS) et liste de tous les stockages reliés (src/storage.js).
import { api, h, icon, confirmDialog, formatDateTime } from '/ui.js';
import { t } from '/i18n.js';
import { kindLabel, kindGlyph } from '/storages.js';
import { copyButton, failed as fail, head, panel, saved, switchRow } from '/settings-ui.js';

export async function renderStorage(el, { settings, patchSettings, refresh }) {
  const d = await api('/api/admin/storages');

  // Google Drive : identifiants de l'application OAuth créée par l'administrateur dans Google Cloud.
  const clientId = h('input', { type: 'text', value: d.google.clientId, autocomplete: 'off', spellcheck: false, placeholder: '…apps.googleusercontent.com' });
  const secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: d.google.hasSecret ? t('inchangé') : '' });
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const gform = h('form', { class: 'form' },
    h('label', { class: 'field' }, t('Identifiant client'), clientId),
    h('label', { class: 'field' }, t('Secret client'), secret, h('span', { class: 'hint' }, d.google.secretUnreadable ? t('Secret illisible (CRAFTY_SECRET changé) : saisissez-le de nouveau.') : t('Laissé vide : inchangé.'))),
    errEl, h('div', { class: 'row-actions' }, h('button', { class: 'btn primary', type: 'submit' }, t('Enregistrer')),
      d.google.hasSecret ? h('button', { class: 'btn danger', type: 'button', onclick: async () => {
        try { await api('/api/admin/storages/google', { method: 'PUT', body: { clientId: '', clientSecret: '' } }); saved(t('Google Drive désactivé.')); await refresh(); } catch (e) { fail(t('Modification impossible'))(e); }
      } }, t('Retirer')) : null));
  gform.onsubmit = async (e) => {
    e.preventDefault();
    const body = { clientId: clientId.value.trim() };
    if (secret.value) body.clientSecret = secret.value;
    try { await api('/api/admin/storages/google', { method: 'PUT', body }); errEl.textContent = ''; saved(t('Google Drive réglé.')); await refresh(); }
    catch (x) { errEl.textContent = x.message; }
  };

  const rows = d.storages.map((s) => h('tr', {},
    h('td', { class: 'wrap' }, h('div', { class: 'who' }, kindGlyph(s.kind), h('div', {}, h('strong', {}, s.name), h('div', { class: 'mut' }, [kindLabel(s.kind), s.detail].filter(Boolean).join(' · '))))),
    h('td', { 'data-label': t('Compte') }, s.owner),
    h('td', { 'data-label': t('Partage') }, s.shared ? h('span', { class: 'badge accent' }, s.sharedWrite ? t('partagé en écriture') : t('partagé en lecture')) : h('span', { class: 'mut' }, '—'),
      s.error ? h('span', { class: 'badge danger' }, s.error === 'reauth' ? t('Connexion à refaire') : t('Accès refusé')) : null),
    h('td', { class: 'mut when', 'data-label': t('Ajouté') }, formatDateTime(s.createdAt)),
    h('td', { class: 'actions' }, h('button', { class: 'btn icon ghost danger', type: 'button', title: t('Retirer'), 'aria-label': t('Retirer {name}', { name: s.name }), onclick: async () => {
      if (!(await confirmDialog({ title: t('Retirer « {name} » ?', { name: s.name }), danger: true, confirm: t('Retirer'),
        message: t('Crafty oublie ce stockage de {owner} et ses identifiants. Les fichiers qui s\'y trouvent ne sont pas touchés.', { owner: s.owner }) }))) return;
      try { await api(`/api/admin/storages/${s.id}`, { method: 'DELETE' }); await refresh(); } catch (e) { fail(t('Impossible de retirer le stockage'))(e); }
    } }, icon('trash')))));

  el.append(
    head(t('Stockages externes'), t('Nextcloud, WebDAV, Google Drive et répertoires du serveur reliés par les comptes.'), h('a', { class: 'btn', href: '/settings.html#storages' }, icon('cloud'), t('Gérer mes stockages'))),
    ...[d.encrypted ? null : h('div', { class: 'notice' }, icon('key'), h('div', {}, t('CRAFTY_SECRET n\'est pas défini : les identifiants des stockages sont gardés en clair dans la base.'))),
      panel(t('Accès'), null,
        switchRow(t('Stockages personnels'), t('Chaque compte peut relier ses propres stockages (Nextcloud, WebDAV, Google Drive). Les administrateurs le peuvent toujours.'), settings.storage_user_enabled, (v) => patchSettings({ storage_user_enabled: v })),
        switchRow(t('Adresses privées pour tous'), t('Permet aux simples comptes de relier un stockage sur le réseau local du serveur (10.x, 192.168.x, localhost…). Désactivé : seuls les administrateurs le peuvent, ce qui évite qu\'un compte se serve de Crafty pour sonder le réseau interne.'), settings.storage_private_hosts, (v) => patchSettings({ storage_private_hosts: v }))),
      panel(t('Stockages reliés'), t('Pour ouvrir un de vos stockages aux autres comptes : Paramètres → Stockages externes, case « Accessible aux autres comptes ».'),
        rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table compact stack' },
          h('thead', {}, h('tr', {}, h('th', {}, t('Stockage')), h('th', {}, t('Compte')), h('th', {}, t('Partage')), h('th', {}, t('Ajouté')), h('th', {}, h('span', { class: 'visually-hidden' }, t('Actions'))))),
          h('tbody', {}, ...rows))) : h('p', { class: 'mut' }, t('Aucun stockage relié.'))),
      panel('Google Drive', t('Créez un client OAuth « Application Web » dans Google Cloud (API Google Drive activée), avec cette adresse de redirection autorisée :'),
        h('p', {}, h('span', { class: 'copy-line' }, h('code', {}, d.google.redirectUri), copyButton(d.google.redirectUri))),
        d.google.publicOrigin ? null : h('p', { class: 'mut' }, t('PUBLIC_ORIGIN n\'est pas défini : l\'adresse est celle de cette page. Définissez-la en production.')),
        gform),
      panel(t('Répertoires du serveur'), null,
        d.localDirs.length ? h('ul', { class: 'dirs' }, ...d.localDirs.map((x) => h('li', {}, h('code', {}, x))))
          : h('p', { class: 'mut' }, t('Aucun. Pour relier un répertoire monté dans le conteneur (NAS, disque), listez-le dans EXTERNAL_DIRS (séparateur « : »).')))].filter(Boolean));
}
