// Administration → Assistant IA (voir src/ai.js) : activation et comptes autorisés, fournisseurs (une ligne chacun ; adresse, clé
// jamais réaffichée, modèle, effort et essai dans une fenêtre), limites, consommation des 30 derniers jours.
import { api, h, icon, dialog } from '/ui.js';
import { t, locale } from '/i18n.js';
import { failed, head, inOrder, numbersForm, panel, row, saved, switchRow } from '/settings-ui.js';

const EFFORT_LABELS = { auto: t('Auto (défaut du modèle)'), off: t('Désactivée'), low: t('Faible'), medium: t('Moyenne'), high: t('Élevée') };
// Le serveur accepte un corps partiel : seuls les réglages envoyés changent.
const put = (body) => api('/api/admin/ai', { method: 'PUT', body });

export async function renderAi(el, { users, refresh }) {
  const [c, usage] = await Promise.all([api('/api/admin/ai'), api('/api/admin/ai/usage').catch(() => [])]);

  // Comptes autorisés : tous, ou une liste (les administrateurs toujours).
  const everyone = h('input', { type: 'radio', name: 'ai-who', checked: c.everyone });
  const chosen = h('input', { type: 'radio', name: 'ai-who', checked: !c.everyone });
  const boxes = users.filter((u) => u.role !== 'admin').map((u) => {
    const cb = h('input', { type: 'checkbox', checked: c.users.includes(u.id) });
    return { id: u.id, cb, el: h('label', { class: 'chip-check' }, cb, u.username, u.disabled ? h('span', { class: 'mut' }, t('(désactivé)')) : null) };
  });
  const list = h('div', { class: 'chips', hidden: c.everyone }, ...boxes.map((b) => b.el), boxes.length ? null : h('span', { class: 'mut' }, t('Aucun autre compte.')));
  const who = h('div', { class: 'choice', onchange: () => {
    list.hidden = everyone.checked;
    inOrder(() => put({ everyone: everyone.checked, users: boxes.filter((b) => b.cb.checked).map((b) => b.id) })).then(() => saved(), failed());
  } }, h('label', { class: 'check' }, everyone, t('Tous les comptes')), h('label', { class: 'check' }, chosen, t('Seulement ces comptes :')), list);

  const ready = c.providers.filter((p) => p.ready);
  const defaultSel = h('select', { 'aria-label': t('Fournisseur par défaut'), onchange: () => inOrder(() => put({ defaultProvider: defaultSel.value || null })).then(() => saved(), failed()) },
    h('option', { value: '' }, t('— premier fournisseur prêt —')), ...ready.map((p) => h('option', { value: p.id, selected: p.id === c.defaultProvider }, p.label)));
  // Prêts d'abord, puis activés mais incomplets, puis les autres dans leur ordre.
  const rank = (p) => (p.ready ? 0 : p.enabled ? 1 : 2);
  const providers = [...c.providers].sort((a, b) => rank(a) - rank(b)).map((p) => h('li', {}, h('strong', {}, p.label), h('span', { class: 'model' }, p.model || '—'),
    h('span', { class: `badge${p.ready ? ' ok' : p.enabled ? ' warn' : ''}` }, p.ready ? t('Prêt') : p.enabled ? t('Incomplet') : t('Désactivé')),
    h('button', { type: 'button', class: 'btn sm', 'aria-label': t('Régler {name}', { name: p.label }), onclick: () => providerDialog(p, c.efforts, refresh) }, t('Régler…'))));

  el.append(...[
    head(t('Assistant IA'), t('Un modèle de langage qui range les fichiers et pilote les applications. Les conversations ne sont pas conservées.')),
    c.encrypted ? null : h('div', { class: 'notice' }, icon('key'), h('div', {}, h('strong', {}, t('Clés non chiffrées. ')),
      t('Elles sont gardées en clair dans la base. Définissez la variable d\'environnement CRAFTY_SECRET (longue valeur aléatoire) puis ressaisissez les clés.'))),
    panel(t('Accès'), null,
      switchRow(t('Assistant activé'), t('Bouton « Assistant » sur l\'accueil et dans la barre du haut de chaque application.'), c.enabled, (v) => put({ enabled: v })),
      h('div', { class: 'set-row stack top' }, h('div', { class: 'set-txt' }, h('strong', {}, t('Comptes autorisés')), h('div', { class: 'mut' }, t('Les administrateurs y ont toujours droit.')), h('div', { class: 'set-sub' }, who)))),
    panel(t('Fournisseurs'), t('Il en faut au moins un prêt : activé, avec un modèle et sa clé.'),
      row(t('Fournisseur par défaut'), t('Les comptes peuvent choisir parmi les fournisseurs prêts.'), defaultSel),
      h('ul', { class: 'providers' }, ...providers)),
    panel(t('Limites'), null, numbersForm([
      { key: 'maxPerHour', title: t('Échanges par heure et par compte'), hint: t('Chaque étape d\'une demande compte pour un échange.'), unit: t('échanges'), min: 1, max: 10000, value: c.maxPerHour },
      { key: 'maxSteps', title: t('Étapes par demande'), hint: t('Appels d\'outils enchaînés avant de rendre la main.'), unit: t('étapes'), min: 1, max: 100, value: c.maxSteps },
    ], put)),
    panel(t('Consommation (30 derniers jours)'), null, usage.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'table compact' },
      h('thead', {}, h('tr', {}, ...[t('Compte'), t('Fournisseur'), t('Échanges'), t('Jetons envoyés'), t('Jetons reçus')].map((x) => h('th', {}, x)))),
      h('tbody', {}, usage.map((r) => h('tr', {}, h('td', {}, r.username), h('td', {}, c.providers.find((p) => p.id === r.provider)?.label || r.provider),
        h('td', {}, r.requests.toLocaleString(locale)), h('td', {}, r.prompt_tokens.toLocaleString(locale)), h('td', {}, r.completion_tokens.toLocaleString(locale)))))))
      : h('p', { class: 'mut' }, t('Aucun échange.'))),
  ].filter(Boolean));
}

