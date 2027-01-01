# Phase 0: findings

Written on 2026-11-13 on Windows 11, Chrome 157.0.8103.51 (installed), Node 24.22, prototype server
on `127.0.0.1`. Versions tested: **PdfCraft 0.21.1** (`pdfcraft-web-0.21.1.zip`) and **WordCraft 0.18.1**
(`wordcraft-web-0.18.1.zip`), both tied to `storytold/craft-libs` at commit `fd5e2fe` (read in their `Cargo.lock`).

Legend: **verified** = observed by running it; **read** = found in the code or the docs, not observed;
**not verified** = neither.

Means of observation:

- the browser built into the Claude app (PdfCraft, with mouse and keyboard);
- Chrome driven by Playwright (`playwright-core`, installed Chrome; the Chromium in this machine's Playwright
  cache does not start: "side-by-side configuration is incorrect"), headless and headed (`HEADED=1`);
- `window.<app>` (`?control`) to drive the app and read its state (`docInspect`, `uiInspect`);
- the host page log (`public/host.js`), which shows every message received and sent.

## Summary: what changes compared with the plan

1. **Neither app sends an `id` in `save`.** The host can therefore never answer `saved`,
   and the app declares itself "saved" (`dirty:false`) **before** knowing whether the host has stored the file,
   including when the storage answers 500. The host must keep its own "not saved" state.
2. **Neither sends `failed` for a rejected file** (invalid file, wrong format, `Blob` not
   supported). The error only appears in the app (notification) and in the console.
3. **`ready.file` is `false` for both**: no opening by `Blob`, `bytes` must be sent.
4. **PdfCraft's exports (Word, text...) go out as browser downloads**, not as `save`: they
   bypass the host and the storage. WordCraft's exports (PDF, PNG) do go through `save`.
5. **`window.wordcraft` exists without `?control`**: in WordCraft, any script of the same origin can drive
   the app, always. PdfCraft respects `?control`.
6. **Autosave through `execute("file.save")`: works** in both, with no dialog,
   without losing the selection or the focus. But a hidden tab does not answer until it is visible.
7. **CSP**: the starting policy breaks both apps (inline script and style in `index.html`).
   A strict policy with SHA-256 hashes works, OCR included. Trusted Types breaks OCR.
8. **Real weight 4 times higher than the docs say**: wasm of 60.6 MB (PdfCraft) and 61.0 MB (WordCraft); 16.2 and
   15.6 MB with Brotli 9; 13.7 and 13.1 MB with Brotli 11. The docs state "13 MB, 5 MB compressed".
9. No `handoff` observed.
10. Playwright + headless Chrome loads both apps, even without a GPU: an end-to-end test exists
    (`npm run test:e2e`).

The exit criterion "receive `saved`" is **impossible to meet** with these versions (point 1). The rest of the
path (open, edit, save, reload the host page, get the file back through `GET /api/echo/:id`)
is verified for both.

---

## 1. Actual messages

**Verified** (host page log, both apps).

| | PdfCraft 0.21.1 | WordCraft 0.18.1 |
|---|---|---|
| `ready` | `{type:"pdfcraft:ready", version:"1", appVersion:"0.21.1", file:false}` | `{type:"wordcraft:ready", version:"1", appVersion:"0.18.1", file:false}` |
| After `ready` | nothing | spontaneous `wordcraft:dirty` `{dirty:false}`, before any `open` |
| `open` received | no message in return | no message in return |
| Edit | `pdfcraft:dirty {dirty:true}` | `wordcraft:dirty {dirty:true}` |
| Save | `pdfcraft:save {name, bytes, saveAs}` then `dirty:false` | `wordcraft:save {name, bytes, saveAs}` then `dirty:false` |
| `id` in `save` | never | never |
| `failed`, `handoff` | never observed | never observed |

- Exact `type` strings: `<slug>:ready`, `<slug>:dirty`, `<slug>:save`. No undocumented type received.
- The host sent `host` `{version:"1"}` (and `{version:"1", handoff:true}` for question 8): no visible reaction.
- **Read** (`apps/pdfcraft-web/src/main.rs` at tag `v0.21.1`): `post_ready(version, false)`,
  `post_save(name, bytes, None, save_as)`, `post_failed` only if the app does not start, no
  `post_handoff`. The common library (`craft-web-host` at commit `fd5e2fe`) can carry an `id` and a
  `handoff`: it is the app that does not use them. WordCraft's code was not read.
- The strings `handoff`, `handoff-done` and `saveAs` are present in both wasm binaries (read, `grep`).

## 2. Opening a document

| | PdfCraft | WordCraft |
|---|---|---|
| Content displayed | **verified** (3-page PDF, screenshots) | **verified** (3-paragraph DOCX, screenshots, `docInspect().blocks`) |
| Document at startup in host mode | home screen, no document | no document (`docInspect()` answers "no document is open") |
| Invalid file (`invalid.pdf` / `invalid.docx`) | **no `failed`**. Transient notification "Couldn't open invalid.pdf: the file is not a readable PDF..." (readable through `docInspect().notice`). The previous document stays open | **no `failed`**. Message in the status bar "Couldn't open invalid.docx..." and console warning `not a valid zip package` |
| Wrong format | `.docx`: notification "Office documents open only in the desktop app, which converts them with LibreOffice". No `failed` | `.pdf`: console warning `unsupported format .pdf`. No `failed` |

