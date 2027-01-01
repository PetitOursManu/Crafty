# craft-host: hosting the Craft (ArtCraft) apps on my VPS

## Purpose

A Node/Express service that serves several web apps from the Craft catalog
(https://getartcraft.com/apps) with a sign-in per user and file storage
on the server. Deployment: Coolify + Traefik VPS, on my personal domain
(never written in the repository, which is public: `crafty.example.com` in the docs). I am a systems and network
administrator: I read the code and the commands, no need to explain everything, but tell me clearly what is verified and
what is not.

## Files in the folder

- `CLAUDE.md` (this file): decisions and rules.
- `PLAN.md`: the detailed plan (architecture, reuse from Mocky, file API, security, phases, risks, sources).
- `PHASE0.md`: the prototype's brief (finished).
- `FINDINGS.md`: findings from phase 0 (PdfCraft 0.21.1, WordCraft 0.18.1). When it contradicts `PLAN.md` or this file, it is right.
- `README.md`: running locally. `docs/DEPLOYMENT.md`: Coolify, real IP address, backup, update, fail2ban, accounts,
  two-factor authentication, SSO (with what is verified and what is not). `LICENSE`: MIT. README screenshots (English interface): `docs/screenshots/`.
- Deployment: `Dockerfile` (apps downloaded at build time at the version and SHA-256 in `apps.json`, precompressed),
  `docker-compose.yml` (local trial, bound to 127.0.0.1), `.env.example`, `deploy/fail2ban/` (filter and jail).
- Server: `server.js` (entry point) and `src/`: `app.js` (assembly, pages, access to apps), `auth.js` (accounts,
  sessions, lockout), `files.js` (folders, files, versions, quotas), `admin.js`, `static.js` (MIME, compression, CSP),
  `db.js` (SQLite schema), `log.js` (fail2ban log + audit, rotation), `static-rules.js` (MIME, ETag, compressible extensions),
  `backup.js` (database snapshots), `secrets.js` (encryption with `CRAFTY_SECRET`), `totp.js` + `twofactor.js` (two-factor authentication),
  `sso.js` (Dashy), `storage.js` (external storage) + `storage-webdav.js`, `storage-gdrive.js`, `storage-local.js`,
  `net.js` (outgoing requests, SSRF guard), `kosmy-board.js` (sign-in with Kosmy Board, OpenID Connect), `kosmy-admin.js`
  (admin inside Kosmy Board), `kosmy-users.js` (users managed by Kosmy Board). Data in `DATA_DIR` (default `./data`, ignored by git).
- Logo: source `assets/crafty-logo-source.webp`, variants in `public/brand/` (favicon, icons, web manifest).
- App icons (2026-12-12, displayed by `appTile` in `ui.js` everywhere there used to be a letter tile): source sheet
  `assets/app-icons-source.webp`, cut up by `scripts/decouper-icones.py` (Python + Pillow + numpy, the only exception to the Node tools) into
  `public/img/apps/<slug>.png` (256 px, transparent, same margins); drop shadow in CSS: class `.app-icon` in `ui.css`.
  Google Drive logo (external storage): `public/img/gdrive.svg`.
- Interface (`public/`): `intercept.js` (interceptions inside the iframe), `login.*`, `index.html` + `explorer.*` (home page = apps and
  recent files; views My files, Favorites, Recent files, Trash), `shell.js` (sidebar, settings menu), `settings.*` (account
  Settings; `settings.css` is also used by the administration), `settings-ui.js` (panels, toggles, fields shared by the settings),
  `import.*` (page `/import`: file received from another application through `postMessage`, see README), `host.*` (production host page;
  log and tools only for an admin with `?debug`), `storages.js` (external storage: sidebar links, adding, managing),
  `admin.*` (with `admin-sso.js`, `admin-storage.js`, `admin-ai.js`, `admin-system.js`), `ui.*` (shared
  components), `theme.js` (light theme by default, before the first paint).
- Tools: `scripts/fetch-app.mjs` (+ `unzip.mjs`, `vendor-lib.mjs`, `verify-vendor.mjs`), `vendor-install.mjs` (pinned apps, build),
  `precompress.mjs` (Brotli 7 + gzip → `precompressed/`), `update-app.mjs` (tested update of an app), `accounts.mjs`
  (accounts from the command line), `backup.mjs` (snapshot, list, restore), `scrypt-bench.mjs`, `make-samples.mjs`, `pw.mjs` (Playwright).
  Tests: `test/` (`npm test`, server on fake apps), `e2e/` (`npm run test:e2e`, real apps in Chrome).

Always distinguish "verified" (executed) from "read in the docs". What phase 0 verified is marked as such;
the rest of `PLAN.md` comes from reading.

## Architecture decision (not to be questioned without asking me)

- **No fork of the Rust code.** Each app is the official web zip from its GitHub release
  (`storytold/<app>`, file `<app>-web-<version>.zip`), unzipped into
  `vendor/<slug>/<version>/` and **never modified**. Versions pinned in `apps.json`.
- **A single origin.** The apps are served under `/apps/<slug>/` and loaded in a
  same-origin iframe with `?host=parent` (or, decision of 2026-11-14, in **intercept mode** for those without a bridge: see below).
  The bridge only listens to the same-origin parent window: no subdomain per app.
- **The server does not run any app.** Everything runs in the browser; the server
  authenticates, stores the files and serves the static files.
- The files in `vendor/` are untrusted data: we do not execute them on the server side,
  we do not modify them, we only read them to serve them.

## Message contract (craft-web-host, common to all apps)

Source: https://github.com/storytold/craft-libs/blob/main/crates/web-host/README.md

With `?host=parent`, a message is an object `{ type: "<app>:<kind>", ...fields }` sent by
same-origin `postMessage`; `bytes` is a transferred `ArrayBuffer`.

| Kind | Direction | Fields | Role |
|---|---|---|---|
| `ready` | app → host | `version`, `appVersion?`, `file?` | the app can receive a document; `file: true` = it reads a `Blob` in slices |
| `host` | host → app | `version`, `handoff?` | what the host handles |
| `open` | host → app | `name`, and `bytes` or `file` + `size` | open a document |
| `save` | app → host | `name`, `bytes`, `id?`, `saveAs?` | Save / Save as / Export: the host stores |
| `saved` | host → app | `id` | the save `id` is stored, the app clears "modified" |
| `dirty` | app → host | `dirty` | unsaved changes |
| `failed` | app → host | `error`, `id?` | a document or a save could not be taken |
| `handoff` | app → host | `name`, and `bytes` or `file` + `size` | this file belongs to another app |
| `handoff-done` | host → app | `name`, `app` | the host gave it to the app that edits it |

Rules: the host checks `event.origin === location.origin` and `event.source === iframe.contentWindow`.
The host only answers `saved` for a `save` that carries an `id`. An unknown `version` is treated
as `"1"`. Open limit on the app side: 512 MiB, name cut at 255 characters.

**Real behavior verified in phase 0 (PdfCraft 0.21.1, WordCraft 0.18.1)**, to be reread at every update:

- `ready`: `version:"1"`, `appVersion`, `file:false` → always send `bytes`, never a `Blob`.
- `save` **never carries an `id`**: no `saved`, and the app switches to `dirty:false` as soon as the `save` is sent,
  even if the storage fails. **The host keeps its own "unsaved" state** (last `save` not stored).
- `failed` is never sent for a rejected file: validate the file on the server side before the `open`.
- `handoff` never emitted.
- PdfCraft exports (Word, text, image…) = browser downloads, outside the host. WordCraft exports = `save`.

`?control` adds `window.<app>` (crate `craft-web-api`): any script of the same origin can drive
the app. **Decision of 2026-11-14: the host page always enables it**, for autosave and the account's
theme (accepted risk: the apps already share the site's origin). WordCraft exposes `window.wordcraft`
in any case. `execute("file.save")` saves with no dialog and no loss of selection (verified), but a
hidden tab only answers once it is visible. Theme: `view.theme.<light|dark|system>` (PdfCraft),
`view.interfaceTheme {value}` (WordCraft, refused as long as no document is open); the iframe ignores `color-scheme`.
PdfCraft opens a second document received through `open` in a background tab.

**The apps' "Open" dialog (verified on 2026-11-14)**: both apps open it with a `click()` on an
`<input type="file">` (library `rfd`), with their formats in `accept`. The host page replaces this `click()` on the
iframe's window (same origin; no file in `vendor/` modified): the Crafty picker opens, and the files
chosen or imported are handed to the element (`DataTransfer` + `change`; Cancel → `cancel`). Also applies to "Insert
pages", "Images", etc. `rfd` inserts a constant `<style>`: its hash is allowed in `src/static.js`
(`RUNTIME_STYLES`). Formats in `apps.json`: `extensions` (edited and saved) and `imports` (only opened),
taken from these `accept` values. A file in a format the app does not read is never sent: the host page does not
load the app and offers the ones that read it.

## Server requirements for static files (README of each app)

- `.wasm` as `application/wasm`, `.js` as `text/javascript`.
- Compression: **precompress at build time** (Brotli 7 + gzip; 11 until 2026-12-31, abandoned: more than 10 min as soon as the build
  cache is lost, which is what Coolify's Docker cleanup does). Measured, 61 MB wasm: 16.4 MB and 6 s of CPU at level 7, 15.8 MB and 29 s at
  level 9, 13.1 to 13.7 MB and about 2 min at level 11. On the fly (without a build): Brotli 9. The docs
  ("13 MB, 5 MB compressed") are wrong for these versions. OCR models `.onnx` (12 MB): incompressible.
- Files with a hashed name: `Cache-Control: public, max-age=31536000, immutable`. `index.html`: `no-cache`.
  Non-hashed files (OCR models): `no-cache` with `ETag`.
- **404 for missing files, no fallback to `index.html`.**
- HTTPS in production (WebGPU and clipboard). No COOP/COEP headers needed.
- Verified CSP (OCR included): `default-src 'none'; script-src 'self' 'wasm-unsafe-eval' '<sha256 of the inline script>';
  style-src 'self' '<sha256 of the inline style>'; worker-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self';
  frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'self'`.
  The hashes change with every version: the server computes them from `index.html`. No Trusted Types (breaks OCR).
- Rendering URL flags: `?webgl` (force WebGL2), `?cpu` (CPU path, PdfCraft only). Without a GPU, software fallback verified.

## Rules for the following phases (to be followed from the prototype on when relevant)

- **Files**: on disk under a UUID, the displayed name lives in the database. Owner checked on every call
  (404, not 403). Type validation per app (list of extensions in the registry). Quota per
  user tracked in the database. Atomic write (temporary file then rename). Versions kept.
- **Authentication**: reuse the patterns of `PetitOursManu/Mocky` (`server/index.js`, `server/auth-lockout.js`,
  `server/storage-quota.js`) with 6 corrections:
  1. asynchronous `crypto.scrypt` and a higher cost (tune for about 100 ms on the VPS), not `scryptSync`;
  2. always compare against a fake hash when the username does not exist (no timing difference);
  3. store the SHA-256 hash of session tokens, not the token;
  4. `TRUST_PROXY` set for Cloudflare + Traefik and verified with a real test (otherwise the per-IP limit is shared by everyone);
  5. `Origin` / `Sec-Fetch-Site` check on every request that modifies data, never state modified in a `GET`;
  6. a CSP, tested.
- Data: SQLite (`better-sqlite3`) for accounts, sessions, metadata.
- Access: the first account becomes admin; the admin decides whether to open public sign-up and guest mode (without storage:
  "Save" downloads). Each account has all apps by default, or a list chosen by the admin.
  An app that is not allowed answers 404, like someone else's file.
- Files: a save = a new version of the same file (not a new file); content identical to the
  current version does not create one; "Save as" and the first save of a new document ask for the name;
  an export to another format goes next to it, asking before replacing. A `save` whose name differs from the open document
  (another document opened in the app itself) never overwrites the file: "Save as".
- Autosave: after `autosave_seconds` (admin setting, 30 s by default, 0 = disabled) following a `dirty:true`,
  already stored documents only. Successive autosaves replace a single "auto" version;
  only explicit saves add versions.
- App settings per account: the host page puts the account's `prefKeys` (table `prefs`) back into `localStorage`
  before loading the app and sends back the modified keys (10 s, background, exit); sign-out = keys erased;
  never another account's settings (marker `craft-prefs-sync`). The apps write their settings ~30 s later.
- App data per account (decision of 2026-11-15): what an app keeps in the browser beyond the
  settings (`data` in `apps.json`: `local` keys, `idb` databases, `opfs` files with "folder/" and "prefix*", `clear` = erased without
  being copied) follows the account: opaque snapshot per account and per app (`DATA_DIR/appdata/`, table `app_data`, counted in
  the quota, 512 MiB at most), put back before loading, sent back every 30 s / in the background / after each save
  if it has changed; another account's data erased before any loading (marker `craft-data-sync`); sign-out = last upload
  then erasure (kept if the upload fails). Inventory per app in `FINDINGS.md`.
- AI assistant (decision of 2026-11-15, `src/ai.js`, `public/agent.js`): "Assistant" button on the home page and in the bar of each
  app. The server relays to a provider that speaks the OpenAI dialect (/chat/completions with tools): OpenRouter, OpenAI,
  Anthropic, Gemini, Mistral, DeepSeek, xAI, Groq, Ollama, compatible (presets taken from Mocky); per provider: address, key
  (encrypted if `CRAFTY_SECRET`, never sent back to the browser), model, effort (auto/off/low/medium/high, translated as in Mocky).
  The admin enables the assistant, chooses the accounts (admins always), the default provider, the limits (exchanges/hour, steps);
  the user chooses among the providers that are ready. The tools run in the page (home page: `explorer-agent.js`; app:
  `host-agent.js`, commands of `window.<app>`); system message composed by the server; deletions confirmed by a click;
  apps without an API: limited agent (save, rename, answer). Conversations not stored; usage per account
  (table `ai_usage`).
- Top bar tools per app: `tools` in `apps.json`: `calculator`, `converter` (units), `colors` ("Eyedropper" button: HEX/RGB/HSL/CMYK,
  EyeDropper picker, contrast); only one panel open; nothing is sent to the server.
- Trash (2026-11-15): delete = `deleted_at` (+ `trash_root` for the chosen entry; a folder's contents leave and come back
  with it); names unique only outside the trash (partial indexes); restored to its place, otherwise to the root, name changed if taken;
  permanent erasure by hand or after `trash_days` (admin setting, 30 d, 0 = no trash); counts toward the quota.
  The home page deletes without confirmation, with "Cancel"; the assistant always asks for confirmation.
- Favorites and recent files (tables `favorites`, `recents`): views in the sidebar and on the home page (`/api/quick?limit=`); a file
  opened or saved in an app becomes recent.
- Sharing (`src/shares.js`): link `/s/<token>` to the current version of a file, without an account; token shown once (database:
  SHA-256), expiry (1 h to no limit), revocable, cut off by the trash, a disabled account or `sharing_enabled`; inline
  preview only for images, PDF and text (never HTML or SVG), headers noindex / no-referrer / CSP sandbox; rate limited.
- Thumbnails (`/api/files/:id/thumb`, current version): images made by the home page; documents rendered by the app
  (`control.thumb`: DeckCraft `file.render`, CadCraft `preview`, VectorCraft `document.serialize` png). Copying the WebGPU canvas
  directly gives an empty image (verified) and `screenshot()` captures the whole interface: no thumbnail for the others.
- App colors: background of their official icon (getartcraft.com), measured; never made up. They are still used for the
  file types and for the letter tile of an app without an icon in `public/img/apps/`.
- App icons (decision of 2026-12-12): those in `public/img/apps/` (sheet provided, see "Files"), instead
  of the letter tiles; `--s` = visible width (56 px home page, 50 px phone, 30 px bar, 18 px menus).
- Art direction (redesign of 2026-12-31, based on an image provided by the user; replaces the one of 2026-11-16): tokens at
  the top of `public/ui.css` (cream background `#fef9f6`, peach sidebar `#ffefea`, terracotta accent `#b9532f`, brown ink `#33211b`;
  dark theme in brown). Flat pages: no aurora, no glass, no gradient, no ambient animation; the color comes from the app icons.
  **The logo and the icons remain Crafty's own** (not those of the image). `--accent-deco`: gauges and icons, never text; text
  contrast at least 4.5, in both themes. `prefers-reduced-motion` turns off all animation. CSP: no `style` attribute and no
  `data:` image (CSSOM and files in `public/img/`).
- Navigation (2026-12-31): sidebar (drawer below 960 px) on the home page, Settings and Administration. One address per view: `/`,
  `/?folder=<id|root>`, `/?favorites=1`, `/?recent=1`, `/?trash=1`. The home page search covers the apps and all folders
  (`GET /api/search?q=`, SQL function `fold`: ignoring case and accents, excluding the trash and external storage); elsewhere it filters
  the list.
- Organization of the settings (2026-12-31, sections declared in `public/shell.js`): `/settings.html` = account (`account`, `appearance`,
  `security`, `storages`); `/admin.html` = People (`users`, `access`, `sso`), Content (`files`, `storage`, `ai`), Server (`system`,
  `audit`), same menu on the left. Rule: **toggles, choices and checkboxes are saved immediately; typed fields are saved with the
  "Save" button of their panel** (active only if there is a change). The account menu keeps only Settings, Administration,
  Theme, Sign out. Old links kept: `/admin.html#settings` → `access`, `/?storages=1` → Settings.
- Language (2026-11-15): French or English depending on the browser's language (`navigator.languages[0]` starts with `fr` →
  French, otherwise English). French is the source: `t('texte français {x}', { x })` (`public/i18n.js`), dictionaries
  `public/i18n/en-*.js`; pages: `data-i18n` / `data-i18n-attr` translated by `translateDom()` (`theme.js` hides the page
  until then). Server: `src/i18n.js` translates the `error` field of responses according to `Accept-Language` (French without the header or
  with `*`, which is what Node's `fetch` sends), exact texts and patterns in `src/i18n-en.js`. `test/i18n.test.js` checks that every
  text has its translation with the same variables: never `t(\`…${x}…\`)`. Still in French: `?debug` log, texts
  meant for the AI model (tool descriptions). Playwright: context `fr-FR` by default (`scripts/pw.mjs`).
- Operations (2026-11-17): health probe `/api/health`; SIGTERM = clean shutdown; keep-alive 95 s (> Traefik's 90 s); apps
  precompressed at build time and served from disk (`precompressed/manifest.json`, size checked), otherwise on-the-fly compression
  bounded by `STATIC_CACHE_MB`; database snapshot every `BACKUP_EVERY_HOURS` h; log `auth.log` rotated at 5 MB.
- Versioned interface (2026-11-20, `src/assets.js`): behind Cloudflare, a fresh page was loading old `.js` files (Cloudflare
  keeps them and imposes 4 h on the browser, but not for the HTML). The server adds `?v=<hash of public/>` to the `src`/`href` of pages and to the
  `import` statements of modules; at the current version: `immutable`, otherwise `no-cache`. No `.js` loaded any other way in `public/`.
- Two-factor authentication (2026-11-17): TOTP (RFC 6238) encrypted with `CRAFTY_SECRET`, ticket of 5 min / 5 attempts between password
  and code, wrong code = failed sign-in (lockout, fail2ban), counter not reset by the password alone, hashed single-use recovery
  codes; the admin (or `accounts.mjs reset-2fa`) removes it. QR code: `qrcode-generator` (the only dependency added).
- Dashy SSO (2026-11-17): Mocky's protocol (HS256, 60 s, `aud` = `PUBLIC_ORIGIN`, unique `jti`), `state` checked by the server
  (`__Host-` cookie), configurable account creation (`sso_create_accounts`), linking of an existing account, role fixed at creation.
  Accepted exception to "no state modified in a GET": `/sso/dashy/callback`.
- Sign-in with Kosmy Board (2026-11-17, `src/kosmy-board.js`, `public/admin-sso.js`): OpenID Connect client of the Board, Kosmy
  convention `/auth/kosmy-board/login` (accepts `iss` and a same-origin `target_link_uri`) and `/auth/kosmy-board/callback` (`iss` checked,
  `client_secret_basic`). state, nonce and PKCE S256 kept on the server side (single use, 10 min) and tied to the browser by a cookie;
  ID token verified without a dependency (RS256 via `jwks_uri`, `iss`, `aud`, `exp`, `nonce`). Accounts linked by `sub` (column
  `users.kosmy_sub`), never by e-mail; "Link" as a POST from the signed-in account, "Unlink" with the password; automatic
  creation disabled by default and always as a regular user. Settings in the database (key `kosmy_board`, secret sealed with
  `CRAFTY_SECRET`, never sent back). Public addresses: `PUBLIC_ORIGIN`, otherwise that of the request. Like Dashy, signing in through the
  Board does not ask for Crafty's two-factor authentication (the Board has its own). GET exception: `/auth/kosmy-board/callback`.
- Admin inside Kosmy Board (2026-11-21, `src/kosmy-admin.js`, protocol `kosmy.board-admin.v1`, the Board's docs/admin-api.md): the
  Board's server calls `/api/kosmy-board/admin[/{section}]` with an RS256 token valid for one request (keys and settings of the single
  sign-on; `typ` kb-admin+jwt, iss, aud, exp, htm, htu, single-use jti kept in memory), then `sub` → linked, active, administrator account.
  Routes mounted before sessions, origin check and error translation; no CORS. The actions call the same
  functions as the administration page (`createAdmin` in `admin.js`, `ai.js`, `kosmy-board.js`), logged with `via: kosmy-board`.
  Temporary password generated by the server and shown once (`reveal`). From the Board: no action on one's own role, status,
  password or Kosmy link, nor on the issuer, the client ID or the client secret. Texts: dictionaries in `public/i18n/` + `BOARD_ADMIN`.
- Users managed by Kosmy Board (2026-11-23, `src/kosmy-users.js`, protocol `kosmy.board-users.v1`, the Board's docs/users-api.md):
  `GET /api/kosmy-board/users` (roles admin/user, restrictions: quota, all apps, one checkbox per app, AI assistant;
  linked accounts), `PUT`/`DELETE /api/kosmy-board/users/{sub}`. Same token and same `authenticate` as the admin inside the Board. The
  changes go through `createAdmin.updateUser` and `ai.updateConfig` (same log, `via: kosmy-board`). Account created without a
  password (`'!kosmy'`), username fixed at creation; linking of an unlinked account through the `users.email` column (PUT only);
  DELETE = `disabled` (already enforced everywhere: password, Board, Dashy, sessions, share links, admin inside the Board). At
  sign-in, `kosmy_board_access` is applied like a PUT (creation even without `createAccounts`, never any linking by e-mail,
  never any reactivation; the last active administrator keeps their role).
- Collapsible top bar (2026-12-12, `host.js` setBar): button at the end of the bar; collapsed bar = the full height for
  the app, handle at the top center with the document's status dot; choice kept in the browser (`craft-bar`).
- External storage (2026-12-12, `src/storage.js`, `public/storages.js`): Nextcloud (Login Flow v2 or app
  password), WebDAV, Google Drive (OAuth code + PKCE, sealed refresh token, OAuth client set by the admin), and
  for the admin a directory from `EXTERNAL_DIRS`. The server relays (credentials sealed, never sent back). External item =
  identifier `x~<storage>~<token>`, recognized by the usual file routes (mounted before `files.js`, `next('route')`
  otherwise) with the same response shapes; `POST /api/files/:id/copy` between locations (move: same location
  only). No versions, trash, thumbnails, favorites, sharing or Crafty quota; saving with `X-Base-Version`
  (409 if changed elsewhere, "Replace anyway"). An admin's storage can be shared (read-only or write); settings
  `storage_user_enabled`, `storage_private_hosts` (private addresses refused by default to regular accounts, check done in the
  connection's DNS resolution, redirects to another host refused). Verified against fake servers and a local
  directory; **Google Drive verified in production on 2026-12-12** (connection, opening a document in an app,
  editing, saving; the Google Drive API had to be enabled in the Google Cloud project); **Nextcloud and WebDAV not
  against a real server**. Errors from a storage (like those of the AI assistant and of the Kosmy Board link) as **424**, never 502 or 504:
  behind Cloudflare, a 502/504 response from the origin is replaced by its own page and Crafty's message was lost (seen on
  2026-12-12); field `detail` (the storage's response) added to the message and written to the server log.
- Production: no debugging tool visible; message log and "simulate a failure" only for an admin with `?debug`.
- The first account becomes admin, then public sign-up closes; the admin creates the other accounts
  (forced password change) and enables the apps account by account.
- Log of one line per sign-in event (fail2ban-compatible format) + audit log.

## Conventions

- Node 22 or later, ESM, tests with `node:test`, as few dependencies as possible.
- Answer me in French. Short, coherent commits.
- Language of the repository (2027-01-01): documentation, `CLAUDE.md` and comments of the deployment files in English, never French again.
  French remains the source of the interface texts (see "Language"). Code comments and script messages are still in French.
- License (2027-01-01): MIT, for Crafty's own code only. The README says that the project is unofficial: never suggest that the ArtCraft
  team makes, endorses or supports it, and never use the ArtCraft name or logos in Crafty's name or logo.
- Do not publish anything and do not expose any port outside `localhost` without asking me.

## Roadmap (phases 0 to 3 done on 2026-11-14; 4 prepared, 5 and 6 done on 2026-11-17)

0. Throwaway prototype: PdfCraft then WordCraft in a host page, with a record of the real behaviors (`PHASE0.md`, `FINDINGS.md`). **Done.**
1. Server skeleton: accounts, sessions, lockout, limits, logs. **Done** (sign-up can be opened by the admin, guest mode).
2. File API: routes, quotas, versions, audit. **Done** (folders, 10 versions by default, last app per file).
3. Interface: sign-in, file explorer (home page), host page, administration, light/dark theme. **Done.**
   Autosave and theme of both apps: **done** (`?control` always active). Still open:
   `TRUST_PROXY` verified for real (phase 4).
4. Coolify deployment: **prepared, not installed** (installation at the end of the project). Image built and tried locally:
   health, clean shutdown, restart without loss, snapshot and restore (verified). Still to do on the VPS: Coolify
   resource, domain, `TRUST_PROXY` verified (tool: Administration → System), `SCRYPT_N` measured, copy of the backups off the VPS.
5. Operations: `update-app.mjs` (SolidCraft moved from 0.41.0 to 0.44.1 with it, on 2026-11-17), fail2ban (filter tested in Node, not
   with `fail2ban-regex`), `accounts.mjs`. **Done.**
6. Options: sharing **done**; two-factor authentication (TOTP + 10 recovery codes) **done**; Dashy SSO **done**, tested with tokens
   signed the way Dashy does, **not with a real instance**.

Adding an app = `npm run fetch <slug>` (or `<owner>/<slug>` outside `storytold`: MailCraft, SolidCraft), read its `HOSTING.md`,
probe it in Chrome (`ready`, `accept` of its Open dialog, `commands()`, `localStorage` keys, CSP), then complete its entry in
`apps.json`: `name`, `description`, `category` (genre on the home page: `office`, `image`, `design`,
`3d`, `media`, `tools`; labels and order in `public/explorer.js`, any other value → "Other"), `extensions` (edited),
`imports` (only opened), `prefKeys` (settings keys found), `control.save` (save command: id, or
`{command|request, params}` with `{name}` = document name) and `control.theme` (`light`/`dark`/`system` → command). Add its
case to `e2e/apps.e2e.mjs` and get `npm run test:e2e` to pass.
Verified apps: PdfCraft 0.21.1 and WordCraft 0.18.1 (phase 0); GridCraft 0.19.1, DeckCraft 0.18.1, CadCraft 0.20.1 and
FigCraft 0.18.1 (2026-11-14, `FINDINGS.md`); in intercept mode DesignCraft 0.20.1, SoundCraft 0.20.1, VectorCraft 0.24.1,
TextureCraft 0.6.1, MaterialCraft 0.4.1, EffectCraft 0.24.1, Craft Anything 0.6.1 (2026-11-14), SolidCraft 0.44.1 (2026-11-17, e2e test
passed again). Not verified: none. MailCraft 0.13.0, PhotoCraft 0.23.1, FilmCraft 0.20.1 and LightCraft 0.21.1: verified on 2026-11-17 (e2e tests).
**All the apps in the catalog that have a web version are active** (2026-11-17). Three mechanisms added that day:
- `alias` (apps.json): a path prefix read from elsewhere in the app's folder, like an nginx alias (PhotoCraft 0.23.1:
  `app/snippets/` → `snippets/`, a defect in its packaging); `vendor/` intact, `safeFile` refuses any escape from the folder.
- `control.projectMedia` (regular expression, group 1 = name as a JSON string): project that references its media without containing them (FilmCraft:
  `"path": "/files/<name>"`). On opening, the Crafty files with these names (project folder first, `GET /api/files?name=`)
  are sent before the project through the bridge; missing → warning, to be relinked in the app.
- Intercept mode is also ready when the API exposes `command()` (LightCraft); its OPFS library (`library/`, `originals/`) follows the
  account (`data`), `thumbs/` is only erased. Limit: whole snapshot, 512 MiB at most, sent back at every change.
A new version of a verified app must pass `npm run test:e2e` again before being pinned.
Updates of 2026-12-21 (`FINDINGS.md`, tag passed to `update-app.mjs`: without it, `fetch-app` may take a nightly):
GridCraft 0.20.0, DeckCraft 0.20.0, CadCraft 0.22.1, FigCraft 0.21.0, PhotoCraft 0.24.6, LightCraft 0.23.0, DesignCraft 0.23.0,
SoundCraft 0.21.0, Craft Anything 0.7.0, SolidCraft 0.68.0, VectorCraft 0.26.0, EffectCraft 0.27.0, FilmCraft 0.21.1,
MaterialCraft 0.5.0 (reopening by dropped file: its simulated keystrokes no longer work) and MailCraft 0.17.1. Kept at
the old version: PdfCraft 0.21.1 (0.23.2 only answers `window.pdfcraft` at the app's next repaint), WordCraft 0.18.1
(0.21.0 and 0.22.0: font box stuck on "Loading fonts…", missing fonts dialog at opening, wasm twice as big), TextureCraft 0.6.1 (0.7.4 starts without a project, and a new project requires
a mesh); MailCraft 0.18.0 only has a web `.tar.gz`, which `fetch-app` does not read.
**Intercept mode (decision of 2026-11-14)** for apps without a bridge (`mode: "intercept"` in `apps.json`): no
`?host=parent`; ready when `window.wasmBindings` (or its API) exists; Open = Crafty picker handed to its file field;
Save = `<a download>` download or `showSaveFilePicker` captured (`public/intercept.js`); reopening from Crafty by
dropped file (`control.open: "drop"`, default), Ctrl+O simulated on the focused canvas (`"keys"`: file handed to the field, to
`showOpenFilePicker` or to rfd's fallback window), or an API command (`control.open: {command, params, fetch?}` with `{name}`,
`{base64}`, `{path}`). `control.saveData` (`{command, params, field | read, title?}`): Crafty holds Ctrl+S and has the
document serialized by the API (VectorCraft, EffectCraft). The handles and promises returned to the iframe must be from its own context (wasm-bindgen
checks `instanceof`). No "modified" state: a keystroke or a click since the last save counts as a possible
change ("Remember to save"). No autosave and no theme. `imports: ["*"]` = any file (Craft Anything, read-only).
The capture of downloads also applies in bridge mode (PdfCraft exports stored in Crafty).
Active: DesignCraft, SoundCraft, VectorCraft, TextureCraft, MaterialCraft, EffectCraft, Craft Anything, SolidCraft (2026-11-14),
MailCraft 0.13.0 (2026-11-17, one mailbox per account; 0.12.0 crashed), PhotoCraft and LightCraft (2026-11-17). With the bridge: FilmCraft
(2026-11-17, no theme: no command). Disabled: none.

An app is only offered if `enabled: true` in `apps.json` (`fetch-app` sets `false`). See `FINDINGS.md` for each
app.
