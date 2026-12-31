// Administration : ce qui vaut pour tout le service, une section par sujet (liste et ordre : ADMIN_GROUPS de shell.js).
// Ici : comptes, inscription et invités, fichiers et partage, journal. Ailleurs : connexion unique (admin-sso.js), stockages
// (admin-storage.js), assistant (admin-ai.js), système (admin-system.js).
import { renderAi } from '/admin-ai.js';
import { renderSso } from '/admin-sso.js';
import { renderSystem } from '/admin-system.js';
import { renderStorage } from '/admin-storage.js';
import { api, h, icon, toast, dialog, confirmDialog, openMenu, menuAt, formatSize, formatDateTime, accountButton, syncTheme } from '/ui.js';
import { t, translateDom } from '/i18n.js';
import { mountShell, settingsNav } from '/shell.js';
import { appsChooser, copyButton, failed as fail, head, inOrder, numbersForm, panel, saved, sectionViewer, switchRow } from '/settings-ui.js';

translateDom();
mountShell();

const $ = (id) => document.getElementById(id);
let me, apps = [], users = [], settings = null;
const GIB = 1024 ** 3, MIB = 1024 ** 2;
const patchSettings = async (body) => { settings = await api('/api/admin/settings', { method: 'PATCH', body }); };

function tempPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = crypto.getRandomValues(new Uint32Array(14));
  return [...r].map((x) => abc[x % abc.length]).join('');
}
const quotaInput = (bytes) => h('input', { type: 'number', min: 0, step: 0.5, placeholder: t('par défaut ({size})', { size: formatSize(settings?.default_quota ?? GIB) }),
  value: bytes == null ? '' : String(+(bytes / GIB).toFixed(2)) });
const quotaValue = (input) => (input.value === '' ? null : Math.round(Number(input.value) * GIB));

