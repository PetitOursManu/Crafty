// Composants des réglages, communs aux paramètres du compte et à l'administration : en-tête de section, panneau, ligne de
// réglage. Une seule règle d'enregistrement partout : un interrupteur, un choix ou une case s'applique tout de suite ; ce qui
// se tape s'enregistre avec le bouton de son panneau, actif seulement quand quelque chose a changé.
import { h, toast, appTile } from '/ui.js';
import { t } from '/i18n.js';

export const head = (title, lead, action) => h('div', { class: 'set-head' }, h('div', {}, h('h1', {}, title), lead ? h('p', { class: 'mut' }, lead) : null), action);
export const panel = (title, lead, ...kids) => h('section', { class: 'panel' }, title ? h('h2', {}, title) : null, lead ? h('p', { class: 'mut lead' }, lead) : null, ...kids);
export const row = (title, hint, control) => h('div', { class: 'set-row stack' }, h('div', { class: 'set-txt' }, h('strong', {}, title), hint ? h('div', { class: 'mut' }, hint) : null), h('div', { class: 'set-ctl' }, control));

// Une seule notification « enregistré » à la fois : plusieurs réglages d'affilée n'en empilent pas.
let note = null;
export function saved(title = t('Réglages enregistrés.')) { note?.close(); note = toast({ title, timeout: 2500 }); }
export const failed = (title = t('Modification impossible')) => (e) => toast({ type: 'error', title, detail: e.message });

// Enregistrements immédiats l'un après l'autre : le dernier geste est bien le dernier écrit.
let chain = Promise.resolve();
export const inOrder = (fn) => (chain = chain.catch(() => {}).then(fn));

// Interrupteur appliqué tout de suite ; refusé par le serveur, il revient à sa position. onChange(v) : une fois enregistré.
export function switchRow(title, hint, checked, save, onChange = () => {}) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked });
  input.onchange = () => {
    const v = input.checked;
    inOrder(() => save(v)).then(() => { saved(); onChange(v); }, (e) => { input.checked = !v; failed()(e); });
  };
  return h('label', { class: 'set-row' }, h('div', { class: 'set-txt' }, h('strong', {}, title), h('div', { class: 'mut' }, hint)), h('span', { class: 'switch' }, input, h('span')));
}

// Champs numériques d'un panneau : [{ key, title, hint, unit, min, max, step, value, parse }] ; save(corps) reçoit tous les champs.
export function numbersForm(fields, save) {
  const inputs = fields.map((f) => h('input', { type: 'number', min: f.min, max: f.max, step: f.step ?? 1, value: String(f.value), required: true }));
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const btn = h('button', { class: 'btn primary', type: 'submit', disabled: true }, t('Enregistrer'));
  let initial = inputs.map((i) => i.value);
  const sync = () => { btn.disabled = inputs.every((x, i) => x.value === initial[i]); };
  return h('form', { oninput: sync, onsubmit: async (e) => {
    e.preventDefault();
    errEl.textContent = '';
    try {
      await inOrder(() => save(Object.fromEntries(fields.map((f, i) => [f.key, (f.parse || Number)(inputs[i].value)]))));
      initial = inputs.map((x) => x.value); sync();
      saved();
    } catch (err) { errEl.textContent = err.message; }
  } },
  ...fields.map((f, i) => h('label', { class: 'set-row stack' }, h('div', { class: 'set-txt' }, h('strong', {}, f.title), h('div', { class: 'mut' }, f.hint)),
    h('div', { class: 'set-ctl' }, inputs[i], h('span', { class: 'unit' }, f.unit)))),
  h('div', { class: 'panel-foot' }, btn, errEl));
}

// Toutes les applications, ou seulement certaines. onChange(valeur) : appelé à chaque changement (sinon lire value()).
export function appsChooser(apps, name, all, selected = [], onChange = null) {
  const allRadio = h('input', { type: 'radio', name, checked: all });
  const someRadio = h('input', { type: 'radio', name, checked: !all });
  const boxes = apps.map((a) => h('input', { type: 'checkbox', value: a.slug, checked: selected.includes(a.slug) }));
  const list = h('div', { class: 'app-checks' }, apps.map((a, i) => h('label', { class: 'check' }, boxes[i], appTile(a, 'app-tile mini'), a.name)));
  const value = () => ({ allApps: allRadio.checked, apps: boxes.filter((b) => b.checked).map((b) => b.value) });
  const sync = () => { list.hidden = allRadio.checked; };
  sync();
  return {
    el: h('div', { class: 'choice', onchange: () => { sync(); onChange?.(value()); } }, h('label', { class: 'check' }, allRadio, t('Toutes les applications (y compris celles ajoutées plus tard)')),
      h('label', { class: 'check' }, someRadio, t('Seulement celles-ci :')), list),
    value,
  };
}

// Bouton « Copier » d'une adresse ou d'un mot de passe.
export function copyButton(value, onFail = () => toast({ type: 'error', title: t('Copie impossible') }), cls = 'btn ghost sm') {
  const btn = h('button', { class: cls, type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(value); btn.textContent = t('Copié'); setTimeout(() => { btn.textContent = t('Copier'); }, 1500); } catch { onFail(); }
  } }, t('Copier'));
  return btn;
}

// Sections d'une page : { id: async (el) => … }. Une section qui répond après un changement de section n'est pas affichée.
export function sectionViewer(root, sections, { wide = [] } = {}) {
  let seq = 0;
  return async function show(id) {
    const my = ++seq, el = h('div', { hidden: true });
    try { await sections[id](el); } catch (e) { el.replaceChildren(h('p', { class: 'error-text' }, `${t('Chargement impossible')} : ${e.message}`)); }
    if (my !== seq) return;
    root.classList.toggle('wide', wide.includes(id));
    root.dataset.section = id;
    root.replaceChildren(...el.childNodes);
  };
}