function providerDialog(p, efforts, refresh) {
  const on = h('input', { type: 'checkbox', role: 'switch', checked: p.enabled });
  const model = h('input', { type: 'text', value: p.model, placeholder: p.suggestedModel ? t('ex. {model}', { model: p.suggestedModel }) : t('identifiant du modèle'), spellcheck: false });
  const effort = h('select', {}, ...efforts.map((e) => h('option', { value: e, selected: e === p.effort }, EFFORT_LABELS[e] || e)));
  const baseUrl = h('input', { type: 'text', inputmode: 'url', value: p.baseUrl, placeholder: p.defaultBaseUrl || 'https://…/v1', spellcheck: false });
  const key = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: false,
    placeholder: p.hasKey ? t('Clé enregistrée : laisser vide pour la garder') : p.keyUnreadable ? t('Clé illisible (CRAFTY_SECRET changé) : la ressaisir') : (['ollama', 'custom'].includes(p.id) ? t('Facultative') : t('Clé API')) });
  let removeKey = false, changed = false;
  const removeBtn = h('button', { type: 'button', class: 'btn sm ghost danger', hidden: !p.hasKey, onclick: () => { removeKey = true; removeBtn.hidden = true; key.placeholder = t('Clé retirée à l\'enregistrement'); } }, t('Retirer la clé'));
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const result = h('p', { class: 'mut ai-test', role: 'status' });
  const save = async () => {
    errEl.textContent = '';
    await inOrder(() => put({ providers: { [p.id]: { enabled: on.checked, baseUrl: baseUrl.value.trim(), model: model.value.trim(), effort: effort.value,
      ...(key.value.trim() ? { apiKey: key.value.trim() } : removeKey ? { apiKey: '' } : {}) } } }));
    changed = true;
  };
  // L'essai porte sur ce qui est enregistré : enregistrer d'abord, et rester dans la fenêtre pour lire la réponse.
  const test = h('button', { type: 'button', class: 'btn grow', onclick: async () => {
    test.disabled = true; result.textContent = '';
    try {
      await save();
      result.textContent = t('Essai…');
      const r = await api('/api/admin/ai/test', { method: 'POST', body: { provider: p.id } });
      result.textContent = t('Réponse en {ms} ms ({model}) : « {answer} »', { ms: r.ms, model: r.model, answer: r.answer });
    } catch (e) { result.textContent = ''; errEl.textContent = e.message; } finally { test.disabled = false; }
  } }, t('Enregistrer et essayer'));
  const dlg = dialog({ title: p.label, wide: true,
    body: h('div', { class: 'form' },
      h('label', { class: 'set-row' }, h('div', { class: 'set-txt' }, h('strong', {}, t('Activé'))), h('span', { class: 'switch' }, on, h('span'))),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, t('Modèle'), model, h('span', { class: 'hint' }, p.id === 'openrouter' ? t('Identifiant OpenRouter, ex. anthropic/claude-sonnet-4.5. Choisir un modèle qui sait appeler des outils.') : t('Choisir un modèle qui sait appeler des outils (function calling).'))),
        h('label', { class: 'field' }, t('Effort (réflexion)'), effort, h('span', { class: 'hint' }, t('Ignoré par les modèles qui ne le prennent pas en charge.')))),
      h('label', { class: 'field' }, t('Clé API'), key, h('span', { class: 'hint' }, t('Gardée sur le serveur, jamais renvoyée au navigateur.'))),
      h('div', { hidden: !p.hasKey }, removeBtn),
      h('label', { class: 'field' }, t('Adresse'), baseUrl, h('span', { class: 'hint' }, t('Vide : {url}', { url: p.defaultBaseUrl || t('à renseigner') }))),
      errEl, result),
    actions: [test, h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, t('Enregistrer'))],
    onClose: () => { if (changed) refresh(); } });
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    try { await save(); saved(); dlg.close('done'); } catch (x) { errEl.textContent = x.message; }
  });
}
