// Administration de Correcty (voir src/correcty.js) : activation, adresse du serveur Correcty, jeton d'accès (gardé sur le
// serveur, jamais réaffiché), comptes autorisés, essai de la connexion.
import { api, h, icon, toast } from '/ui.js';
import { t } from '/i18n.js';

const LLM_LABELS = { ok: t('IA prête'), disabled: t('IA désactivée sur Correcty'), misconfigured: t('IA mal configurée sur Correcty'), unavailable: t('IA indisponible pour le moment') };

export async function renderCorrecty(root, users) {
  let c;
  try { c = await api('/api/admin/correcty'); } catch (e) { root.replaceChildren(h('p', { class: 'error-text' }, e.message)); return; }
  const enabled = h('input', { type: 'checkbox', role: 'switch', checked: c.enabled });
  const url = h('input', { type: 'text', inputmode: 'url', value: c.url, placeholder: 'https://correcty.example.com', spellcheck: false, autocomplete: 'off' });
  const token = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: false,
    placeholder: c.hasToken ? t('Jeton enregistré : laisser vide pour le garder') : c.tokenUnreadable ? t('Jeton illisible (CRAFTY_SECRET changé) : le ressaisir') : t('APP_ACCESS_TOKEN de Correcty') });
  let removeToken = false;
  const removeBtn = h('button', { type: 'button', class: 'btn sm ghost danger', hidden: !c.hasToken,
    onclick: () => { removeToken = true; removeBtn.hidden = true; token.placeholder = t('Jeton retiré à l\'enregistrement'); } }, t('Retirer le jeton'));
  const everyone = h('input', { type: 'radio', name: 'cy-who', checked: c.everyone });
  const chosen = h('input', { type: 'radio', name: 'cy-who', checked: !c.everyone });
  const userBoxes = users.filter((u) => u.role !== 'admin').map((u) => {
    const cb = h('input', { type: 'checkbox', value: String(u.id), checked: c.users.includes(u.id) });
    return { cb, el: h('label', { class: 'chip-check' }, cb, u.username, u.disabled ? h('span', { class: 'mut' }, ' ' + t('(désactivé)')) : null) };
  });
  const userList = h('div', { class: 'chips' }, ...userBoxes.map((b) => b.el), userBoxes.length ? null : h('span', { class: 'mut' }, t('Aucun autre compte.')));
  const syncWho = () => { userList.hidden = everyone.checked; };
  everyone.onchange = chosen.onchange = syncWho; syncWho();
  const badge = h('span', { class: `badge${c.ready ? ' ok' : ''}` }, c.ready ? t('Prêt') : c.enabled ? t('Incomplet') : t('Désactivé'));
  const result = h('span', { class: 'mut ai-test', role: 'status' });
  const errEl = h('div', { class: 'error-text', role: 'alert' });

  async function save(quiet = false) {
    const body = { enabled: enabled.checked, url: url.value.trim(), everyone: everyone.checked,
      users: userBoxes.filter((b) => b.cb.checked).map((b) => Number(b.cb.value)),
      ...(token.value.trim() ? { token: token.value.trim() } : removeToken ? { token: '' } : {}) };
    try {
      c = await api('/api/admin/correcty', { method: 'PUT', body });
      errEl.textContent = '';
      if (!quiet) { toast({ title: t('Correcty enregistré.') }); return renderCorrecty(root, users); }
      token.value = '';
    } catch (e) { errEl.textContent = e.message; throw e; }
  }
  const test = h('button', { type: 'button', class: 'btn sm', onclick: async () => {
    result.classList.remove('error-text');
    result.textContent = t('Essai…');
    try {
      await save(true);
      const r = await api('/api/admin/correcty/test', { method: 'POST' });
      result.textContent = t('Connexion réussie en {ms} ms. LanguageTool : {lt}. {llm}. Limite : {max} caractères par texte.', {
        ms: r.ms, lt: r.languagetool === 'ok' ? t('prêt') : t('indisponible'), llm: LLM_LABELS[r.llm] || r.llm, max: r.maxTextLength });
    } catch (e) { result.textContent = e.message; result.classList.add('error-text'); }
  } }, t('Tester la connexion'));

  const form = h('form', { class: 'settings', onsubmit: (e) => { e.preventDefault(); save().catch(() => {}); } },
    c.encrypted ? null : h('div', { class: 'card warn' }, icon('key'), h('div', {}, h('strong', {}, t('Jeton non chiffré. ')),
      t('Il est gardé en clair dans la base. Définissez la variable d\'environnement CRAFTY_SECRET (longue valeur aléatoire) puis ressaisissez le jeton.'))),
    h('div', { class: 'card' }, h('h3', {}, t('Serveur Correcty'), ' ', badge),
      h('label', { class: 'switch-row' }, h('div', {}, h('strong', {}, t('Correcty activé')),
        h('div', { class: 'mut' }, t('Bouton « Correcty » dans la barre des applications de texte (WordCraft, MailCraft, DeckCraft).'))),
        h('span', { class: 'switch' }, enabled, h('span'))),
      h('label', { class: 'field' }, t('Adresse'), url,
        h('span', { class: 'hint' }, t('Adresse de votre serveur Correcty, vue depuis le serveur Crafty (https://…, ou http://nom-du-service:3000 sur le même réseau Docker).'))),
      h('label', { class: 'field' }, t('Jeton d\'intégration'), token,
        h('span', { class: 'hint' }, t('Un des jetons de APP_ACCESS_TOKEN sur Correcty (un jeton dédié à Crafty est conseillé). Gardé sur le serveur, jamais renvoyé au navigateur.')), removeBtn),
      h('div', { class: 'row ai-test-row' }, test, result)),
    h('div', { class: 'card' }, h('h3', {}, t('Accès')),
      h('div', { class: 'field-set' }, h('strong', {}, t('Comptes autorisés')), h('div', { class: 'mut' }, t('Les administrateurs y ont toujours droit. Jamais en mode invité.')),
        h('label', { class: 'radio' }, everyone, t('Tous les comptes')), h('label', { class: 'radio' }, chosen, t('Seulement ces comptes :')), userList)),
    h('div', { class: 'card' }, h('h3', {}, t('Confidentialité')),
      h('p', { class: 'mut' }, t('La correction (LanguageTool) reste sur votre serveur Correcty. « Relecture IA » et « Reformuler » envoient le texte au fournisseur d\'IA réglé sur Correcty. Crafty ne conserve ni ne journalise aucun texte.'))),
    errEl, h('div', {}, h('button', { class: 'btn primary', type: 'submit' }, t('Enregistrer'))));
  root.replaceChildren(form);
}
