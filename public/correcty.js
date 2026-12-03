// Correcty dans la barre des applications de texte (tools: "correcty" dans apps.json ; serveur : src/correcty.js).
// Deux sources de texte :
// - document (WordCraft, API window.wordcraft) : paragraphes lus par docInspect(), fautes placées dans le document par
//   select.range (positions en octets UTF-8, vérifié sur 0.19.1), « Accepter » = sélection puis text.insert (la mise en
//   forme du reste est gardée) ; refusé si le paragraphe a changé depuis la vérification ;
// - texte (autres applications, sans accès à leur texte) : une zone où coller ou écrire, puis copier le résultat.
// Le navigateur ne parle qu'à Crafty (/api/correcty/*) ; le jeton de Correcty reste sur le serveur.
import { api, h, icon } from '/ui.js';
import { t } from '/i18n.js';

const CATS = { orthographe: t('Orthographe'), grammaire: t('Grammaire'), ponctuation: t('Ponctuation'), typographie: t('Typographie'), style: t('Style'), autre: t('Autre') };
const MODES = { corriger: t('Corriger'), clair: t('Plus clair'), falc: t('FALC'), formel: t('Formel'), amical: t('Amical'), concis: t('Concis') };
const enc = new TextEncoder();
const bytes = (s) => enc.encode(s).length;

// Regroupe des paragraphes en textes d'au plus `max` caractères (séparés par une ligne vide) ; un paragraphe trop long
// est laissé de côté (compté dans `skipped`).
export function chunkParagraphs(paras, max) {
  const chunks = [];
  let cur = null, skipped = 0;
  for (const p of paras) {
    if (!p.text.trim()) continue;
    if (p.text.length > max) { skipped++; continue; }
    if (!cur || cur.text.length + 2 + p.text.length > max) { cur = { text: '', parts: [] }; chunks.push(cur); }
    if (cur.text) cur.text += '\n\n';
    cur.parts.push({ ...p, start: cur.text.length });
    cur.text += p.text;
  }
  return { chunks, skipped };
}
// Faute d'un texte regroupé → faute d'un paragraphe (offset relatif au paragraphe), ou null si elle déborde.
export function placeError(chunk, e) {
  const part = chunk.parts.findLast((p) => p.start <= e.offset);
  if (!part || e.offset + e.length > part.start + part.text.length) return null;
  return { ...e, block: part.index, path: part.path, text: part.text, offset: e.offset - part.start };
}

// ---------- Sources ----------
function docSource(getApi) {
  const a = () => getApi();
  const read = async () => (await a().docInspect()).blocks.filter((b) => b.type === 'paragraph' && typeof b.text === 'string')
    .map((b) => ({ index: b.index, path: [b.index], text: b.text }));
  const pos = (path, s, off) => ({ story: 'body', path, off: bytes(s.slice(0, off)) });
  const current = async (e) => (await a().docInspect()).blocks.find((b) => b.index === e.block)?.text;
  return {
    kind: 'doc', read,
    async select(e) { await a().execute('select.range', { anchor: pos(e.path, e.text, e.offset), focus: pos(e.path, e.text, e.offset + e.length) }); },
    async replace(e, rep) {
      if ((await current(e)) !== e.text) throw new Error(t('Le paragraphe a changé depuis la vérification : vérifiez à nouveau.'));
      await this.select(e);
      await a().execute('text.insert', { text: rep });
      return e.text.slice(0, e.offset) + rep + e.text.slice(e.offset + e.length);
    },
    async selection() {
      const s = (await a().docInspect()).selection;
      return s?.text ? { text: s.text, anchor: s.anchor, focus: s.focus } : null;
    },
    async replaceSelection(sel, text) {
      const s = (await a().docInspect()).selection;
      if (!s || s.text !== sel.text || JSON.stringify([s.anchor, s.focus]) !== JSON.stringify([sel.anchor, sel.focus]))
        throw new Error(t('La sélection a changé : sélectionnez à nouveau le passage.'));
      const lines = text.replace(/\r/g, '').replace(/\n{2,}/g, '\n').replace(/\n+$/, '');
      await a().execute('text.insert', lines.includes('\n') ? { text: lines, paragraphs: true } : { text: lines });
    },
  };
}
function textSource(area) {
  return {
    kind: 'text',
    read: async () => [{ index: 0, path: [0], text: area.value }],
    async select(e) { area.focus(); area.setSelectionRange(e.offset, e.offset + e.length); },
    async replace(e, rep) {
      if (area.value !== e.text) throw new Error(t('Le texte a changé depuis la vérification : vérifiez à nouveau.'));
      area.setRangeText(rep, e.offset, e.offset + e.length, 'end');
      return area.value;
    },
    async selection() {
      const { selectionStart: s, selectionEnd: en, value } = area;
      return s !== en ? { text: value.slice(s, en), start: s, end: en } : value.trim() ? { text: value, start: 0, end: value.length, all: true } : null;
    },
    async replaceSelection(sel, text) {
      if (area.value.slice(sel.start, sel.end) !== sel.text) throw new Error(t('Le texte a changé : relancez la reformulation.'));
      area.setRangeText(text, sel.start, sel.end, 'select');
    },
  };
}

