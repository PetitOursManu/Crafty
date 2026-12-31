// Paramètres du compte : identité et espace, apparence, connexion et sécurité, stockages externes.
import { api, h, icon, toast, accountButton, syncTheme, changePasswordDialog, logout, setTheme, THEMES } from '/ui.js';
import { t, lang, translateDom } from '/i18n.js';
import { mountShell, settingsNav, usageMeter } from '/shell.js';
import { head, panel, row, sectionViewer } from '/settings-ui.js';
import { storagesPanel } from '/storages.js';

translateDom();
mountShell();
const root = document.getElementById('panel');
let me;
const loadFailed = (e) => toast({ type: 'error', title: t('Chargement impossible'), detail: e.message });

function account(el) {
  const u = me.user;
  el.append(
    head(t('Compte')),
    h('section', { class: 'panel' }, h('div', { class: 'me' }, h('span', { class: 'avatar', 'aria-hidden': 'true' }, u.username.slice(0, 1).toUpperCase()),
      h('div', {}, h('strong', {}, u.username), h('span', { class: 'mut' }, u.role === 'admin' ? t('Administrateur') : t('Utilisateur'))),
      h('button', { type: 'button', class: 'btn', onclick: () => logout(me) }, icon('logout'), t('Se déconnecter')))),
    panel(t('Espace utilisé'), t('Vos fichiers, leurs anciennes versions, la corbeille et les données des applications.'), h('div', { class: 'usage' }, ...usageMeter(me.usage))));
}

function appearance(el) {
  const choice = window.craftTheme.get();
  const pics = { light: ['l'], dark: ['d'], system: ['l', 'd'] };
  el.append(
    head(t('Apparence')),
    panel(t('Thème'), t('Suit votre compte d\'un navigateur à l\'autre, et s\'applique aussi aux applications qui le permettent.'),
      h('div', { class: 'themes', role: 'radiogroup', 'aria-label': t('Thème') }, ...THEMES.map((th) => h('label', { class: 'theme-opt' },
        h('span', { class: `theme-pic ${th.id}`, 'aria-hidden': 'true' }, ...pics[th.id].map((c) => h('i', { class: c }))),
        h('span', { class: 'check' }, h('input', { type: 'radio', name: 'theme', value: th.id, checked: th.id === choice, onchange: () => setTheme(th.id) }), th.label))))),
    panel(t('Langue'), null, row(lang === 'fr' ? 'Français' : 'English', t('Celle de votre navigateur : français, sinon anglais. Elle se change dans les réglages du navigateur.'), null)));
}

function security(el) {
  const u = me.user;
  const refresh = async () => { me = await api('/api/me'); show('security'); };
  const twoFactor = () => import('/account.js').then((m) => m.twoFactorDialog()).then((dlg) => dlg.addEventListener('close', () => refresh().catch(loadFailed))).catch(loadFailed);
  const linkFailed = (title) => (e) => toast({ type: 'error', title, detail: e.message });
  const kosmy = (u.kosmyBoard || u.kosmy) && row('Kosmy Board', u.kosmy ? t('« Se connecter avec Kosmy Board » ouvre ce compte.') : t('Reliez votre compte pour vous connecter sans mot de passe depuis Kosmy Board.'),
    !u.kosmy ? h('button', { type: 'button', class: 'btn', onclick: () => import('/account.js').then((m) => m.startKosmyLink()).catch(linkFailed(t('Liaison avec Kosmy Board impossible'))) }, t('Relier à Kosmy Board'))
      : [h('span', { class: 'badge ok' }, t('relié')), u.hasPassword !== false && h('button', { type: 'button', class: 'btn', onclick: () => import('/account.js').then((m) => m.kosmyUnlinkDialog()).catch(loadFailed) }, t('Délier de Kosmy Board…'))]);
  const dashy = (u.ssoDashy || u.dashy) && row('Dashy', u.dashy ? t('« Se connecter avec Dashy » ouvre ce compte. Seul l\'administrateur peut le délier.') : t('Liez votre compte pour vous connecter avec Dashy.'),
    u.dashy ? h('span', { class: 'badge ok' }, t('relié'))
      : h('button', { type: 'button', class: 'btn', onclick: () => import('/account.js').then((m) => m.startDashy({ link: true })).catch(linkFailed(t('Liaison avec Dashy impossible'))) }, t('Lier mon compte Dashy')));
  el.append(...[
    head(t('Connexion et sécurité')),
    u.hasPassword === false
      ? panel(t('Connexion'), t('Ce compte n\'a pas de mot de passe : vous vous connectez par un service relié. L\'administrateur peut vous donner un mot de passe provisoire.'))
      : panel(t('Connexion'), null,
        row(t('Mot de passe'), t('Le changer ferme vos autres sessions.'), h('button', { type: 'button', class: 'btn', onclick: changePasswordDialog }, icon('key'), t('Changer le mot de passe'))),
        row(t('Double authentification'), t('Un code de votre téléphone, en plus du mot de passe.'),
          [u.twoFactor ? h('span', { class: 'badge ok' }, t('Active')) : h('span', { class: 'badge' }, t('Inactive')), h('button', { type: 'button', class: 'btn', onclick: twoFactor }, icon('shield'), u.twoFactor ? t('Gérer…') : t('Activer…'))])),
    kosmy || dashy ? panel(t('Comptes reliés'), null, kosmy || null, dashy || null) : null,
  ].filter(Boolean));
}

async function storages(el) {
  const body = h('div', { class: 'page-part' });
  el.append(head(t('Stockages externes'), t('Vos fichiers restent sur ces stockages ; Crafty les ouvre et les enregistre pour vous. Pas de versions ni de corbeille Crafty : celles du stockage s\'appliquent.')), body);
  await storagesPanel(body, { me });
}

const show = sectionViewer(root, { account, appearance, security, storages });
async function main() {
  me = await api('/api/me');
  syncTheme(me);
  document.getElementById('account').replaceWith(accountButton(me));
  // Thème changé depuis le menu du compte : le choix affiché suit.
  window.addEventListener('craft-theme-change', (e) => { const r = root.querySelector(`input[name=theme][value="${e.detail}"]`); if (r) r.checked = true; });
  settingsNav({ me, page: 'settings', show });
}
main().catch((e) => { if (e.status !== 401) loadFailed(e); });