// ---------- Comptes ----------
async function loadUsers() {
  users = await api('/api/admin/users');
  $('users')?.replaceChildren(...users.map(userRow));
}
async function renderUsers(el) {
  users = await api('/api/admin/users');
  el.append(
    head(t('Comptes'), t('Créez des comptes (mot de passe provisoire à changer) et choisissez leurs applications.'),
      h('button', { class: 'btn primary', type: 'button', onclick: newUser }, icon('plus'), t('Nouveau compte'))),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table users stack' },
      h('thead', {}, h('tr', {}, h('th', {}, t('Compte')), h('th', {}, t('Applications')), h('th', {}, t('Espace')), h('th', {}, t('Dernière connexion')), h('th', {}, h('span', { class: 'visually-hidden' }, t('Actions'))))),
      h('tbody', { id: 'users' }, users.map(userRow)))));
}
function userRow(u) {
  const quota = u.quota ?? settings?.default_quota ?? GIB;
  const ratio = quota ? Math.min(1, u.used / quota) : 0;
  const meter = h('div', { class: `meter${ratio > .95 ? ' full' : ''}` }, h('span'));
  meter.firstChild.style.width = `${(ratio * 100).toFixed(1)}%`;
  const more = h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': t('Actions pour {name}', { name: u.username }), 'aria-haspopup': 'menu' }, icon('more'));
  more.onclick = () => openMenu([
    { label: t('Modifier…'), icon: 'edit', onClick: () => editUser(u) },
    { label: t('Nouveau mot de passe provisoire…'), icon: 'key', onClick: () => resetPassword(u) },
    u.locked && { label: t('Déverrouiller'), icon: 'key', onClick: () => patch(u, { unlock: true }, t('Compte déverrouillé.')) },
    u.twoFactor && { label: t('Retirer la double authentification…'), icon: 'shield', onClick: () => reset2fa(u) },
    u.dashy && u.hasPassword && { label: t('Délier de Dashy'), icon: 'user', onClick: () => patch(u, { unlinkDashy: true }, t('Compte délié de Dashy.')) },
    u.kosmy && u.hasPassword && { label: t('Délier de Kosmy Board'), icon: 'grid', onClick: () => patch(u, { unlinkKosmy: true }, t('Compte délié de Kosmy Board.')) },
    u.id !== me.user.id && (u.disabled
      ? { label: t('Réactiver'), icon: 'check', onClick: () => patch(u, { disabled: false }, t('Compte réactivé.')) }
      : { label: t('Désactiver'), icon: 'logout', onClick: () => patch(u, { disabled: true }, t('Compte désactivé, ses sessions sont fermées.')) }),
    { separator: true },
    u.id !== me.user.id && { label: t('Supprimer…'), icon: 'trash', danger: true, onClick: () => deleteUser(u) },
  ], menuAt(more));
  const nameOf = (s) => apps.find((a) => a.slug === s)?.name || s;
  return h('tr', {},
    h('td', {}, h('div', { class: 'who' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, u.username.slice(0, 1).toUpperCase()),
      h('div', {}, h('strong', {}, u.username), h('div', { class: 'badges' },
        u.role === 'admin' ? h('span', { class: 'badge accent' }, t('admin')) : null,
        u.disabled ? h('span', { class: 'badge danger' }, t('désactivé')) : null,
        u.locked ? h('span', { class: 'badge danger' }, t('verrouillé')) : null,
        u.mustChange ? h('span', { class: 'badge warn' }, t('mot de passe provisoire')) : null,
        u.twoFactor ? h('span', { class: 'badge' }, t('double authentification')) : null,
        u.dashy ? h('span', { class: 'badge' }, u.hasPassword ? t('lié à Dashy') : t('Dashy seulement')) : null,
        u.kosmy ? h('span', { class: 'badge' }, u.hasPassword ? t('relié à Kosmy Board') : t('Kosmy Board seulement')) : null)))),
    h('td', { 'data-label': t('Applications') }, u.role === 'admin' || u.allApps ? h('span', { class: 'badge' }, t('Toutes'))
      : h('div', { class: 'apps-cell' }, u.apps.length ? u.apps.map((s) => h('span', { class: 'badge' }, nameOf(s))) : h('span', { class: 'badge danger' }, t('Aucune')))),
    h('td', { 'data-label': t('Espace') }, h('div', { class: 'space' },
      u.quota == null ? `${formatSize(u.used)} / ${formatSize(quota)}` : t('{used} / {quota} (personnalisé)', { used: formatSize(u.used), quota: formatSize(quota) }),
      meter, u.files === 1 ? t('1 fichier(s)') : t('{n} fichier(s)', { n: u.files }))),
    h('td', { class: 'mut', 'data-label': t('Dernière connexion') }, u.lastLoginAt ? formatDateTime(u.lastLoginAt) : t('jamais')),
    h('td', { class: 'actions' }, more));
}
async function patch(u, body, ok) {
  try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body }); toast({ title: ok }); await loadUsers(); }
  catch (e) { fail(t('Modification impossible'))(e); }
}
function showPassword(username, password) {
  const input = h('input', { type: 'text', value: password, readOnly: true });
  dialog({ title: t('Mot de passe provisoire'), body: h('div', { class: 'form' },
    h('p', {}, t('Transmettez ce mot de passe à {name}. Il devra le changer à sa première connexion. Il ne sera plus affiché.', { name: username })),
    h('div', { class: 'temp-pass' }, input, copyButton(password, () => input.select(), 'btn'))),
  actions: [h('button', { class: 'btn primary', value: 'ok' }, t('J\'ai noté le mot de passe'))] });
  input.select();
}
function newUser() {
  const username = h('input', { type: 'text', required: true, autocomplete: 'off', spellcheck: false, autocapitalize: 'none' });
  const role = h('select', {}, h('option', { value: 'user' }, t('Utilisateur')), h('option', { value: 'admin' }, t('Administrateur')));
  const quota = quotaInput(null);
  const chooser = appsChooser(apps, 'new-apps', true);
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const dlg = dialog({ title: t('Nouveau compte'), wide: true,
    body: h('div', { class: 'form' },
      h('div', { class: 'row' }, h('label', { class: 'field' }, t('Identifiant'), username, h('span', { class: 'hint' }, t('3 à 32 caractères : lettres, chiffres, . _ -'))),
        h('label', { class: 'field' }, t('Rôle'), role)),
      h('fieldset', { class: 'group' }, h('legend', {}, t('Applications')), chooser.el),
      h('label', { class: 'field' }, t('Quota (Gio)'), quota, h('span', { class: 'hint' }, t('Vide = quota par défaut (Fichiers et partage). Les anciennes versions comptent.'))),
      h('p', { class: 'mut' }, t('Un mot de passe provisoire sera généré ; il faudra le changer à la première connexion.')), errEl),
    actions: [h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, t('Créer le compte'))] });
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    const password = tempPassword();
    const { allApps, apps: list } = chooser.value();
    try {
      await api('/api/admin/users', { method: 'POST', body: { username: username.value.trim(), password, role: role.value, allApps, apps: list, quota: quotaValue(quota) } });
      dlg.close('done');
      await loadUsers();
      showPassword(username.value.trim(), password);
    } catch (err) { errEl.textContent = err.message; }
  });
  username.focus();
}
function editUser(u) {
  const role = h('select', { disabled: u.id === me.user.id }, h('option', { value: 'user' }, t('Utilisateur')), h('option', { value: 'admin' }, t('Administrateur')));
  role.value = u.role;
  const quota = quotaInput(u.quota);
  const email = h('input', { type: 'email', value: u.email || '', maxlength: 200, autocomplete: 'off', spellcheck: false, autocapitalize: 'none' });
  const chooser = appsChooser(apps, 'edit-apps', u.allApps, u.apps);
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const dlg = dialog({ title: t('Modifier {name}', { name: u.username }), wide: true,
    body: h('div', { class: 'form' },
      h('label', { class: 'field' }, t('Rôle'), role, h('span', { class: 'hint' }, t('Un administrateur a toujours accès à toutes les applications.'))),
      h('fieldset', { class: 'group' }, h('legend', {}, t('Applications')), chooser.el),
      h('label', { class: 'field' }, t('Quota (Gio)'), quota, h('span', { class: 'hint' }, t('Vide = quota par défaut.'))),
      h('label', { class: 'field' }, t('Adresse e-mail'), email,
        h('span', { class: 'hint' }, t('Facultative. Si Kosmy Board donne accès à Crafty à cette adresse, il reprend ce compte au lieu d\'en créer un autre.'))), errEl),
    actions: [h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, t('Enregistrer'))] });
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    const body = { ...chooser.value(), quota: quotaValue(quota), email: email.value.trim() || null };
    if (u.id !== me.user.id) body.role = role.value;
    try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body }); dlg.close('done'); toast({ title: t('Compte modifié.') }); await loadUsers(); }
    catch (err) { errEl.textContent = err.message; }
  });
}
async function resetPassword(u) {
  if (!(await confirmDialog({ title: t('Nouveau mot de passe pour {name} ?', { name: u.username }), message: t('Un mot de passe provisoire remplace l\'actuel ; ses sessions ouvertes sont fermées.'), confirm: t('Générer') }))) return;
  const password = tempPassword();
  try { await api(`/api/admin/users/${u.id}`, { method: 'PATCH', body: { password } }); await loadUsers(); showPassword(u.username, password); }
  catch (e) { fail(t('Réinitialisation impossible'))(e); }
}
async function reset2fa(u) {
  if (!(await confirmDialog({ title: t('Retirer la double authentification de {name} ?', { name: u.username }), danger: true, confirm: t('Retirer'),
    message: t('À faire seulement si la personne a perdu son téléphone et ses codes de secours, après avoir vérifié son identité. Elle pourra la réactiver depuis son compte.') }))) return;
  await patch(u, { reset2fa: true }, t('Double authentification retirée.'));
}
async function deleteUser(u) {
  const size = formatSize(u.used);
  if (!(await confirmDialog({ title: t('Supprimer {name} ?', { name: u.username }), danger: true, confirm: t('Supprimer définitivement'),
    message: u.files === 1 ? t('Le compte et ses 1 fichier(s) ({size}, versions comprises) seront effacés. Cette action est définitive.', { size })
      : t('Le compte et ses {n} fichier(s) ({size}, versions comprises) seront effacés. Cette action est définitive.', { n: u.files, size }) }))) return;
  try { await api(`/api/admin/users/${u.id}`, { method: 'DELETE' }); toast({ title: t('{name} supprimé.', { name: u.username }) }); await loadUsers(); }
  catch (e) { fail(t('Suppression impossible'))(e); }
}

