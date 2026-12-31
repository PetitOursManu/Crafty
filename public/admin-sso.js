// Administration → Connexion unique : Kosmy Board (OpenID Connect) et Dashy.
// Kosmy Board : réglages à coller depuis le Board (émetteur, identifiant client, secret en écriture seule), création automatique
// de compte (désactivée par défaut), et les adresses de retour et de lancement à donner au Board.
import { api, h, confirmDialog } from '/ui.js';
import { t } from '/i18n.js';
import { copyButton, head, panel, saved, switchRow } from '/settings-ui.js';

const copyable = (value) => h('span', { class: 'copy-line' }, h('code', {}, value), copyButton(value));

async function kosmyBoardPanel() {
  const box = h('section', { class: 'panel' });
  const render = (k) => {
    const issuer = h('input', { type: 'text', inputmode: 'url', name: 'issuer', value: k.issuer, placeholder: 'https://board.mondomaine.fr/oidc', spellcheck: false, autocomplete: 'off' });
    const clientId = h('input', { type: 'text', name: 'clientId', value: k.clientId, spellcheck: false, autocomplete: 'off' });
    const secret = h('input', { type: 'password', name: 'clientSecret', autocomplete: 'new-password',
      placeholder: k.hasSecret ? t('Enregistré : laisser vide pour le garder') : '' });
    const errEl = h('div', { class: 'error-text', role: 'alert' });
    const save = async (body, done) => {
      try { render(await api('/api/admin/kosmy-board', { method: 'PUT', body })); saved(done); }
      catch (e) { errEl.textContent = e.message; }
    };
    const form = h('form', { class: 'form', novalidate: true },
      h('label', { class: 'field' }, t('Émetteur (issuer)'), issuer),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, t('Identifiant client'), clientId),
        h('label', { class: 'field' }, t('Secret client'), secret, h('span', { class: 'hint' }, t('Montré une seule fois par le Board. Jamais réaffiché ici.')))),
      errEl,
      h('div', { class: 'row-actions' },
        h('button', { class: 'btn primary', type: 'submit' }, t('Enregistrer')),
        k.hasSecret && h('button', { class: 'btn danger', type: 'button', onclick: async () => {
          if (await confirmDialog({ title: t('Désactiver la connexion avec Kosmy Board ?'), danger: true, confirm: t('Désactiver'),
            message: t('Le secret client est effacé. Les comptes restent reliés : il suffira de coller un nouveau secret pour réactiver.') })) {
            await save({ clearSecret: true }, t('Connexion avec Kosmy Board désactivée.'));
          }
        } }, t('Désactiver'))));
    form.onsubmit = (e) => {
      e.preventDefault();
      errEl.textContent = '';
      save({ issuer: issuer.value, clientId: clientId.value, clientSecret: secret.value }, t('Réglages enregistrés.'));
    };
    box.replaceChildren(...[
      h('h2', {}, 'Kosmy Board'),
      h('p', { class: 'mut lead' }, h('span', { class: `badge${k.enabled ? ' ok' : ''}` }, k.enabled ? t('activée') : t('non réglée')), ' ',
        t('Dans le Board : Modifier → Connexion unique sur l\'espace Crafty, puis collez ici l\'émetteur, l\'identifiant et le secret. Les comptes se relient par l\'identifiant du Board, jamais par l\'e-mail.')),
      h('dl', { class: 'kv' },
        h('dt', {}, t('Adresse de retour')), h('dd', {}, copyable(k.redirectUri)),
        h('dt', {}, t('Adresse de lancement')), h('dd', {}, copyable(k.loginUri))),
      k.publicOrigin ? null : h('p', { class: 'mut' }, t('Adresses déduites de cette page. Derrière un proxy, réglez PUBLIC_ORIGIN pour les fixer.')),
      k.secretsEncrypted ? null : h('p', {}, h('span', { class: 'badge warn' }, t('en clair')), ' ', t('CRAFTY_SECRET n\'est pas défini : le secret client est gardé en clair dans la base.')),
      form,
      switchRow(t('Création automatique de compte'), t('Un compte Kosmy Board inconnu obtient un compte Crafty (simple utilisateur) à sa première connexion. Sinon, seuls les comptes reliés peuvent se connecter.'),
        k.createAccounts, (v) => api('/api/admin/kosmy-board', { method: 'PUT', body: { createAccounts: v } }))].filter(Boolean));
  };
  render(await api('/api/admin/kosmy-board'));
  return box;
}

export async function renderSso(el, { settings, patchSettings }) {
  const [board, s] = await Promise.all([kosmyBoardPanel(), api('/api/admin/system')]);
  el.append(
    head(t('Connexion unique'), t('Se connecter à Crafty avec un compte d\'un autre service. Chacun relie le sien dans Paramètres → Connexion et sécurité.')),
    board,
    s.sso.dashy
      ? panel('Dashy', null,
        h('dl', { class: 'kv' }, h('dt', {}, t('État')), h('dd', {}, h('span', { class: 'badge ok' }, t('activée'))), h('dt', {}, 'Dashy'), h('dd', {}, h('code', {}, s.sso.dashyUrl)),
          h('dt', {}, t('Adresse de retour à autoriser dans Dashy')), h('dd', {}, copyable(s.sso.callback))),
        switchRow(t('Comptes créés par Dashy'), t("Une identité Dashy inconnue obtient un compte Crafty à sa première connexion (administrateur si elle l'est dans Dashy). Sinon, seuls les comptes déjà liés peuvent se connecter avec Dashy."),
          settings.sso_create_accounts, (v) => patchSettings({ sso_create_accounts: v })))
      : panel('Dashy', null, h('p', { class: 'mut' }, t('Désactivée. Pour l\'activer : SSO_SHARED_SECRET (le même que dans Dashy), SSO_DASHY_URL et PUBLIC_ORIGIN dans l\'environnement du conteneur (docs/DEPLOIEMENT.md).'))));
}
