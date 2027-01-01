# Phase 0: throwaway prototype of host mode (PdfCraft, then WordCraft)

Read `CLAUDE.md` first. This phase is there to **verify by experiment** what the documentation
states, before writing the real server. The code can stay simple; the answers, however, must be reliable.

## To build

```
craft-host/
  CLAUDE.md
  package.json              # express as the only dependency
  apps.json                 # slug, pinned version, zip name, sha256 if the release publishes one
  server.js                 # under 150 lines
  scripts/fetch-app.mjs     # downloads and unpacks a release into vendor/<slug>/<version>/
  public/host.html          # host page
  public/host.js
  test/                     # node:test: MIME, 404, cache headers
  vendor/                   # in .gitignore, recreated by fetch-app.mjs
  FINDINGS.md               # the real deliverable (see below)
```

1. **`scripts/fetch-app.mjs <slug>`**: list the releases of `storytold/<slug>` (`gh release list`, or the REST API),
   take the latest one that contains a file `<slug>-web-<version>.zip`, download it, verify its
   SHA-256 hash if the release publishes one, unpack it into `vendor/<slug>/<version>/`, and
   write the version to `apps.json`. Never modify an unpacked file. If no web zip
   exists for an app, say so and stop.
2. **`server.js`**: Express, listens on `127.0.0.1` only. Serves `/apps/<slug>/` from
   `vendor/<slug>/<version>/` with: `.wasm` as `application/wasm`, gzip/Brotli compression, `immutable`
   cache on files with a hashed name, `no-cache` on `index.html`, **404 for any missing file**.
   Serves `public/` at the root. An endpoint `POST /api/echo` that answers 200 and stores the body in
   memory (to simulate storage) and `GET /api/echo/:id` that returns it.
3. **`public/host.html` + `host.js`**: `?app=pdfcraft` (or `wordcraft`) chooses the app.
   - Same-origin iframe: `src="/apps/<slug>/?host=parent"` (+ `&webgl` or `&cpu` if requested in the host page's URL).
   - `message` listener that checks `event.origin === location.origin` and `event.source === iframe.contentWindow`,
     and displays **every message received** in an on-screen log (type, fields, size of the `bytes`).
   - On `<slug>:ready`: send `<slug>:host` with `{ version: "1" }`.
   - "Open a file" button (file input): reads the file, sends `<slug>:open` with `{ name, bytes }`,
     `bytes` transferred (`postMessage(msg, origin, [buffer])`).
   - On `<slug>:save`: display name, size, `saveAs`, `id`; send the bytes to `POST /api/echo`;
     **if the `save` carries an `id` and the response is 2xx**, send `<slug>:saved` with `{ id }`; otherwise send nothing.
   - On `dirty` and `failed`: display the state.
   - A "Download the last save" button that rereads `GET /api/echo/:id`.

## To establish (write the answers in `FINDINGS.md`, with what you saw and not what you assume)

For each question, state: **verified** (how), **not verified** (why), and for each app.

1. The real messages: exact `type` strings, fields present in `ready` (`version`, `appVersion`, `file`).
   Are there any undocumented messages?
2. Opening a document: is the content displayed? What does the app do with an invalid file (`failed` message?).
3. Saving (Ctrl+S, "Save as", export): does the `save` carry an `id`? What is the value of `saveAs` in each case?
   After `saved`, does the "modified" indicator (`dirty:false`) arrive? Without `saved`, does the app stay "modified"?
4. The same file saved twice in a row: same `id` or a new one?
5. **Large files**: if `ready.file` is `true`, open a `Blob` with `{ name, file, size }` and a file of about 100 MB
   (generated PDF, or the largest reasonable file for WordCraft); measure the browser's memory compared with `bytes`.
6. **`?control`**: with `?host=parent&control`, does `iframe.contentWindow.<slug>` expose `commands()` and `execute()`?
   What is the real identifier of the save command (list provided by `commands()`)? Does calling `execute(<id>)` on
   a modified document trigger a `save` without opening a dialog or disturbing the user? This is the basis of
   autosave.
7. **CSP**: the strictest policy that lets both apps work (opening, saving, PdfCraft's text recognition
   if available). Start from `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:;
   img-src 'self' data: blob:; connect-src 'self'` and note what breaks, with the console message.
8. **Routing**: does either app send a `handoff` in a simple scenario (for example inserting or attaching a
   file of another format)? If you cannot find a scenario, write that down.
9. Size and time: bytes transferred (compressed) and time until `ready`, for each app, on your machine.
10. Differences in behavior between PdfCraft and WordCraft on all of the above.
11. Automated tests: can a headless browser (Playwright + Chromium) load the apps? The `?webgl`
    or `?cpu` flags are documented for cases without WebGPU. If so, write a test that opens a file and checks that `ready`
    and a `save` are received; otherwise, describe the checks to do by hand.

## End criteria

- `npm test` passes (wasm MIME, 404 on a missing file, cache headers, compression header).
- In a real browser, for PdfCraft **and** WordCraft: open a file, edit it, save it, receive `saved`,
  reload the host page and find the saved file again through `GET /api/echo/:id`.
- `FINDINGS.md` answers the 11 questions, each with its status (verified / not verified).
- No file in `vendor/` has been modified (check it with a hash before and after).

## What not to do

- Do not write accounts, sessions or a database: that is phase 1.
- Do not modify the apps, and do not work around a rule of the contract because it gets in the way: note it in `FINDINGS.md`.
- Expose nothing outside `localhost`.
- Do not move on to phase 1 without my agreement: at the end, update `PLAN.md` and `CLAUDE.md` with what phase 0 established
  or contradicted, then summarize the surprises and what changes in the plan.