// ---------- Panneau ----------
export async function mountCorrecty(button, { slug, api: getApi }) {
  let conf;
  try { conf = await api('/api/correcty'); } catch { return; }
  if (!conf.available) return;
  const hasDoc = () => typeof getApi()?.docInspect === 'function' && slug === 'wordcraft';
  const area = h('textarea', { class: 'cy-area', rows: 6, spellcheck: false, 'aria-label': t('Texte à corriger'), placeholder: t('Collez ou écrivez votre texte ici, puis vérifiez-le.'), maxlength: conf.maxTextLength });
  const src = () => (hasDoc() ? docSource(getApi) : textSource(area));
  const status = h('p', { class: 'cy-status mut', role: 'status', 'aria-live': 'polite' });
  const list = h('ul', { class: 'cy-list' });
  const lang = h('select', { 'aria-label': t('Langue') }, h('option', { value: 'fr' }, t('Français')), h('option', { value: 'auto' }, t('Détection automatique')));
  const checkBtn = h('button', { type: 'button', class: 'btn sm primary' }, icon('check'), t('Vérifier'));
  const aiBtn = h('button', { type: 'button', class: 'btn sm', hidden: conf.llm !== 'ok', title: t('Fautes d\'accord difficiles et style, par l\'IA réglée sur Correcty') }, icon('sparkles'), t('Relecture IA'));
  const tabs = { check: h('button', { type: 'button', role: 'tab', 'aria-selected': 'true' }, t('Correction')),
    rewrite: h('button', { type: 'button', role: 'tab', 'aria-selected': 'false', hidden: conf.llm !== 'ok' }, t('Reformuler')) };
  const checkPane = h('div', { class: 'cy-pane' }, h('div', { class: 'row cy-actions' }, checkBtn, aiBtn, lang), status, list);
  const rwStatus = h('p', { class: 'cy-status mut', role: 'status', 'aria-live': 'polite' });
  const rwOut = h('div', { class: 'cy-rewrite' });
  const modeBtns = conf.modes.filter((m) => MODES[m]).map((m) => h('button', { type: 'button', class: 'btn sm', dataset: { mode: m } }, MODES[m]));
  const rwPane = h('div', { class: 'cy-pane', hidden: true }, h('p', { class: 'mut cy-hint' }), h('div', { class: 'cy-modes' }, ...modeBtns), rwStatus, rwOut);
  const close = h('button', { type: 'button', class: 'btn icon ghost sm', 'aria-label': t('Fermer'), title: t('Fermer (Échap)') }, icon('close'));
  const el = h('div', { class: 'calc tool-panel cy', role: 'dialog', 'aria-label': 'Correcty', hidden: true },
    h('div', { class: 'calc-head' }, icon('check'), h('strong', {}, 'Correcty'), close),
    conf.error ? h('p', { class: 'error-text' }, conf.error) : null,
    area, h('div', { class: 'cy-tabs', role: 'tablist' }, tabs.check, tabs.rewrite), checkPane, rwPane);
  document.body.append(el);

  const ignored = new Set();
  let errors = [], busy = false;
  const refreshMode = () => {
    area.hidden = hasDoc();
    rwPane.querySelector('.cy-hint').textContent = hasDoc() ? t('Sélectionnez un passage dans le document, puis choisissez :') : t('Sélectionnez un passage de la zone (sinon tout le texte), puis choisissez :');
  };
  const showTab = (name) => {
    for (const [k, b] of Object.entries(tabs)) b.setAttribute('aria-selected', String(k === name));
    checkPane.hidden = name !== 'check'; rwPane.hidden = name !== 'rewrite';
  };
  tabs.check.onclick = () => showTab('check');
  tabs.rewrite.onclick = () => showTab('rewrite');

  const setBusy = (v) => { busy = v; for (const b of [checkBtn, aiBtn, ...modeBtns]) b.disabled = v; };
  const key = (e) => `${e.ruleId}|${e.text.slice(e.offset, e.offset + e.length)}`;
  function excerpt(e) {
    const a = Math.max(0, e.offset - 40), z = Math.min(e.text.length, e.offset + e.length + 40);
    return h('div', { class: 'cy-ctx' }, a > 0 ? '…' : '', e.text.slice(a, e.offset), h('mark', {}, e.text.slice(e.offset, e.offset + e.length) || '␣'),
      e.text.slice(e.offset + e.length, z), z < e.text.length ? '…' : '');
  }
  function render() {
    const shown = errors.filter((e) => !ignored.has(key(e)));
    list.replaceChildren(...shown.map((e) => {
      const go = async () => { try { await s().select(e); } catch {} };
      const accept = (rep) => h('button', { type: 'button', class: 'btn sm cy-rep', title: t('Remplacer par « {text} »', { text: rep }), onclick: async () => {
        try {
          const next = await s().replace(e, rep);
          const delta = rep.length - e.length;
          errors = errors.filter((x) => x !== e).map((x) => (x.block !== e.block ? x
            : x.offset >= e.offset + e.length ? { ...x, offset: x.offset + delta, text: next }
            : x.offset + x.length <= e.offset ? { ...x, text: next } : null)).filter(Boolean);
          render();
        } catch (err) { status.textContent = err.message; }
      } }, rep || t('(supprimer)'));
      return h('li', { class: `cy-item cy-${e.category}` },
        h('button', { type: 'button', class: 'cy-go', title: t('Montrer dans le texte'), onclick: go },
          h('span', { class: 'cy-cat' }, CATS[e.category] || e.categoryLabel, e.source === 'llm' ? ' · IA' : ''), excerpt(e)),
        h('p', { class: 'cy-msg' }, e.message),
        h('div', { class: 'cy-reps' }, ...e.replacements.slice(0, 4).map(accept),
          h('button', { type: 'button', class: 'btn sm ghost', onclick: () => { ignored.add(key(e)); render(); } }, t('Ignorer'))));
    }));
    if (!busy) status.textContent = shown.length ? t('{n} remarque(s).', { n: shown.length }) : errors.length || list.dataset.done ? t('Aucune faute trouvée.') : '';
  }
  let source = null;
  const s = () => source || (source = src());
  async function run(path) {
    if (busy) return;
    source = src();
    setBusy(true); errors = []; list.replaceChildren(); delete list.dataset.done;
    try {
      const { chunks, skipped } = chunkParagraphs(await source.read(), conf.maxTextLength);
      if (!chunks.length) { status.textContent = source.kind === 'doc' ? t('Le document ne contient pas de texte.') : t('Écrivez ou collez d\'abord un texte.'); return; }
      let llmNote = '';
      for (let i = 0; i < chunks.length; i++) {
        status.textContent = chunks.length > 1 ? t('Vérification… {i}/{n}', { i: i + 1, n: chunks.length }) : t('Vérification…');
        const r = await api(`/api/correcty/${path}`, { method: 'POST', body: { text: chunks[i].text, language: lang.value } });
        for (const e of r.errors || []) { const p = placeError(chunks[i], e); if (p) errors.push(p); }
        if (r.llm && r.llm.status !== 'ok' && r.llm.message) llmNote = r.llm.message;
      }
      list.dataset.done = '1';
      busy = false; render();
      if (skipped) status.textContent += ' ' + t('{n} paragraphe(s) trop long(s) non vérifié(s) (limite : {max} caractères).', { n: skipped, max: conf.maxTextLength });
      if (llmNote) status.textContent += ' ' + llmNote;
    } catch (e) { status.textContent = e.message; }
    finally { setBusy(false); }
  }
  checkBtn.onclick = () => run('check');
  aiBtn.onclick = () => run('analyze');

  for (const b of modeBtns) b.onclick = async () => {
    if (busy) return;
    const so = src();
    const sel = await so.selection().catch(() => null);
    rwOut.replaceChildren();
    if (!sel) { rwStatus.textContent = so.kind === 'doc' ? t('Sélectionnez d\'abord le passage à reformuler.') : t('Écrivez ou collez d\'abord un texte.'); return; }
    if (sel.text.length > conf.maxTextLength) { rwStatus.textContent = t('Passage trop long (limite : {max} caractères).', { max: conf.maxTextLength }); return; }
    setBusy(true); rwStatus.textContent = t('Reformulation…');
    try {
      const r = await api('/api/correcty/rewrite', { method: 'POST', body: { text: sel.text, mode: b.dataset.mode } });
      rwStatus.textContent = '';
      const out = h('textarea', { class: 'cy-area', rows: 8, 'aria-label': t('Texte reformulé') });
      out.value = r.rewritten;
      const replace = h('button', { type: 'button', class: 'btn sm primary', onclick: async () => {
        try { await so.replaceSelection(sel, out.value); rwStatus.textContent = t('Texte remplacé.'); rwOut.replaceChildren(); }
        catch (e) { rwStatus.textContent = e.message; }
      } }, so.kind === 'doc' ? t('Remplacer la sélection') : sel.all ? t('Remplacer le texte') : t('Remplacer la sélection'));
      const copy = h('button', { type: 'button', class: 'btn sm ghost', onclick: async () => {
        try { await navigator.clipboard.writeText(out.value); copy.textContent = t('Copié'); setTimeout(() => { copy.textContent = t('Copier'); }, 1200); } catch {}
      } }, t('Copier'));
      rwOut.replaceChildren(...(r.warnings || []).map((w) => h('p', { class: 'cy-warn' }, typeof w === 'string' ? w : w.message || '')), out, h('div', { class: 'row' }, replace, copy));
    } catch (e) { rwStatus.textContent = e.message; }
    finally { setBusy(false); }
  };

  // Bouton de la barre (même comportement que les autres outils : un seul panneau ouvert, Échap ferme).
  button.hidden = false;
  button.replaceChildren(icon('check'), h('span', { class: 'agent-btn-label' }, 'Correcty'));
  button.setAttribute('aria-expanded', 'false');
  const toggle = (open = el.hidden) => {
    if (open) for (const other of document.querySelectorAll('.tool-panel:not([hidden]), .calc:not([hidden])')) if (other !== el) other.__close?.();
    el.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) { refreshMode(); (hasDoc() ? checkBtn : area).focus(); } else button.focus();
  };
  el.__close = () => toggle(false);
  close.onclick = () => toggle(false);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); toggle(false); } });
  button.onclick = () => toggle();
  refreshMode();
  window.craftyCorrecty = { run, get errors() { return errors; }, open: () => toggle(true) }; // essais e2e
}