// ---------- Inscription et invités ----------
function renderAccess(el) {
  const s = settings;
  const guestApps = appsChooser(apps, 'guest-apps', s.guest_apps === null, s.guest_apps || [],
    (v) => inOrder(() => patchSettings({ guest_apps: v.allApps ? null : v.apps })).then(() => saved(), fail()));
  const guestBox = h('div', { class: 'set-sub', hidden: !s.guest_enabled }, h('strong', {}, t('Applications ouvertes aux invités')), guestApps.el);
  el.append(
    head(t('Inscription et invités'), t('Qui peut entrer sans que vous ayez créé son compte.')),
    panel(null, null,
      switchRow(t('Inscription publique'), t('Toute personne qui atteint la page peut créer un compte (rôle utilisateur, toutes les applications).'), s.signup_open, (v) => patchSettings({ signup_open: v })),
      switchRow(t('Mode invité'), t('Bouton « Continuer en invité » : applications sans stockage, les enregistrements sont téléchargés.'), s.guest_enabled, (v) => patchSettings({ guest_enabled: v }), (v) => { guestBox.hidden = !v; }),
      guestBox));
}

// ---------- Fichiers et partage ----------
function renderFiles(el) {
  const s = settings;
  el.append(
    head(t('Fichiers et partage'), t('Ce que chaque compte peut stocker, ce qui est gardé, et ce qui peut sortir de Crafty.')),
    panel(t('Espace'), null, numbersForm([
      { key: 'default_quota', title: t('Quota par défaut'), hint: t('Par compte, anciennes versions et corbeille comprises. Un quota propre à un compte se règle dans Comptes.'), unit: t('Gio'), min: 0, step: 0.5,
        value: +(s.default_quota / GIB).toFixed(2), parse: (v) => Math.round(Number(v) * GIB) },
      { key: 'max_file_size', title: t('Taille maximale d\'un fichier'), hint: t('512 au plus (limite des applications).'), unit: t('Mio'), min: 1, max: 512, value: Math.round(s.max_file_size / MIB), parse: (v) => Math.round(Number(v) * MIB) },
    ], patchSettings)),
    panel(t('Versions et corbeille'), null, numbersForm([
      { key: 'max_versions', title: t('Versions conservées par fichier'), hint: t('Les plus anciennes sont effacées au prochain enregistrement.'), unit: t('versions'), min: 1, max: 100, value: s.max_versions },
      { key: 'autosave_seconds', title: t('Sauvegarde automatique'), hint: t('Délai après une modification (0 = désactivée). Les sauvegardes automatiques qui se suivent ne gardent qu\'une version.'), unit: t('secondes'), min: 0, max: 3600, step: 5, value: s.autosave_seconds },
      { key: 'trash_days', title: t('Corbeille'), hint: t('Durée avant effacement définitif ; 0 = pas de corbeille (suppression immédiate).'), unit: t('jours'), min: 0, max: 365, value: s.trash_days },
    ], patchSettings)),
    panel(t('Partage'), null,
      switchRow(t('Liens de partage'), t('Les comptes peuvent créer un lien public (avec expiration) vers un fichier. Désactiver coupe aussi les liens existants.'), s.sharing_enabled, (v) => patchSettings({ sharing_enabled: v }))));
}

