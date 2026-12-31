// Stockages externes, côté navigateur : liens de la barre latérale, emplacements du sélecteur de fichiers, gestion (ajouter,
// renommer, partager, reconnecter, retirer ; Paramètres › Stockages externes), retour de Google. Le serveur relaie tout (src/storage.js) : la page ne voit jamais
// les identifiants d'un stockage.
import { api, h, icon, toast, dialog, confirmDialog, promptDialog, formatSize } from '/ui.js';
import { t } from '/i18n.js';

export const isExternal = (id) => typeof id === 'string' && id.startsWith('x~');
export const storageIdOf = (id) => (isExternal(id) ? id.split('~')[1] : null);

let cache = null;
export function listStorages(force = false) {
  if (!cache || force) cache = api('/api/storages').catch((e) => { cache = null; throw e; });
  return cache;
}
const KINDS = {
  nextcloud: { label: () => 'Nextcloud', icon: 'cloud' },
  gdrive: { label: () => 'Google Drive', icon: 'drive' },
  webdav: { label: () => 'WebDAV', icon: 'server' },
  local: { label: () => t('Dossier du serveur'), icon: 'server' },
};
export const kindLabel = (k) => KINDS[k]?.label() ?? k;
export const kindIcon = (k) => KINDS[k]?.icon ?? 'folder';
// Pictogramme d'un type de stockage : logo de Google Drive (public/img/gdrive.svg), sinon une icône de l'interface.
export const kindGlyph = (k) => (k === 'gdrive' ? h('img', { class: 'i brand', src: '/img/gdrive.svg', alt: '', width: 18, height: 18 }) : icon(kindIcon(k)));
const ERRORS = { auth: () => t('Accès refusé : identifiants à vérifier'), reauth: () => t('Connexion à refaire') };

const describe = (s) => [kindLabel(s.kind), s.owner ? t('partagé par {name}', { name: s.owner }) : null, s.readOnly ? t('lecture seule') : null, s.error ? ERRORS[s.error]?.() : null].filter(Boolean).join(' · ');
const errDot = () => h('span', { class: 'loc-err', role: 'img', 'aria-label': t('Erreur') });

// Barre latérale de l'accueil : un lien par stockage utilisable, puis « Ajouter un stockage » si le compte y a droit.
export async function storageLinks({ onOpen, onAdd }) {
  const d = await listStorages();
  const links = d.storages.filter((s) => s.usable).map((s) => h('a', { class: 'side-link', href: `/?folder=${encodeURIComponent(s.rootId)}`, dataset: { storage: String(s.id) }, title: describe(s),
    onclick: (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.button) return; e.preventDefault(); onOpen(s); } },
  kindGlyph(s.kind), h('span', { class: 'lbl' }, s.name), s.readOnly ? icon('lock', 'loc-lock') : null, s.error ? errDot() : null));
  if (d.canAdd) links.push(h('button', { type: 'button', class: 'side-link', onclick: onAdd }, icon('plus'), h('span', { class: 'lbl' }, t('Ajouter un stockage'))));
  return links;
}

// Emplacements du sélecteur de fichiers et de « Copier vers ». current : id du stockage affiché (null = Mes fichiers).
// writable : seulement ceux où l'on peut écrire. Renvoie null s'il n'y a rien d'autre que Mes fichiers.
export async function locationsBar({ current = null, onGo, writable = false }) {
  let d;
  try { d = await listStorages(); } catch { return null; }
  const list = d.storages.filter((s) => s.usable && (!writable || !s.readOnly));
  if (!list.length) return null;
  const btn = (label, glyph, on, go, s) => h('button', { type: 'button', class: `loc${on ? ' on' : ''}`, 'aria-pressed': String(on), onclick: go,
    title: s ? describe(s) : label },
  typeof glyph === 'string' ? icon(glyph) : glyph, h('span', {}, label), s?.readOnly ? icon('lock', 'loc-lock') : null, s?.error ? errDot() : null);
  return h('nav', { class: 'locs', 'aria-label': t('Emplacements') },
    btn(t('Mes fichiers'), 'folder', current === null, () => onGo(null)),
    ...list.map((s) => btn(s.name, kindGlyph(s.kind), current === s.id, () => onGo(s.rootId, s), s)));
}

// Retour de Google (?storage=…) sur l'accueil : message, puis paramètre retiré de l'adresse.
const NOTICES = {
  connected: () => t('Google Drive est relié à Crafty.'),
  denied: () => t('Google a refusé l\'accès, ou vous avez annulé.'),
  state: () => t('La connexion à Google a expiré ou vient d\'un autre onglet : recommencez.'),
  norefresh: () => t('Google n\'a pas donné d\'accès durable : retirez Crafty des applications de votre compte Google, puis recommencez.'),
  error: () => t('La connexion à Google a échoué : recommencez.'),
};
export function storageNotice() {
  const qs = new URLSearchParams(location.search);
  const code = qs.get('storage');
  if (!code) return;
  if (code === 'connected') toast({ title: NOTICES.connected() });
  else toast({ type: 'error', title: t('Google Drive non relié'), detail: (NOTICES[code] || NOTICES.error)() });
  qs.delete('storage');
  history.replaceState(null, '', `${location.pathname}${qs.size ? `?${qs}` : ''}${location.hash}`);
}