Consequence: the host does not know whether the opening succeeded. With `?control`, `docInspect()` can be read
(PdfCraft: `documents`, `notice`; WordCraft: throws an error as long as no document is open); without
`?control`, the file must be validated on the server before it is sent.

## 3. Saving

| Action | PdfCraft | WordCraft |
|---|---|---|
| Ctrl+S | **verified** (keyboard, built-in browser and Playwright): `save {name:"test.pdf", saveAs:false}`, without `id` | **verified** (keyboard, Playwright): `save {name:"test.docx", saveAs:false}`, without `id` |
| Save As | **verified** (File menu and `execute`): `saveAs:true`, **same name**, no dialog asking for a name | **verified** (`execute("file.saveAs")`): `saveAs:true`, same name, no dialog |
| Export | **verified**: `export.docx` and `export.text` produce a **browser download** (`test.docx`, `test.txt`), no message to the host. `export.text`/`export.image` first open an options dialog | **verified**: `file.exportPdf` → `save {name:"test.pdf", saveAs:false}`; `file.exportPng` → `save {name:"test.png", saveAs:false}` |
| `dirty:false` after `saved` | not applicable: never an `id`, so never a `saved` | same |
| Without `saved`, does it stay "modified"? | **no**: `dirty:false` arrives between 10 ms and 1 s after the `save`, whether the storage answers 201 or 500 ("failing storage" trial) | **no**, same; the title shows "test — Saved" although the storage answered 500 |

"Save As" does not ask for a name in the browser: if another name is wanted, it is the host that asks for it.

## 4. Same file saved again twice

**Verified** (`execute("file.save")` twice with no edit in between).

- Both send a second `save`, **without `id`** in both cases: the question "same `id` or new one" does not arise.
- PdfCraft: identical bytes (same SHA-256).
- WordCraft: different bytes (6,617 then 6,620 bytes) with no change to the content. Cause **not verified**
  (probably a date or a revision number in the DOCX package).
- Saving an unmodified document still produces a `save`: autosave must only
  trigger `file.save` if the document is modified.

## 5. Large files

- `ready.file` is `false` for both: **verified**. Sending `{name, file, size}` anyway:
  PdfCraft ignores the file with the console warning "host file test.pdf came as a File; PdfCraft reads bytes only; not opened";
  WordCraft does not open it, with no message. Neither sends `failed`. **Verified.**
- The `Blob` mode can therefore not be measured; measurements with `bytes` only (headless Chrome, Windows private
  memory of the Chrome processes):

| | File | wasm linear memory before → after | Renderer process (private) before → peak → +25 s | Opened in |
|---|---|---|---|---|
| PdfCraft | 100.0 MB PDF, 50 pages | 30 → 125 MiB | 149 → 356 → 257 MiB | less than 3 s |
| WordCraft | 40.0 MB DOCX (one 3,650 × 3,650 PNG image) | 25 → 367 MiB | 318 → 513 MiB | less than 3 s |

- The wasm linear memory does not go back down (this is how WebAssembly normally works).
- WordCraft already takes about 320 MiB without a document, PdfCraft about 150 MiB.
- The 512 MiB limit on the app side was **not** tested.
- For WordCraft, the 40 MB DOCX is the largest reasonable file made here (incompressible image);
  a real DOCX of this size would mostly consist of images, like this one.

## 6. `?control` and autosave

| | PdfCraft | WordCraft |
|---|---|---|
| `window.<slug>` without `?control` | absent (it is the `<canvas id="pdfcraft">`, with no functions) | **present with all the functions** (as its `HOSTING.md` states) |
| With `?control` | `request`, `execute`, `commands`, `docInspect`, `uiInspect`, `screenshot` | same |
| Shape of `commands()` | `{commands:[{id,label,menu,shortcut,enabled}]}`, 224 commands | array `[{id,label,location,params,shortcut,enabled}]`, 675 commands |
| Save command | `file.save` (Save As: `file.save_as`) | `file.save` (Save As: `file.saveAs`) |
| Return value of `execute("file.save")` | `{"ran":"file.save"}` | `{"bytes":6617,"downloaded":"test.docx"}` |
| Effect | immediate `save` (≤ 10 ms), no dialog | same |

- **Verified**: after `execute("file.save")`, the selection (WordCraft), the page, the zoom, the tool, the mode
  (PdfCraft) and the keyboard focus are unchanged; typing continues normally right after.
- **Verified** (built-in browser hidden): a hidden tab does not answer: `commands()` failed after 30 s
  with "pdfcraft did not answer ui.commands within 30 s (a hidden tab answers when it is shown again)".
  A timer-driven autosave therefore does not go out when the tab is in the background.
  The README states that an expired request may still run later.
- **Verified**: WordCraft's native autosave (`file.autosave`, switch in the bar)
  refuses to turn on in the browser: "AutoSave isn't available in the browser".
- PdfCraft offers no autosave command (`commands()` list).

## 7. CSP

**Verified** with both apps: opening, editing, saving; for PdfCraft, OCR
(`ocr.recognize`, "Force OCR" option): worker loader requested twice, `models/*.onnx`, `*_loader.js`, `.js`,
`_bg.wasm` loaded with no violation. The OCR result itself was not checked.

Starting policy: both apps fail to start (no `ready` within 25 s):