// ---------- Journal ----------
const ACTIONS = { 'auth.login': t('Connexion'), 'auth.logout': t('Déconnexion'), 'auth.setup': t('Création du compte admin'), 'auth.register': t('Inscription'),
  'auth.password': t('Mot de passe changé'), 'file.upload': t('Import'), 'file.save': t('Enregistrement'), 'file.autosave': t('Sauvegarde automatique'), 'file.update': t('Fichier modifié'),
  'file.delete': t('Fichier supprimé'), 'file.restore': t('Version restaurée'), 'folder.create': t('Dossier créé'), 'folder.update': t('Dossier modifié'),
  'folder.delete': t('Dossier supprimé'), 'admin.user.create': t('Compte créé'), 'admin.user.update': t('Compte modifié'),
  'admin.user.delete': t('Compte supprimé'), 'file.trash': t('Mis à la corbeille'), 'folder.trash': t('Dossier à la corbeille'), 'file.untrash': t('Restauré de la corbeille'), 'folder.restore': t('Dossier restauré'), 'share.create': t('Lien de partage créé'), 'share.revoke': t('Lien révoqué'), 'share.access': t('Lien de partage ouvert'), 'admin.settings': t('Réglages modifiés'), 'admin.ai': t('Assistant IA modifié'), 'ai.error': t("Erreur de l'assistant"),
  'auth.2fa.enable': t('Double authentification activée'), 'auth.2fa.disable': t('Double authentification désactivée'), 'auth.2fa.recovery': t('Codes de secours renouvelés'),
  'auth.sso': t('Connexion par Dashy'), 'auth.sso.create': t('Compte créé par Dashy'), 'auth.sso.link': t('Compte lié à Dashy'),
  'auth.kosmy': t('Connexion par Kosmy Board'), 'auth.kosmy.create': t('Compte créé par Kosmy Board'), 'auth.kosmy.link': t('Compte relié à Kosmy Board'),
  'auth.kosmy.unlink': t('Compte délié de Kosmy Board'), 'admin.kosmy': t('Réglages Kosmy Board modifiés'),
  'storage.create': t('Stockage externe ajouté'), 'storage.update': t('Stockage externe modifié'), 'storage.delete': t('Stockage externe retiré'),
  'admin.storage': t('Réglages Google Drive modifiés'), 'file.copy': t('Fichier copié') };