// ---------- Gestion ----------
const field = (label, input, hint) => h('label', { class: 'field' }, label, input, hint ? h('span', { class: 'hint' }, hint) : null);
const text = (props = {}) => h('input', { type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'none', ...props });

// Types de stockage proposés au compte (Nextcloud, Google Drive, WebDAV ; répertoire du serveur pour un administrateur).
function kindChoice(d, { admin, changed, onPick = () => {} }) {
  const kinds = d.kinds.filter((k) => k.id !== 'local' || admin);
  return [h('div', { class: 'st-kinds' }, ...kinds.map((k) => h('button', { type: 'button', class: 'st-kind', disabled: !k.available,
    title: k.available ? '' : k.id === 'gdrive' ? t('L\'administrateur doit d\'abord régler Google Drive (Administration → Stockages).') : t('Aucun répertoire autorisé (EXTERNAL_DIRS).'),
    onclick: () => { onPick(); addDialog(k, { changed }); } }, kindGlyph(k.id), h('strong', {}, kindLabel(k.id)),
  h('span', { class: 'mut' }, { nextcloud: t('Connexion par votre Nextcloud'), gdrive: t('Mon Drive'), webdav: t('NAS, kDrive, ownCloud…'), local: t('Répertoire monté sur le serveur') }[k.id])))),
  d.encrypted ? null : h('p', { class: 'hint warn-text' }, t('CRAFTY_SECRET n\'est pas défini : les identifiants des stockages sont gardés en clair dans la base.'))].filter(Boolean);
}
// « Ajouter un stockage » (barre latérale) : le type, puis ses identifiants.
export async function addStorageDialog({ me, changed }) {
  const d = await listStorages();
  const dlg = dialog({ title: t('Ajouter un stockage'), wide: true,
    body: h('div', { class: 'form' }, h('p', { class: 'mut' }, t('Vos fichiers restent sur ces stockages ; Crafty les ouvre et les enregistre pour vous. Pas de versions ni de corbeille Crafty : celles du stockage s\'appliquent.')),
      ...kindChoice(d, { admin: me?.user?.role === 'admin', changed, onPick: () => dlg.close() })),
    actions: [h('button', { class: 'btn', value: 'close' }, t('Annuler'))] });
}