```
Executing inline script violates the following Content Security Policy directive 'script-src 'self' 'wasm-unsafe-eval''. Either the 'unsafe-inline' keyword, a hash ('sha256-DcIrCr8IZg9N1yHRr4c+Yz2tU8EO8pojr6RenAIhOCY='), or a nonce ('nonce-...') is required…
Applying inline style violates the following Content Security Policy directive 'default-src 'self''. … a hash ('sha256-LP5wW9+6blEd+MllZJTg1sH5bA+xZIiFY5q+vHTAJNA=') …
```

Cause: `index.html` (generated by trunk) contains an inline `<script type="module">` and an inline `<style>`.

Strictest policy that works (the hashes change with every version: the server computes them
at startup from `index.html`, `CSP=auto` mode by default in `server.js`):

```
default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'sha256-<inline script>';
style-src 'self' 'sha256-<inline style>'; worker-src 'self'; img-src 'self'; connect-src 'self';
font-src 'self'; frame-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none';
object-src 'none'; frame-ancestors 'self'
```

Hashes for these versions: PdfCraft script `sha256-DcIrCr8IZg9N1yHRr4c+Yz2tU8EO8pojr6RenAIhOCY=`, style
`sha256-LP5wW9+6blEd+MllZJTg1sH5bA+xZIiFY5q+vHTAJNA=`; WordCraft script
`sha256-uT4pEsEr7Qc9nu2h763DNoejMQ9XLCuSl2qptrt2dWg=`, style `sha256-IcBydvQ/LvIHu1Hnj80dBF1niTxNsRLzvcaMNRl+lBg=`.

- `blob:` and `data:` are needed neither for `worker-src` nor for `img-src` in these scenarios.
- `require-trusted-types-for 'script'` breaks PdfCraft's OCR: "This document requires 'TrustedScriptURL'
  assignment. The action has been blocked." (the workers no longer start, only the models are loaded).
  The rest works. Do not set it.
- **Not verified**: image insertion, clipboard, printing, fonts, drag and drop.

## 8. Routing to another app (`handoff`)

**No `handoff` observed**, with `host {handoff:true}` sent. Scenarios tried:

- PdfCraft: open a `.docx` → refused locally ("Office documents open only in the desktop app");
  `export.docx` → browser download, no `handoff`.
- WordCraft: open a `.pdf` → refused locally (`unsupported format .pdf`).
- Not tried: "Attach a file" (`edit.attach`), "Insert pages from file" (`page.insert`),
  "Images" (`insert.picture`): they open the browser's file picker, which the host cannot feed.

**Read**: PdfCraft 0.21.1 never calls `post_handoff`. No simple scenario found: routing
remains to be planned for, but not to be built as long as no app emits it.

## 9. Weight and timings

**Verified**, measured by the server (response bodies) with an empty browser cache, on `localhost`:

| | Zip | Unpacked | raw wasm | Transferred on load (Brotli 9 on the fly) | `ready` after the iframe's `src` |
|---|---|---|---|---|---|
| PdfCraft | 34.4 MB | 62 MB | 60.6 MB | 16.21 MB (of which wasm 16.19) | 375 to 436 ms |
| WordCraft | 22.5 MB | 59 MB | 61.0 MB | 15.64 MB (of which wasm 15.61) | 516 to 576 ms |

wasm compression, measured (size / CPU time on this machine):

| | gzip 9 | Brotli 5 | Brotli 9 | Brotli 11 |
|---|---|---|---|---|
| PdfCraft | 21.97 MB / 1.5 s | 17.23 MB / 1.2 s | 16.19 MB / 7.8 s | 13.65 MB / 149 s |
| WordCraft | 22.56 MB / 1.4 s | 16.49 MB / 1.0 s | 15.61 MB / 5.5 s | 13.10 MB / 121 s |

- First load after a server start: 6.2 to 6.6 s until `ready`, because the server compresses the wasm
  on the fly. It must be **precompressed at build time** (Brotli 11 + gzip) and the `.br`/`.gz` files served.
- PdfCraft's OCR, on first use: worker 3.4 MB (0.82 MB in Brotli), models 12.2 MB **incompressible**
  (`.onnx`, gain < 1%).
- Timings on `localhost` say nothing about the network: at 50 Mbit/s, 13 MB take about 2 s (calculated, not measured).

## 10. Differences between PdfCraft and WordCraft

| Topic | PdfCraft 0.21.1 | WordCraft 0.18.1 |
|---|---|---|
| `dirty` after `ready` | no | spontaneous `dirty:false` |
| `window.<slug>` | only with `?control` | always |
| `commands()` | object `{commands:[…]}`, `snake_case` ids (`file.save_as`) | array, `camelCase` ids (`file.saveAs`) |
| Exports | browser download (bypasses the host) | `save` to the host |
| Opening error | notification, readable through `docInspect().notice` | status bar and console |
| Saving again with no edit | identical bytes | different bytes |
| `?cpu` flag | accepted | ignored (documented: only `?webgl`) |
| Console log | silent | logs the rendering engine, egui warnings |
| Memory without a document | about 150 MiB | about 320 MiB |

## 11. Automated tests

**Verified**: headless Chrome driven by Playwright loads both apps.

- Rendering engine observed: WebGPU by default (WordCraft logs `wgpu backend BrowserWebGpu`); `?webgl` →
  WebGL; with `--disable-gpu` (the case of a CI without a GPU) both still start with software rendering
  ("Software rasterizer detected... ANGLE"). `?cpu` works for PdfCraft, WordCraft ignores it.