async function renderAudit(el) {
  const rows = await api('/api/admin/audit?limit=200');
  el.append(
    head(t('Journal'), t('200 derniers événements : connexions, fichiers, administration.'), h('button', { class: 'btn', type: 'button', onclick: () => show('audit') }, icon('history'), t('Actualiser'))),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
      h('thead', {}, h('tr', {}, ...[t('Date'), t('Compte'), t('Action'), t('Cible'), t('Détail'), 'IP'].map((x) => h('th', {}, x)))),
      h('tbody', { id: 'audit' }, rows.map((r) => h('tr', {},
        h('td', { class: 'mut when' }, formatDateTime(r.at)), h('td', {}, r.username ?? '—'), h('td', { class: 'when' }, ACTIONS[r.action] || r.action),
        h('td', { class: 'wrap mut' }, r.target ?? ''), h('td', { class: 'wrap mut' }, r.detail ?? ''), h('td', { class: 'mut' }, r.ip ?? '')))))));
}

// ---------- Sections ----------
const show = sectionViewer($('panel'), {
  users: renderUsers,
  access: renderAccess,
  files: renderFiles,
  audit: renderAudit,
  sso: (el) => renderSso(el, { settings, patchSettings }),
  storage: (el) => renderStorage(el, { settings, patchSettings, refresh: () => show('storage') }),
  ai: async (el) => { users = await api('/api/admin/users'); await renderAi(el, { users, refresh: () => show('ai') }); },
  system: renderSystem,
}, { wide: ['users', 'audit'] });

async function main() {
  me = await api('/api/me');
  syncTheme(me);
  apps = me.apps;
  $('account').replaceWith(accountButton(me));
  settings = await api('/api/admin/settings');
  settingsNav({ me, page: 'admin', show, aliases: { settings: 'access' } }); // #settings : ancienne section « Réglages »
}
main().catch((e) => { if (e.status !== 401) toast({ type: 'error', title: t('Chargement impossible'), detail: e.message }); });