// Gestion des stockages du compte, affichée dans body (Paramètres › Stockages externes).
export async function storagesPanel(body, { me }) {
  const changed = async () => { await listStorages(true); await render(); };
  const fail = (title) => (e) => toast({ type: 'error', title, detail: e.message });

  async function render() {
    let d;
    try { d = await listStorages(true); } catch (e) { body.replaceChildren(h('p', { class: 'error-text' }, e.message)); return; }
    const admin = me?.user?.role === 'admin';
    const rows = d.storages.map((s) => {
      const actions = [];
      if (s.usable) actions.push(h('a', { class: 'btn sm', href: `/?folder=${encodeURIComponent(s.rootId)}` }, icon('open'), t('Ouvrir')));
      if (s.mine) {
        actions.push(h('button', { type: 'button', class: 'btn sm ghost', title: t('Vérifier la connexion'), onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { const r = await api(`/api/storages/${s.id}/test`, { method: 'POST' });
            toast({ title: t('Connexion vérifiée : {name}', { name: s.name }), detail: r.quota?.used != null ? (r.quota.total ? t('{used} utilisés sur {total}', { used: formatSize(r.quota.used), total: formatSize(r.quota.total) }) : t('{used} utilisés', { used: formatSize(r.quota.used) })) : null });
            await changed(); }
          catch (x) { fail(t('Connexion impossible'))(x); await changed(); }
        } }, icon('check'), t('Vérifier')));
        actions.push(h('button', { type: 'button', class: 'btn sm ghost', title: t('Renommer'), 'aria-label': t('Renommer {name}', { name: s.name }), onclick: async () => {
          const name = await promptDialog({ title: t('Renommer le stockage'), label: t('Nom affiché'), value: s.name, confirm: t('Renommer') });
          if (!name || name === s.name) return;
          try { await api(`/api/storages/${s.id}`, { method: 'PATCH', body: { name } }); await changed(); } catch (x) { fail(t('Impossible de renommer'))(x); }
        } }, icon('edit')));
        if (s.kind === 'gdrive') actions.push(h('button', { type: 'button', class: 'btn sm ghost', onclick: () => googleStart({ storageId: s.id }).catch(fail(t('Connexion à Google impossible'))) }, t('Reconnecter')));
        if (s.kind === 'webdav' || s.kind === 'nextcloud') actions.push(h('button', { type: 'button', class: 'btn sm ghost', onclick: () => passwordDialog(s, changed) }, icon('key'), t('Mot de passe')));
        actions.push(h('button', { type: 'button', class: 'btn sm icon ghost danger', title: t('Retirer'), 'aria-label': t('Retirer {name}', { name: s.name }), onclick: async () => {
          if (!(await confirmDialog({ title: t('Retirer « {name} » ?', { name: s.name }), confirm: t('Retirer'), danger: true,
            message: t('Crafty oublie ce stockage et ses identifiants. Les fichiers qui s\'y trouvent ne sont pas touchés.') }))) return;
          try { await api(`/api/storages/${s.id}`, { method: 'DELETE' }); await changed(); } catch (x) { fail(t('Impossible de retirer le stockage'))(x); }
        } }, icon('trash')));
      }
      // Partage : stockage d'un administrateur, ouvert (ou non) aux autres comptes.
      let share = null;
      if (s.mine && admin) {
        const on = h('input', { type: 'checkbox', checked: s.shared }), write = h('input', { type: 'checkbox', checked: s.sharedWrite, disabled: !s.shared });
        const save = async (b) => { try { await api(`/api/storages/${s.id}`, { method: 'PATCH', body: b }); await changed(); } catch (x) { fail(t('Modification impossible'))(x); } };
        on.onchange = () => save({ shared: on.checked });
        write.onchange = () => save({ sharedWrite: write.checked });
        share = h('div', { class: 'st-share' }, h('label', { class: 'st-check' }, on, t('Accessible aux autres comptes')),
          h('label', { class: 'st-check' }, write, t('… en écriture (sinon lecture seule)')));
      }
      return h('li', { class: 'st-row' },
        h('span', { class: 'st-ic' }, kindGlyph(s.kind)),
        h('div', { class: 'st-main' }, h('strong', {}, s.name),
          h('span', { class: 'mut st-sub' }, [kindLabel(s.kind), s.detail || null, s.owner ? t('partagé par {name}', { name: s.owner }) : null].filter(Boolean).join(' · ')),
          h('div', { class: 'st-badges' },
            s.mine && s.shared ? h('span', { class: 'badge accent' }, s.sharedWrite ? t('partagé en écriture') : t('partagé en lecture')) : null,
            s.readOnly ? h('span', { class: 'badge' }, t('lecture seule')) : null,
            !s.usable ? h('span', { class: 'badge warn' }, t('désactivé par l\'administrateur')) : null,
            s.error ? h('span', { class: 'badge danger' }, ERRORS[s.error]?.() ?? s.error) : null,
            s.secretUnreadable ? h('span', { class: 'badge danger' }, t('identifiants illisibles (CRAFTY_SECRET changé)')) : null),
          share),
        h('div', { class: 'st-actions' }, ...actions));
    });
    const add = d.canAdd ? kindChoice(d, { admin, changed }) : [h('p', { class: 'mut' }, t('L\'administrateur n\'autorise pas les stockages externes personnels.'))];
    body.replaceChildren(
      h('div', { class: 'panel' }, rows.length ? h('ul', { class: 'st-list' }, ...rows) : h('p', { class: 'mut' }, t('Aucun stockage externe pour l\'instant.'))),
      h('div', { class: 'panel' }, h('h2', {}, t('Ajouter un stockage')), ...add));
  }
  await render();
}