- Test written: `e2e/apps.e2e.mjs` (`npm run test:e2e`), passed headless and headed (`HEADED=1`):
  the server's strict CSP; `ready` (`version:"1"`, `appVersion` = version in `apps.json`); `open`; edit
  through `execute`; **Ctrl+S on the keyboard**; `save` stored (201); `dirty:false`; host page reload;
  reopening from `GET /api/echo/:id`; the edit is there; same SHA-256; no CSP violation.
  The test also checks that there is no `id`: it will break if a future version sends one.
- One run of the PdfCraft test failed once (101 s, cause not established: machine load or double compression
  of the wasm, fixed since); four subsequent runs succeeded.
- The test skips an app if `vendor/` or the browser is missing (`PW_CHROMIUM` to choose the binary).

## Other findings

- **Releases**: each release publishes `SHA256SUMS.txt`, its signature `SHA256SUMS.txt.asc`, a key
  `release-signing-key.asc`, and GitHub gives the digest of each file. `fetch-app.mjs` checks
  `SHA256SUMS.txt` **and** the GitHub digest; the GPG signature is **not** verified.
- The zip contains a root folder `<slug>-web-<version>/`, removed when unpacking (`stripPrefix` in `apps.json`).
- The zip contains `_headers`, `.htaccess`, `README.md`, `HOSTING.md`, licences: served or not according to the
  "no hidden files" rule (`.htaccess` → 404). `HOSTING.md` is the up-to-date doc, more precise than the repository's README.
- PdfCraft accepts `?file=<URL>` to open a document at startup, and both accept `?author=` (name
  on comments and tracked changes): useful for passing the account name.
- `integrity` on the `<link rel=preload>` tags: Chrome warning with no consequence.
- `vendor/` is **intact** after all the trials: `scripts/verify-vendor.mjs` recomputes the SHA-256 of each
  file and compares it with the manifest written when unpacking (45 files, 0 differences).

## App theme (finding of 2026-11-14)

- **Verified** (Chrome, system in dark mode, page in light mode): the app in the iframe follows the `prefers-color-scheme` of the
  **system**; the CSS property `color-scheme` set on the iframe by the host page has no effect.
