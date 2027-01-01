# Implementation plan: craft-host

Complements `CLAUDE.md` (decisions, message contract, rules) and `PHASE0.md` (the prototype's brief).
Written on 13 November 2026 from a reading of `storytold/pdfcraft` (commit `ec31c55`), `storytold/craft-libs`
(commit `75c70fa`), `PetitOursManu/Mocky` (commit `bb6cc99`) and the `packaging/web` READMEs of WordCraft and PhotoCraft.
Initial version: everything came from reading the code and the READMEs. **Updated on 13 November 2026 after
phase 0** (`FINDINGS.md`, PdfCraft 0.21.1 and WordCraft 0.18.1): verified points are marked "(verified)",
corrections "(corrected by phase 0)".

## 1. What the PdfCraft repository really allows

- The web version is a static site with no server code. Without a host, "Save" is a browser download
  (function `download` in `crates/ui-egui/src/editing/save.rs`).
- Host mode documented in `packaging/web/README.md`: same-origin iframe (`?host=parent`, `postMessage`) or same
  document (`data-host="page"`, events on the canvas `id="pdfcraft"`). In this mode, the app hands the bytes
  of the PDF to the page, which decides where they go (verified for Save and Save as). **Corrected by phase 0:
  exports (Word, text, image...) remain browser downloads**, they do not go through the host.
- `?control` adds `window.pdfcraft` (`request`, `execute`, `commands`, `docInspect`, `uiInspect`, `screenshot`) (verified).
  `file.save` and `file.save_as` confirmed by `commands()` (verified).
- The zip contains `HOSTING.md`, the up-to-date hosting documentation for that version: this is the one to read at every update.
- Stated limits: 512 MiB when opened by the host, name cut to 255 characters, files from the host treated as untrusted.
- MIT or Apache-2.0 license. The ArtCraft logos may only be used unchanged and with PdfCraft: the intact official zip complies with this rule.
- The project is in alpha (created in late September 2026): pin the versions and rerun the prototype at every update.

## 2. Catalog

- 17 apps on https://getartcraft.com/apps, 16 with a web version (FilmCraft has none). Five in early alpha
  (PhotoCraft, PdfCraft, AniCraft, FigCraft, Craft Anything), twelve in development.
- Public repositories `github.com/storytold/<slug>` for: photocraft, vectorcraft, lightcraft, effectcraft, anicraft, designcraft,
  figcraft, texturecraft, materialcraft, soundcraft, wordcraft, deckcraft, cadcraft, gridcraft, craft-anything, filmcraft.
- **Verified in phase 0**: PdfCraft 0.21.1 and WordCraft 0.18.1 (zip, host mode, saving, CSP, e2e test).
- **Verified on 2026-11-14**: GridCraft 0.19.1, DeckCraft 0.18.1, CadCraft 0.20.1, FigCraft 0.18.1 (`FINDINGS.md`). Among the
  other repositories, only these four document `?host=parent`; PhotoCraft, VectorCraft, LightCraft, EffectCraft, DesignCraft,
  TextureCraft, MaterialCraft, SoundCraft have a web zip but no documented host mode (read in the docs, 2026-11-14).
  Differences between the two: see `FINDINGS.md` § 10 (notably `window.wordcraft`, always exposed).
  PhotoCraft is packaged differently (read in the docs): 24 MiB wasm before compression, split into chunks of 20 MiB at most,
  its own Dockerfile and `nginx.conf`, host mode not mentioned in the README. **The other 14 are not verified.**
- Release file names (verified for PdfCraft and WordCraft): `<slug>-web-<version>.zip`, with `SHA256SUMS.txt`,
  its `.asc` signature and the asset's hash in the GitHub API. The zip contains a root folder `<slug>-web-<version>/`.

## 3. Architecture

A Node/Express service behind Traefik in Coolify, a `/data` volume. Official zips in `vendor/<slug>/<version>/`,
served as static files after the session is checked.

| Component | Role |
| --- | --- |
| Sign-in page | Shown before any app is loaded (61 MB wasm, 13 MB in Brotli 11: verified) |
| "My documents" | List, upload, rename, delete, space used, "Open with..." |
| Host page | Loads the chosen app, sends it the document (`<slug>:open`), receives the bytes (`<slug>:save`) and sends them to the API |
| File API | Authenticated routes, owner checked on every call, quotas |
| Storage | SQLite (accounts, sessions, metadata) + files on disk under UUIDs |
| App registry | `apps.json`: identifier, name, pinned version, folder, accepted extensions, maximum size, mode (iframe or page), enabled or not |

Choice: **same-origin iframe** (`?host=parent`) rather than the "same document" mode, because according to the README the app
then only answers the parent window, whereas in the other mode any script on the page can drive it. The exact format of the
messages is in the `craft-web-host` contract (summarized in `CLAUDE.md`, with the verified real behavior). The same-origin
iframe works for both apps (verified), including with a strict CSP.

Multiple apps: one path per app (`/apps/<slug>/`), a single origin (with a parent from another origin, the app runs as if it
were not framed), a document opened by the app chosen from its extension, routing on `handoff` (the host stores the file, opens
it in the app that edits it, answers `handoff-done`), per-account app permissions, one folder per app and per version with an
update script.

## 4. Sign-in: what we take from Mocky

Read `PetitOursManu/Mocky`: `server/index.js` (hashing ~l.437, sessions ~l.816, `/api/login` ~l.1096), `server/auth-lockout.js`,
`server/storage-quota.js`, `deploy/fail2ban/mocky.conf`.

| Item | In Mocky | Decision |
| --- | --- | --- |
| Password | Node's scrypt, 16-byte salt, constant-time comparison, 8 characters minimum | Reuse with corrections 1 and 2 |
| Session | Random token in a cookie that is `httpOnly`, `sameSite: lax`, `secure` depending on HTTPS, sliding 90-day expiry | Reuse with correction 3 |
| End of session | All of an account's sessions revoked when the password changes | Reuse as is |
| Attempt limits | 8 attempts per minute and per IP + account locked after 10 failures for 15 minutes (`auth-lockout.js`, 72 lines, with tests) | Reuse as is, with correction 4 |
| Accounts | The first account becomes admin, then public sign-up closes; the admin creates the others, with a forced password change | Reuse as is |
| Log | One line per sign-in event in fail2ban format + audit log | Reuse as is |
| Disk quota | Global cap tracked in memory | Adapt into a per-user quota, tracked in the database |
| Headers | `nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, HSTS under HTTPS, no CSP | Reuse with correction 6 |
| Dashy SSO | 60-second HS256 token, audience checked, single use (`jti`) | Optional, phase 6 |

The 6 corrections (details in `CLAUDE.md`): asynchronous and more expensive scrypt; dummy hash when the name does not exist;
hashed session tokens (SHA-256); correct `TRUST_PROXY` behind Cloudflare + Traefik; `Origin` / `Sec-Fetch-Site` check
on modifying requests; tested CSP (`worker-src 'self'`, probably `'wasm-unsafe-eval'`).
Finding from reading the code: I found neither a CSRF token nor an origin check in Mocky, everything relies on `sameSite: lax`.
SQLite rather than JSON files (Mocky rereads `users.json` on every authenticated request).

## 5. File API

| Route | Use |
| --- | --- |
| `GET /api/files` | List of the account's documents, with size, date, app |
| `POST /api/files` | Upload (binary body, name in a header) |
| `GET /api/files/:id` | Read the bytes |
| `PUT /api/files/:id` | Replacement by the app's save (previous version kept) |
| `PATCH /api/files/:id` | Rename |
| `DELETE /api/files/:id` | Delete |
| `GET /api/files/:id/versions` | Old versions, with restore |

Mandatory rules:

- No user-supplied name on disk (UUID; the displayed name lives in the database): eliminates path traversal.
- Owner checked on every call; someone else's file answers 404, not 403.
- Validation by type on upload: header bytes when the format has them (`%PDF-` for a PDF), otherwise extension; list of
  extensions per app in the registry; maximum size per app; number of files per account.
- Per-user quota tracked in the database; a write that fails returns a visible error (Mocky documents the opposite problem:
  a full disk that makes writes fail silently).
- Atomic write: temporary file, then rename.
- Responses: correct `Content-Type`, `X-Content-Type-Options: nosniff`, explicit `Content-Disposition`, never serve the data folder directly.
- Audit log (sign-in, upload, save, deletion, account concerned).
- Backup of the `/data` volume as part of the VPS backups.
- Large files: `ready.file` is `false` for PdfCraft and WordCraft (verified): send `bytes`. Keep the `Blob` code
  (`{ name, file, size }`) for an app that would announce `file: true`. Measured memory: 100 MB PDF → +95 MiB of
  wasm memory; 40 MB DOCX (image) → +342 MiB. Plan a maximum size per app lower than 512 MiB.
- **Validation before `open` (corrected by phase 0)**: the apps do not send `failed` for a rejected file. The
  server checks the type (header bytes) on upload; the host page, with `?control`, can read `docInspect()` after the `open`.
- `saved` acknowledgement: sent (with the `id` of the `save`) only after a 2xx response from the API. **Corrected by phase 0:
  neither app sends an `id`, and they switch to `dirty:false` as soon as the `save` is sent, even if storage fails.** The host
  page therefore keeps its own state: `unsaved = dirty from the app OR last save not stored`. On failure:
  error banner, retry, warning before leaving. The `saved` code stays in place for a future version.
- Save as: neither app shows a name dialog in the browser (`saveAs:true`, same name): the host page
  asks for the name and creates a new file.
- PdfCraft exports: browser downloads, outside storage (see § 6).
- Autosave (**verified** for both): on `dirty:true`, a timer (for example 30 s without a new `dirty`),
  then `execute("file.save")` through `window.<app>`; no dialog, selection and focus preserved. Trigger it only if
  the document is modified (a clean document still produces a `save`). Limit: a hidden tab only answers once
  visible; also trigger it on `visibilitychange` (on return) and rely on the warning before leaving.
  WordCraft refuses its own autosave in the browser (verified).

## 6. Security specific to hosting multiple apps

- All the apps share the site's origin. The README requires `allow-same-origin` in a sandboxed iframe (otherwise no more storage),
  so there is no real isolation between them: a flaw in an app that opens a booby-trapped file could call the API with the
  person's session. The `httpOnly` cookie prevents the token from being stolen, not from being used, and the origin check does
  not block a same-origin call.
- Countermeasures: unmodified, pinned official zips (SHA-256 hash verified when the release publishes one); file versions kept;
  per-account API rate limits; log; give each account only the apps it needs.
- `?control` / `window.<app>`: any script of the same origin can drive the app (README of `craft-web-api`). Enable it only for
  autosave, not by default. **WordCraft always exposes it** (verified): it cannot be disabled; this is one more argument
  for giving each account only the apps it needs.
- Downloads: PdfCraft's exports go out as direct downloads (verified), outside the quotas and outside the log. An iframe with
  `sandbox` but without `allow-downloads` would block them, but the exports would then silently stop working. **Decision to be made.**
- Strict CSP verified (see `CLAUDE.md`), hashes computed per app and per version at server startup.
- If documents containing personal data are stored: encryption of the disk and of the backups to be decided before going live.

## 7. Phases (each one ends with a verifiable criterion)

| Phase | Content | End criterion |
| --- | --- | --- |
| 0. Throwaway prototype | `PHASE0.md` | **Done on 2026-11-13.** Open, edit, save, reload, find it again: verified for both. `saved` impossible (no `id` sent). `FINDINGS.md` answers the 11 questions |
| 1. Server skeleton | Express + SQLite, accounts, hashed sessions, first account admin, lockout, limits, fail2ban logs, tests taken from Mocky | **Done on 2026-11-14** (`test/auth.test.js`): sign-in/sign-out, lockout, per-IP limit, hashed sessions, origin check. **Not verified**: real IP behind Cloudflare and Traefik (phase 4) |
| 2. File API | Routes, per-user quotas, versions, atomic write, audit | **Done on 2026-11-14** (`test/files.test.js`): owner (404), names, signature, quota, size, pruned versions, folders, deletion of the bytes. Interrupted write: only the cleanup of the temporary file |
| 3. Interface | Sign-in, "My documents", host page ("unsaved" state kept by the host, autosave), warning before leaving | **Done on 2026-11-14** (`e2e/apps.e2e.mjs`, Chrome): sign-in, explorer, double-click, Ctrl+S, new version, reload, failure alert and retry, guest. Autosave: done and verified in Chrome (PdfCraft, WordCraft) |
| 4. Coolify deployment | Dockerfile (Node + folders of the zips **precompressed in Brotli 11 and gzip at build time**), `/data` volume, domain, CPU and memory limits, volume backup | **Prepared on 2026-11-17, not installed** (`docs/DEPLOYMENT.md`): image built, restart without loss, snapshot and restore tried (verified locally). Remaining: VPS, domain, `TRUST_PROXY` |
| 5. Operations | App update script, fail2ban rule, account creation by the admin | **Done on 2026-11-17**: `update-app.mjs` (verified: SolidCraft 0.41.0 → 0.44.1), `deploy/fail2ban/`, `accounts.mjs`. Sessions in `/data`: a redeployment signs nobody out |
| 6. Options | Dashy SSO, two-factor authentication, sharing a document | **Done**: sharing (2026-11-15), two-factor authentication and Dashy SSO (2026-11-17, `test/twofactor.test.js`, `test/sso.test.js`); SSO not tried with a real Dashy instance |

Adding an app to the catalog (to be repeated for each one, FilmCraft excluded): read its `packaging/web/README.md` and confirm
web zip + host mode; entry in `apps.json`; prototype (open, edit, save, `saved`, reload, `handoff` if relevant);
measure size and memory; enable it for the accounts concerned. Order: PdfCraft, WordCraft, then the rest.

## 8. Risks

- Message format: verified for PdfCraft 0.21.1 and WordCraft 0.18.1. The contract provides for more (`id`, `saved`, `failed`,
  `handoff`) than what the apps send: an update may change the behavior. The e2e test breaks on purpose if an `id` appears.
- Autosave through `window.<app>`: verified, except for a hidden tab (no answer until it is visible).
- Storage failure invisible to the app (it believes it is saved): the host must display it itself.
- Maturity: twelve apps "in development", five in early alpha; a web version may exist without being usable.
- Heterogeneous packaging: PhotoCraft splits its wasm and its README warns against hosts that answer `index.html` to any
  unknown path: answer 404 for missing files.
- Licenses: only PdfCraft's (MIT or Apache-2.0) is known. Read each app's license and its redistribution terms
  before enabling it.
- Size (verified): 61 MB wasm for PdfCraft and WordCraft, 13 MB in Brotli 11, 16 MB in Brotli 9; + 12 MB of incompressible
  OCR models at PdfCraft's first OCR. Browser memory: 150 to 320 MiB without a document. 24 MiB before compression for
  PhotoCraft (read in the docs). Hashed files with a long cache, precompression at build time.
- An identical contract does not mean identical behavior: an app may implement the bridge partially.
- App preferences in the iframe's `localStorage`: they do not follow the account from one device to another (acceptable at first).
- Service exposed on the Internet: Node dependencies up to date, fail2ban active, real IP verified.
- Everything runs in the browser: negligible server load (no Selkies-style remote desktop, ruled out for its CPU cost and the lack of separate accounts).

## 9. Sources read

- https://getartcraft.com/apps
- https://github.com/storytold/pdfcraft: `packaging/web/README.md`, `crates/ui-egui/src/editing/save.rs`, `apps/pdfcraft-web/src/api.rs`
- https://github.com/storytold/craft-libs: `crates/web-host/README.md`, `crates/web-api/README.md`
- https://github.com/storytold/wordcraft and https://github.com/storytold/photocraft: `packaging/web/README.md`
- https://github.com/PetitOursManu/Mocky: `server/index.js`, `server/auth-lockout.js`, `server/storage-quota.js`