function passwordDialog(s, changed) {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const dlg = dialog({ title: t('Nouveau mot de passe pour « {name} »', { name: s.name }),
    body: h('div', { class: 'form' }, field(t('Mot de passe (ou mot de passe d\'application)'), pw, t('Essayé avant d\'être enregistré.')), errEl),
    actions: [h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler')), h('button', { class: 'btn primary', value: 'ok' }, t('Enregistrer'))] });
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    try { await api(`/api/storages/${s.id}`, { method: 'PATCH', body: { password: pw.value } }); dlg.close('done'); toast({ title: t('Mot de passe enregistré.') }); await changed(); }
    catch (x) { errEl.textContent = x.message; }
  });
  pw.focus();
}

async function googleStart(body) {
  const { url } = await api('/api/storages/google/start', { method: 'POST', body });
  location.assign(url);
}

function addDialog(kind, { changed }) {
  const name = text({ maxlength: 60, placeholder: kindLabel(kind.id) });
  const errEl = h('div', { class: 'error-text', role: 'alert' });
  const cancel = h('button', { class: 'btn', value: 'cancel', formnovalidate: true }, t('Annuler'));
  const ok = h('button', { class: 'btn primary', value: 'ok' }, t('Ajouter'));
  let fields = [], submit;
  if (kind.id === 'gdrive') {
    fields = [h('p', {}, t('Google vous demandera d\'autoriser Crafty à accéder à votre Drive. Seul « Mon Drive » est proposé ; les documents Google (Docs, Sheets…) n\'apparaissent pas.'))];
    ok.textContent = t('Continuer avec Google');
    submit = () => googleStart({ name: name.value.trim() || undefined });
  } else if (kind.id === 'webdav') {
    const url = text({ type: 'url', required: true, placeholder: 'https://nas.exemple.fr/dav/' });
    const user = text(), pw = h('input', { type: 'password', autocomplete: 'new-password' });
    fields = [field(t('Adresse WebDAV'), url, t('Adresse complète du dossier à relier (https recommandé).')), h('div', { class: 'row' }, field(t('Identifiant'), user), field(t('Mot de passe'), pw))];
    submit = async () => { await api('/api/storages', { method: 'POST', body: { kind: 'webdav', name: name.value.trim() || undefined, url: url.value.trim(), user: user.value.trim(), password: pw.value } }); };
  } else if (kind.id === 'local') {
    const root = h('select', { required: true }, ...(kind.dirs || []).map((d) => h('option', { value: d }, d)));
    fields = [field(t('Répertoire'), root, t('Liste fixée par EXTERNAL_DIRS dans l\'environnement du serveur.'))];
    submit = async () => { await api('/api/storages', { method: 'POST', body: { kind: 'local', name: name.value.trim() || undefined, root: root.value } }); };
  } else { // Nextcloud : connexion par le navigateur (Login Flow v2), ou mot de passe d'application saisi.
    const server = text({ required: true, placeholder: 'https://cloud.exemple.fr' });
    const user = text(), pw = h('input', { type: 'password', autocomplete: 'new-password' });
    const manual = h('details', {}, h('summary', {}, t('Ou saisir un mot de passe d\'application')),
      h('div', { class: 'form' }, h('p', { class: 'mut' }, t('Nextcloud › Paramètres personnels › Sécurité › « Créer un mot de passe d\'application ».')),
        h('div', { class: 'row' }, field(t('Identifiant'), user), field(t('Mot de passe d\'application'), pw))));
    const waiting = h('p', { class: 'mut', hidden: true, role: 'status' });
    fields = [field(t('Adresse de votre Nextcloud'), server), waiting, manual];
    ok.textContent = t('Se connecter avec Nextcloud');
    let polling = false;
    submit = async () => {
      if (manual.open && user.value.trim() && pw.value) {
        await api('/api/storages', { method: 'POST', body: { kind: 'nextcloud', name: name.value.trim() || undefined, server: server.value.trim(), user: user.value.trim(), password: pw.value } });
        return;
      }
      if (polling) return 'wait';
      const win = window.open('about:blank', '_blank'); // ouvert pendant le clic : sinon bloqué par le navigateur
      let flow;
      try { flow = await api('/api/storages/nextcloud/login', { method: 'POST', body: { server: server.value.trim() } }); }
      catch (e) { win?.close(); throw e; }
      if (win) { win.opener = null; win.location.href = flow.loginUrl; }
      waiting.replaceChildren(t('Approuvez l\'accès dans l\'onglet Nextcloud qui vient de s\'ouvrir…'), ' ',
        h('a', { href: flow.loginUrl, target: '_blank', rel: 'noopener noreferrer' }, t('Rouvrir la page de connexion')));
      waiting.hidden = false; polling = true; ok.disabled = true;
      const until = Date.now() + 20 * 60_000;
      while (polling && dlg.open && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const r = await api('/api/storages/nextcloud/poll', { method: 'POST', body: { id: flow.id, name: name.value.trim() || undefined } });
          if (!r?.pending) { polling = false; return; }
        } catch (e) { polling = false; ok.disabled = false; waiting.hidden = true; throw e; }
      }
      polling = false; ok.disabled = false;
      return 'wait';
    };
  }
  const dlg = dialog({ title: t('Ajouter : {kind}', { kind: kindLabel(kind.id) }), wide: true,
    body: h('div', { class: 'form' }, ...fields, field(t('Nom affiché (facultatif)'), name), errEl), actions: [cancel, ok] });
  dlg.querySelector('form').addEventListener('submit', async (e) => {
    if (e.submitter?.value !== 'ok') return;
    e.preventDefault();
    errEl.textContent = '';
    try {
      if ((await submit()) === 'wait') return;
      if (kind.id === 'gdrive') return; // la page part chez Google
      dlg.close('done');
      toast({ title: t('Stockage ajouté.') });
      await changed();
    } catch (x) { errEl.textContent = x.message; }
  });
  dlg.querySelector('input, select')?.focus();
}