- Both apps have a theme command: PdfCraft `view.theme.light` / `.dark` / `.system`, WordCraft
  `view.interfaceTheme {value: "light"|"dark"|"system"}`. **Verified**: WordCraft applies the account's theme through
  `window.wordcraft` (always present), but refuses the command as long as no document is open ("No document
  is open"); the host page retries. PdfCraft applies it too, but only with `?control` (not enabled by default).
- **Decision of 2026-11-14**: the host page always loads the apps with `?control`. **Verified**: account theme
  applied to PdfCraft and WordCraft; autosave through `execute("file.save")` in both (Chrome).
- **Verified**: a second `open` sent to PdfCraft opens the document in a background tab; the active tab
  stays the first one, and `file.save` saves the active tab.

## "Open" dialog, formats and GPU (findings of 2026-11-14)

- **Verified** (Chrome, `?control`): `file.open` (both), `page.insert` (PdfCraft), `insert.picture` (WordCraft)
  call `click()` on an `<input type="file">` inserted by `rfd` (`#rfd-overlay`). `accept` recorded:
  PdfCraft `.pdf .png .jpg .jpeg .tif .tiff .gif .bmp .jp2 .j2k .jpx .pcx .txt .text` (multiple for insertion);
  WordCraft `.docx .docm .dotx .dotm .doc .dot .odt .ott .fodt .rtf .txt .md .html .htm .mht .mhtml .tex .json .xml`.
- **Verified**: handing files to this element (`DataTransfer` + `change`) makes the app open them;
  after `cancel`, the dialog opens again normally.
- **Verified**: `rfd` inserts a constant `<style>` (`sha256-9tSqG2Th9gNn6sbn1ZYMSqakJLznxnsamRDeigez2Mo=`), blocked by the
  strict CSP until it was added.
- GPU spike reported in Opera after opening a PDF in WordCraft: **not reproduced** in Chrome (0.1% GPU on
  the same path, 2000×1040 at 150%). **Measured** on the machine: Opera's GPU process stayed at 59–66% on the
  "video codec" engine (video decoding), with no tab connected to Crafty; Crafty and the apps do not decode any
  video. Cause on Opera's side not identified. Fixed as a precaution: no more 10 min loop to apply the theme when
  WordCraft has no document, and a format the app does not read is never sent any more.

## New apps (2026-11-14)

**Verified** in Chrome with the real host page (zips checked against `SHA256SUMS.txt` and the GitHub API, `vendor/` intact):

| | GridCraft 0.19.1 | DeckCraft 0.18.1 | CadCraft 0.20.1 | FigCraft 0.18.1 |
|---|---|---|---|---|
| raw wasm / Brotli 9 / gzip 9 | 26.3 / 7.3 / 9.7 MB | 33.2 / 8.7 / 11.9 MB | 30.9 / 8.7 / 11.4 MB | 25.5 / 8.4 / 10.5 MB |
| `ready` (first load, on-the-fly compression) | 3.6 s | 8.1 s | 4.8 s | 5.7 s |
| `ready` | `version:"1"`, `file:false` | same | same | same |
| At startup in host mode | empty workbook | empty presentation | Start tab (no drawing) | home screen (no document) |
| "Open" dialog (`accept`) | xlsx xlsm xls xlsb ods csv tsv txt slk json | deckcraft pptx potx ppsx txt md | dxf dwg shx (multiple) | figcraft fig jam penpot sketch json svg png jpg jpeg webp gif tif tiff |
| New document, Ctrl+S | `Book1.xlsx`, `saveAs:false` | `Presentation1.deckcraft`, `saveAs:true` | `Drawing1.dxf`, `saveAs:false` | `<name>.figcraft`, `saveAs:true` |
| Ctrl+S on a document opened by the page | same name, `saveAs:false` | same | same | same |
| `id` in `save` | never | never | never | never |
| Driven save (autosave) | `file.save` | `file.save` | `qsave {path: name}` (without path: "drawing has no file name yet") | `ui.key {key:"S", ctrl:true}` (`file.save`: "no path yet", and "no file system" with a path) |
| Theme | `view.theme {mode}` | `view.dark {on}` (no "system") | `ui.theme.<light/dark/system>` | `view.theme<Light/Dark/System>` |
| Settings keys (`localStorage`) | `gridcraft.prefs`, `gridcraft.ui` | none (docs: nothing is kept) | `cadcraft.profile`, `cadcraft.prefs`, `cadcraft.panel-layout` | none recorded |
| Dialog opened by | `file.open` | `app.openDialog` (driven `file.open`: "use file.openBytes") | `ui.open` | "Open file" button |
| Strict CSP | no violation | none | none | none |

- The `e2e` test of each one passes: new document, Save as, new version, reopening (content verified through
  `docInspect`), autosave (a single "auto" version), light theme on a dark system.
- Licences: repositories under Apache-2.0 (GitHub API); zips shipped with LICENSE-MIT and LICENSE-APACHE; FigCraft bundles OFL fonts.
- **Not verified**: handing over files through the Crafty picker for these four (the interception of the dialog itself is verified);
  syncing of GridCraft's and CadCraft's settings (same mechanism as PdfCraft, tested on PdfCraft); memory; opening
  real DWG, ODS, XLS, PPTX files; the `imports` formats (saved afterwards under which name?).

## Remaining apps in the catalogue (2026-11-14)

Zips of PhotoCraft, VectorCraft, LightCraft, EffectCraft, DesignCraft, TextureCraft, MaterialCraft, SoundCraft, Craft Anything and
FilmCraft fetched and verified (SHA-256); AniCraft has no web zip. **None is enabled** (`enabled: false` in
`apps.json`). Test in the real host page (Chrome): does the bridge send `ready` within 40 s?

| App | Bridge `?host=parent` | Finding (verified) |
|---|---|---|
| FilmCraft 0.20.1 | **yes** (`version:"1"`) | New project → `Untitled.fcproj`, `saveAs:true`. Open dialog through `showOpenFilePicker` (no file input: not intercepted today). Different API (`inspect`, `files`, `importFiles`, no `docInspect`), no theme command. Saved project: 1,500 bytes, without the imported media; reopening the project from the page did not complete within 2 min. |
| LightCraft 0.21.1 | **yes**, old form (`version:"0.21.1"`) | Photo library kept in the browser's storage, `dirty:true` right from startup, no API to drive it. One origin for all accounts = library shared between accounts in the same browser. Ships already compressed files (`.br`, `.gz`). |
| VectorCraft 0.24.1 | no | Starts; `window.vectorcraft` present; Ctrl+O / Ctrl+S with no observed effect. |
| EffectCraft 0.24.1 | no | API present; Open = file input (`.ecproj`); `effectcraft-config.json` missing (404); IndexedDB database `effectcraft-handles`. |
| DesignCraft 0.20.1 | no | Open = file input (`.designcraft .idml .indd .indt`); Save = download `<a download>` (`Untitled-1.designcraft`). |
| TextureCraft 0.6.1 | no | Open = file input (`.tcraft .glb .gltf .fbx…`); Save = download (`Material_Ball.tcraft`). |
| MaterialCraft 0.4.1 | no | Open = file input (`.sbs .mcraft .zip`); Ctrl+S with no observed effect. |
| SoundCraft 0.20.1 | no | Open = file input (`.scraftz .scraft`); Ctrl+S with no observed effect. |
| Craft Anything 0.6.1 | no | Starts; Ctrl+O / Ctrl+S with no observed effect. |
| PhotoCraft 0.23.1 | — | Does not start as served: requests `app/snippets/…/inline0.js` (404). Different packaging (wasm in chunks, its own nginx.conf). |

- **Settings collision**: TextureCraft, MaterialCraft and SoundCraft (at least) write the generic keys `ui`, `ui.json`,
  `export_presets` in the `localStorage` of the common origin: they overwrite each other's settings.
- The apps without a bridge could be hosted by interception (Open dialog → Crafty picker, download →
  save), with no "modified" state, no autosave and no theme: architecture decision to be made (CLAUDE.md).

## Intercept mode (2026-11-14)

**Verified** (Chrome, real host page):

| | Startup (`wasmBindings` signal) | Open (intercepted input) | Save | Reopening from Crafty |
|---|---|---|---|---|
| DesignCraft 0.20.1 | 12–14 s | `.designcraft .idml .indd .indt` | `<a download>` `Untitled-1.designcraft` | file drop: **yes** (name kept) |
| SoundCraft 0.20.1 | 4–5 s | `.scraftz .scraft` | its "Save Session As" dialog then `<a download>` (66 MB session, audio included) | file drop: **yes** |
| VectorCraft 0.24.1 | 13 s | `.vectorcraft` + ~90 formats | **Ctrl+S held by Crafty**: `document.serialize` through the API (its "Save As" dialog no longer appears) | API `document.open {name, dataBase64}`: **yes** |
| TextureCraft 0.6.1 | 5–25 s | `.tcraft` + 3D models | `<a download>` under the project's name (`Material_Ball.tcraft`) | simulated Ctrl+O → rfd's fallback window filled in: **yes** (hidden layer found again); its home dialog stays open |
| MaterialCraft 0.4.1 | 4 s | `.sbs .mcraft .zip` | 1st: its "Save package" dialog (`.mcraft` format, Download); then direct download under the file's name | simulated Ctrl+O: **yes** ("Opened Mat.mcraft") |
| EffectCraft 0.24.1 | API before the interface (~15 s) | `.ecproj` | **Ctrl+S held by Crafty**: `file.saveAs {path}` in its in-memory file system then `readFile` (its own download is ignored) | `addFile(url, name)` + `file.open {path}`: **yes** |
| Craft Anything 0.6.1 | 3 s | any file (empty `accept`) | nothing (read-only) | file drop: **yes** (type, size, SHA-256 displayed) |
| SolidCraft 0.41.0 (tangency-labs; 0.44.1 since 2026-11-17, e2e test passed again: save, reopen, the app's own Open) | 25 s, 2–3 s afterwards (service worker) | `.sc` + STEP, 3MF, STL, OBJ, glTF, DXF, SVG... | `showSaveFilePicker` captured | simulated Ctrl+O → `showOpenFilePicker`: **yes** (cube found again, 2nd version on Ctrl+S) |

**Fixed on 2026-11-14 (verified)**:

- `showSaveFilePicker` / `showOpenFilePicker` intercepted: wasm-bindgen checks `instanceof` in the iframe's context. An ordinary
  handle, or a `Promise` created by the host page (another context), was refused and the app waited for an answer that
  never came (SolidCraft: "no answer from the file dialog"). The objects returned now inherit from the iframe's prototypes
  (`FileSystemFileHandle`, `FileSystemWritableFileStream`) and the functions return `Promise` objects of the iframe.
- Without a user gesture, rfd does not call `click()`: it shows its fallback HTML window (`#rfd-overlay`). The host page puts
  the file there and clicks "Ok". A busy app (TextureCraft computing its textures) queues the keys then processes them
  all at once (six stacked windows): each attempt waits until the app's frames keep coming (≥ 7 frames/s).
- File handed to an input: 300 ms delay (SolidCraft attaches its listener just after `click()`).

**MailCraft** (`UCS-Care-Group/mailcraft`, enabled; **0.13.0 since 2026-11-17**):

- **0.13.0 starts** (no more panic); same interface, same key `mailcraft.mailbox.v1` (written at the first change, not for
  the untouched sample mailbox); import of an `.eml` from the Crafty picker and contacts export captured: **verified** (e2e test,
  which does fail on 0.12.0). New: import of a `.pst` (declared in `imports`, **not tried** for lack of a file) and of a
  folder of mbox mailboxes (folder selection: the Crafty picker does not replace it, browser dialog). "Save Mailbox
  As" still downloads nothing. JMAP: `window.mailcraftJmap` would let the host provide the accounts.

- **0.12.0 panics at startup** ("time not implemented on this platform", `std::time` in WebAssembly), with or without CSP,
  2 s after launch: a defect of the app. **0.11.1 pinned**, starts (sample mailbox).
- Import of `.eml .mbox .mbx .ics .ical .vcf .vcard` and opening of `.mailcraft .json`: Crafty picker, **verified**.
  Exports `.vcf`, `.ics`, `.mbox`: captured and stored, **verified**. "Save Mailbox As" (`.mailcraft`): **no download**, even
  when loaded directly outside Crafty (verified): the mailbox therefore cannot be stored in Crafty.
- The mailbox lives in the browser's storage (text displayed by the app): **common to all accounts** in the same browser.
  JMAP (the only server possible in the browser) requires `connect-src` to the mail server and CORS on its side.

**SolidCraft** (`tangency-labs/solidcraft`, 167 MB wasm, 37 MB compressed on the fly): a **service worker** (`sw.js`, scope
`/apps/solidcraft/`) keeps the version and starts it again offline; it checks `build.json` and follows a 404 (access removed). Its
"Recent" list (`/disk/…`, `/upload/…`) and its database `solidcraft-disk-handles` are **common to the accounts** in a browser
(the intercepted handles are not saved there: "could not be cloned"). API `window.solidcraft` (642 commands, `document.inspect`
gives a real `dirty`, `file.save`): autosave possible, not wired up yet.

**Browser storage per app (recorded on 2026-11-15, fresh profile, typical action then 40 s)**:

| App | Data (follows the account: `data`) | Settings only |
|---|---|---|
| MailCraft | `localStorage` `mailcraft.mailbox.v1`: **the whole mailbox** (29 KB for the sample; limited by the origin's `localStorage` quota, ~5 MB shared) | `mailcraft.ui.v1` |
| EffectCraft | OPFS `effectcraft/config%2Fsession.ecproj` (~750 KB), `session.json`, `shortcuts.json`, written ~10 s after an edit; `session.lock` erased, not copied; IndexedDB `effectcraft-handles` (handles, cannot be copied) | — (image cache `effectcraft-cache/` and 76 MB service worker: not copied) |
| SolidCraft | OPFS `recovery.sc`, `recovery.json` (crash recovery); IndexedDB `solidcraft-disk-handles` (handles) | `solidcraft.prefs` (49 KB, recent files included) |
| WordCraft | IndexedDB `wordcraft` (table `fonts`, empty when recorded) | `wordcraft.ui` |
| PdfCraft, GridCraft, CadCraft, TextureCraft, MaterialCraft | — | keys already recorded; TextureCraft and MaterialCraft: generic `ui`, `ui.json`, `export_presets` |
| VectorCraft, DesignCraft, SoundCraft, DeckCraft, FigCraft, Craft Anything | nothing written | — |

`egui_memory_ron` (window layouts) is common to all the egui apps.

**Verified** (Chrome, temporary database): A's EffectCraft session erased from the browser on sign-out (lock included), B does not
see it in this browser, A finds it again in another one (e2e test); MailCraft mailbox: an e-mail imported by A from Crafty is not
in B's and comes back in A's in another browser (scripted trial). **Not verified**: WordCraft fonts, SolidCraft recovery.
Limits: up to 30 s of changes lost if the tab is killed; two devices on the same account at the same time: the last upload wins.

- Downloads often revoke the `blob:` URL right after the click: `URL.createObjectURL` is tracked in order to keep the Blob.
- Bytes coming from the iframe belong to another JavaScript realm: `instanceof ArrayBuffer` fails, a copy is needed.
- A simulated Ctrl+O is only taken if the canvas has the focus (`tabindex` attribute set at run time).
- **Verified**: in bridge mode, PdfCraft's Word export is captured and stored next to the document (no more download).
- **e2e suite on the evening of 2026-11-14** (26 tests, 6 new apps included): one fully green run, then one run at
  25/26 (DesignCraft not started, see below). The intercept tests can also be run on their own (`--test-name-pattern`).
  On 2026-11-15 (27 tests, multiple selection included): 26/27, DesignCraft again not started: it now fails in 3 suite runs
  out of 4 (never on its own). To be investigated: it runs after SoundCraft and before VectorCraft, all CPU-heavy.
- **Unstable, cause not established**: DesignCraft did not start (no signal within 60 then 150 s) in 2 full suite runs
  out of 6 (the last two, after the timeouts were raised, are fully green); it starts on every isolated trial.
  Automatic diagnostics added to the test (screenshot + state).

## PhotoCraft, FilmCraft, LightCraft enabled (2026-11-17)

All verified in Chrome (real host page, strict CSP, dedicated e2e tests that pass).

**PhotoCraft 0.23.1** (interception, no bridge and no API; `window.wasmBindings` from the startup module):
- **Why it did not start**: a defect in its zip. `app/photocraft-web.js` imports `./snippets/eframe-…/inline0.js`, hence
  `app/snippets/…`, whereas the zip only ships `snippets/` at the root (404). Fixed without touching `vendor/`: `alias`
  `{"app/snippets/": "snippets/"}` in `apps.json`. Only other 404: `fonts/manifest.txt`, optional according to its docs.
- Starts in 2 to 3 s. Ctrl+S saves as **PSD** (`Untitled-1.psd`, 209 KB for an empty 1920 × 1080): `extensions: ["psd", "pcraft"]`.
  Its Open dialog (`multiple`) accepts 69 formats (recorded in `imports`). Reopening by file drop, Open → Crafty picker,
  "possibly modified" state: **verified** (common intercept test). Settings: `photocraft.preferences`.

**FilmCraft 0.20.1** (bridge `?host=parent`, API `window.filmcraft`: `execute`, `files`, `inspect`, `importFiles`...):
- Ready in 14 s. Its Import goes through `showOpenFilePicker` **with no format filter** → Crafty picker (all files).
- A `.fcproj` project does **not** contain its media: it references them by `"path": "/files/<name>"` (name of the file received).
  Reopened on its own: "Link Media" dialog, media "Missing". **Media sent through the bridge before the project** (like a file drop):
  FilmCraft puts them at `/files/<name>` and finds them on opening (`media.findMissing` empty, the project's sequence active):
  **verified**, including a media file moved out of the project's folder. `control.projectMedia` + `GET /api/files?name=`.
- Autosave through `file.save`: **verified**. Theme: no command (`view.theme` absent) → not followed.
- Commands: `project.select {items}` then `file.newSequenceFromClip`; `request()` does not know the command names.
- **H.264 (MP4) export impossible in the web version 0.20.1** (verified on 2026-11-21, also in its own page, without Crafty
  or CSP): `export failed: encode: invalid configuration: cannot build the 1-thread pool: operation not supported on this
  platform`, whatever the setting (profile, bitrate, intra, audio, MXF H.264). It is the default preset ("Match Source").
  Known defect: storytold/filmcraft#4635 (open, "in progress"; 0.20.1 is the latest version). HEVC and AV1: unavailable
  on the web. **Working** in its own page: ProRes and Motion JPEG (`.mov`), GIF, PNG sequences (one file per image), WAV
  (DNxHR and APV announced as available, not tried). In Crafty: Motion JPEG tried, arrived through `filmcraft:save`
  (`saveAs:false`) and stored next to the document. To be checked again with the next version.

**LightCraft 0.21.1** (interception; its bridge makes no sense without a document: permanent `dirty:true`):
- API `window.lightcraft.command(name, json)` set after the wasm init: the host page recognises it (ready in 7 to 10 s instead
  of the 90 s fallback on the canvas). No `engine.commands` in the web version.
- Import (Ctrl+Shift+I, file input, 36 formats including RAW) → Crafty picker: **verified**.
- **Export**: the web version requires a "folder" (a plain name: "Choose an export folder first." otherwise), then downloads →
  captured and stored in Crafty: **verified** (`app.export {dir}`; the button in its dialog works once "Folder" is filled in).
- Library in the origin's OPFS: `library/` (catalogue), `originals/` (imported photos), `thumbs/` (previews).
  `data`: the first two follow the account, `thumbs/` is erased. **Verified**: sent to the server, erased on sign-out,
  invisible to B, found again by A in another browser. Limit: whole snapshot (512 MiB at most), sent again at each
  change; the originals imported from Crafty are counted in it a second time in the quota.
- `<link rel="icon" href="data:,">` in its `index.html`: refused by the CSP (`img-src 'self'`), no effect.

## Updates of 2026-12-21

Each new stable version was downloaded by `update-app.mjs <slug> <tag>`, with the SHA-256 verified twice
(digest from the GitHub API and `SHA256SUMS.txt`), then put through its app's e2e tests. The tag is passed explicitly:
otherwise `fetch-app.mjs` takes the first release that has a web zip, nightly included.

**Pinned (e2e tests passed)**: GridCraft 0.20.0, DeckCraft 0.20.0, CadCraft 0.22.1, FigCraft 0.21.0, PhotoCraft 0.24.6,
LightCraft 0.23.0, DesignCraft 0.23.0, SoundCraft 0.21.0, Craft Anything 0.7.0, SolidCraft 0.68.0, VectorCraft 0.26.0
(still in interception), EffectCraft 0.27.0 (on the second attempt: the first failed on the same test, with no difference observed
afterwards from 0.24.1), and three versions that required adapting the test or the registry:
- **FilmCraft 0.21.1**: the API now validates parameters, so `file.import` without `paths` is refused instead of opening the
  import dialog. The test goes through Ctrl+I, which is what the user does.
- **MaterialCraft 0.5.0**: its "Home" dialog opens at every load, even after a dropped file, and **simulated**
  keys (Ctrl+O, Esc) no longer have any effect. Real keys work (Ctrl+S opens "Save package", now centred).
  Reopening therefore goes through the dropped file (`control.open: "drop"`, verified: "Opened ... .mcraft") instead of `"keys"`.
  The test closes "Home" at every load (`onReady`).
- **MailCraft 0.17.1**: the "Open & Export" pane has new entries, and "Export Contacts" has moved to y = 817.
  0.18.0 publishes its web version as a `.tar.gz` (`mailcraft-web-0.18.0.tar.gz`), which `fetch-app.mjs` does not read: kept at 0.17.1.

**Not pinned (kept at the old version)**:
- **PdfCraft 0.23.2**: `window.pdfcraft` only answers at the app's next refresh. Without a user gesture,
  `commands()`, `docInspect()` and `execute()` exceed 30 s ("did not answer ... within 30 s"), headed or headless, tab
  visible. With the mouse moving, the answer arrives in less than 250 ms. A simulated `pointermove`, `mousemove`,
  `wheel`, `resize`, `focus` or `visibilitychange` wakes nothing up; only a real resize of the iframe does. Autosave
  and the account theme, which go through this API, would therefore wait for a mouse movement. WordCraft 0.21.0 answers normally:
  this defect is specific to PdfCraft.
- **WordCraft 0.21.0 and 0.22.0** (checked again on 2027-01-01; the finding of 2026-12-21, "the editor no longer takes the keyboard in
  the iframe", was **wrong**): a "Get the Missing Fonts" dialog opens over any document that uses a font the web build lacks (Aptos
  in our sample) and holds the keyboard. Once it is closed, typing and Ctrl+S work in Crafty. "Don't show
  this again" is kept when the document is reopened in the same browser. With the dialog closed in the tests, the three e2e tests that
  use WordCraft pass with 0.22.0. Why it is still not pinned:
  - the font box stays on "Loading fonts…" and cannot be used (storytold/wordcraft#10441, open); it is enabled in 0.18.1;
  - the dialog comes back for each such document until the box is ticked (storytold/wordcraft#8348, open);
  - the wasm grows from 61.0 to 133.3 MB (15.9 to 32.3 MB in Brotli 7);
  - a `wordcraft:open` received while a dialog is open is dropped, with no `failed` (reported: storytold/wordcraft#12910): the host shows the new document, the app keeps the
    old one. Reproduced without Crafty. Cause read in the source, same on their `main` on 2027-01-01: the host's file is queued as a
    dropped file (`deliver_open`, `apps/wordcraft-web/src/host.rs`) and `open_dropped` (`crates/ui-egui/src/app/files.rs`) returns
    at once when `modal_open()`. No data lost in Crafty: the `save` carries the old document's name and goes to that file.
- **TextureCraft 0.7.4**: no more home dialog and no sample project loaded. "Open Sample Project" opens a
  file selection dialog, and "New Project" requires a 3D mesh. The test no longer has a starting document without a test mesh.

## Not verified

- Firefox and Safari.
- 512 MiB limit and truncation of the name at 255 characters.
- Actual OCR result (processing starts, the output was not read).
- Behaviour in a real HTTPS deployment behind Traefik and Cloudflare (everything was done on `http://localhost`).
- GPG signature of the releases.
- WordCraft's source code (only PdfCraft's was read, for the bridge).
