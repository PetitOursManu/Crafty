# Crafty (craft-host)

Hosts the Craft web apps (PdfCraft, WordCraft and the rest of the [Craft catalogue](https://getartcraft.com/apps)) behind a
login, with a file space for each account (folders, versions, quotas) and, if you want, external storage (Nextcloud, WebDAV,
Google Drive). The apps run in the browser; the server signs people in, stores the files and serves the official zips without
modifying them. Decisions and rules: `CLAUDE.md`.

> **Unofficial project.** Crafty is a personal project. It is not made, endorsed or supported by the ArtCraft team. The apps are
> not in this repository: they are downloaded from their official GitHub releases, under their own licenses.

![Home: sidebar (My files, favorites, trash, external storage, space used), apps and recent files](docs/screenshots/home.png)

| An app inside Crafty | Crafty's bar, collapsed |
|---|---|
| ![WordCraft open in Crafty, with the top bar: document, save state, tools, assistant](docs/screenshots/app.png) | ![The same app with the bar collapsed: only a small handle with the Crafty logo stays at the top](docs/screenshots/collapsed-bar.png) |

| My files | Settings and administration |
|---|---|
| ![My files: folders and documents, sorting, grid or list, upload](docs/screenshots/files.png) | ![Administration, Files and sharing section: quota, versions, trash, share links](docs/screenshots/administration.png) |

| Dark theme | External storage |
|---|---|
| ![Home in the dark theme](docs/screenshots/home-dark.png) | ![Adding a storage: Nextcloud, Google Drive, WebDAV, server folder](docs/screenshots/storage.png) |

## What Crafty does

- **Apps**: the 18 web apps of the Craft catalogue, each in a host page that opens and saves the account's files (autosave,
  versions, account theme). The top bar collapses to a handle to give the app the full height.
- **Files**: folders, drag and drop, versions, trash, favorites and recent files, thumbnails, share links, quotas; the search on
  the home page covers the apps and every folder.
- **External storage**: each account connects its own Nextcloud (sign-in through the browser), a WebDAV server or its Google
  Drive; the administrator can also connect a folder of the server and share their storages with the other accounts. They open
  like "My files", on the home page and in the apps (see `docs/DEPLOYMENT.md` § 11).
- **Accounts**: the first account is the administrator, who creates the others; two-factor authentication, sign-in with Dashy or
  Kosmy Board, guest mode.
- **Settings grouped by subject**: the account's (appearance, security, storage) in *Settings*, the server's (people, content,
  server) in *Administration*, with the same menu on the left.
- **AI assistant** (optional): drives the file explorer and the apps that have a command interface.
- Interface in English or French depending on the browser, light or dark theme.

## Running it locally

Node 22 or later. No Docker needed.

```bash
npm install
npm run fetch pdfcraft
npm run fetch wordcraft
npm start
```

The other apps: `npm run fetch <slug>` (`storytold/<slug>` repositories) or `npm run fetch <owner>/<slug>`
(`tangency-labs/solidcraft`, `UCS-Care-Group/mailcraft`), then `enabled: true` in `apps.json` once checked.

Open http://localhost:8787/: the first account created becomes the administrator. The server only listens on
`127.0.0.1` and `[::1]`.

## Environment variables

| Variable | Default | Role |
|---|---|---|
| `PORT` | `8787` | Listening port |
| `HOST` | `127.0.0.1` | Listening address (`0.0.0.0` in a container) |
| `DATA_DIR` | `./data` | SQLite database, files (`blobs/`), logs (`logs/auth.log`) |
| `TRUST_PROXY` | off | Number of trusted proxies (Cloudflare + Traefik: to be set and verified) |
| `COOKIE_SECURE` | `0` | `1` behind HTTPS terminated by the proxy |
| `SCRYPT_N` | `32768` | Cost of password hashing (aim for about 100 ms on the VPS) |
| `CRAFTY_SECRET` | none | Encrypts the AI providers' keys, the two-factor authentication secrets and the external storage credentials (AES-256-GCM). Without it, they are kept in clear text in the database. |
| `APPS_FILE` | `./apps.json` | App registry (for tests: a registry that enables others) |
| `CSP` | `auto` | `auto` (strict, computed hashes), `off`, or a fixed policy |
| `PRECOMPRESSED_DIR` | `./precompressed` | Output of `scripts/precompress.mjs` (Brotli 7 + gzip), served from disk |
| `STATIC_CACHE_MB` | `256` | Memory for the on-the-fly compression cache |
| `BACKUP_EVERY_HOURS` | `0` | Snapshot of the database in `DATA_DIR/backups` (24 in the Docker image); `BACKUP_KEEP`: 14 |
| `PUBLIC_ORIGIN`, `SSO_SHARED_SECRET`, `SSO_DASHY_URL` | none | Single sign-on with Dashy (all three are needed); `PUBLIC_ORIGIN` also sets the addresses given to Kosmy Board and the Google Drive return address |
| `EXTERNAL_DIRS` | none | Folders of the server that the administrator can connect as external storage (separator `:`; `;` on Windows) |

## Signing in with Kosmy Board

Crafty accepts sign-in through [Kosmy Board](https://github.com/PetitOursManu/Kosmy-Board) (OpenID Connect), following the
convention of the Kosmy apps:

| Role | Address |
|---|---|
| Launch | `{Crafty address}/auth/kosmy-board/login` |
| Return | `{Crafty address}/auth/kosmy-board/callback` |

1. In the Board, add the Crafty instance, then **Edit → Single sign-on** and turn it on (`client_secret_basic`).
2. In Crafty, **Administration → Single sign-on → Kosmy Board**: paste the issuer, the client ID and the secret (write-only,
   encrypted with `CRAFTY_SECRET`). The page also shows the two addresses to give to the Board; behind a proxy, set
   `PUBLIC_ORIGIN` so that they are exact.
3. Each person links their account once: signed in with their password, **Settings → Sign-in and security → Link to Kosmy
   Board**. After that, "Sign in with Kosmy Board" on the sign-in page, or "Open" in the Board, opens this account.

Accounts are linked by the Board's identifier (`sub`), never by email, which the Board does not verify. Removing the link requires
the Crafty password (the admin can also do it from the account list). Automatic creation of an account on first sign-in is off by
default; an account created this way is always a regular user, without a password. Signing out of Crafty does not close the Board
session.

## Administration inside Kosmy Board

The Board's "Admin" button shows Crafty's administration in the Board itself, without opening Crafty
([`kosmy.board-admin.v1` protocol](https://github.com/PetitOursManu/Kosmy-Board/blob/main/docs/admin-api.md)). The Board's server
calls `/api/kosmy-board/admin` (summary) and `/api/kosmy-board/admin/{section}` (GET: content, POST: action) with a single-request
token signed with its OpenID Connect key.

- **Requirements**: sign-in with Kosmy Board set up (previous section), and the person's Board account **linked** to a Crafty
  account that is an **administrator**, active and with no temporary password pending. The Board grants no rights: otherwise the
  request is refused (`not_linked` or `forbidden`, with a message). The Board's server must be able to reach Crafty at the address
  entered in the Board.
- **What it contains**: overview (accounts, sessions, files, space, share links, version, apps); accounts (creation with a
  temporary password shown once, role, apps, quota, new temporary password, unlocking, removal of two-factor authentication,
  unlinking Dashy / Kosmy Board, disabling, deletion); settings (access, guests' apps, files); AI assistant (access, limits,
  providers, write-only keys, test, usage); system (sign-in with Kosmy Board, automatic account creation, Dashy, encryption of
  secrets, backups); log.
- **Same rules as Crafty's own administration**: every action goes through the same functions (checks, effects, audit log, marked
  `via: kosmy-board`). No existing secret is sent back. From the Board you cannot change the role, state, password or Kosmy Board
  link of your own account, nor the issuer, the client ID or the client secret (that would cut off the Board's access).
- **Stays in Crafty**: checking the real IP address (`TRUST_PROXY`, to be done from a browser) and setting up sign-in with Kosmy
  Board itself (issuer, client ID, secret, turning it off).
- Texts in English or French depending on the person's language in the Board (`Accept-Language`).

## Users managed by Kosmy Board

A Board administrator can give a person access to Crafty (or take it away), with their role and restrictions: the Board then
creates, updates or disables their Crafty account
([`kosmy.board-users.v1` protocol](https://github.com/PetitOursManu/Kosmy-Board/blob/main/docs/users-api.md)). The Board's server
calls `GET /api/kosmy-board/users`, `PUT` and `DELETE /api/kosmy-board/users/{sub}` with the same token and the same requirements as
the administration inside the Board (the Board account of the person acting is linked to an active Crafty administrator account).

- **Roles**: Administrator (Crafty administration rights) and User.
- **Restrictions**, enforced by Crafty: space quota (in GiB, empty = default quota; all roles), allowed apps (all, or one checkbox
  per app) and access to the AI assistant (no effect if the assistant is off or open to all accounts); the last two for users only
  (an administrator has everything).
- **Creation**: an account without a password (sign-in through the Board only), with a username derived from the name and fixed
  afterwards. An existing account that is not linked is **taken over** if it carries the email address given by the Board: an
  account's address is entered in Administration → Accounts, when editing the account. If the address is already linked to another
  person of the Board, or carried by several accounts: refused (409).
- **Access removed**: the account is **disabled** (its files stay): sign-in by password, through the Board or through Dashy is
  refused, sessions are closed, share links are cut off, administration inside the Board is refused. Granting access again in the
  Board re-enables it.
- **On sign-in through the Board**, the access passed in the ID token (`kosmy_board_access`) is applied in the same way, and the
  account is created if it does not exist yet (even without automatic creation); an account is never taken over by email at that
  point, and a disabled account cannot sign in.
- Safeguards: you can remove neither your own administration rights nor your own access, and there is always at least one active
  administrator.

## Installing on Coolify

The image is ready and was tried locally (health, clean shutdown, restart without loss, backup and restore). The Coolify settings
below come from its documentation. Details of each point, with what was verified and what was not: `docs/DEPLOYMENT.md`.

1. **Create the resource**: *New Resource* → GitHub repository `PetitOursManu/Crafty`, branch `main`, *Build Pack*
   **Dockerfile**.
2. **Network**: exposed port `8787`. Domain, for example `https://crafty.example.com` (Traefik handles TLS).
   Do not publish the port on the host: Traefik is what exposes the service.
3. **Storage**: *Persistent Storage* → a volume mounted on **`/data`**. All the state lives there: database, files, logs and
   snapshots. Without this volume, a redeployment erases everything.
4. **Environment variables** (template: `.env.example`):

   | Variable | Value |
   |---|---|
   | `CRAFTY_SECRET` | `openssl rand -base64 48`, to be generated once and **kept with the backups** |
   | `COOKIE_SECURE` | `1` |
   | `TRUST_PROXY` | `2` behind Cloudflare + Traefik, `1` with Traefik alone (to be verified in step 7) |
   | `PUBLIC_ORIGIN` | `https://crafty.example.com`, needed by Dashy, Kosmy Board and Google Drive |
   | `SCRYPT_N` | `32768` to start with, to be measured in step 8 |

5. **Limits**: CPU 2, memory 1 GiB is enough. The health check (`/api/health`) comes from the `Dockerfile`.
6. **Deploy.** The first build downloads the 18 apps, checks their SHA-256 and precompresses them with Brotli 7
   (25 to 30 s on 12 cores; longer on a small VPS). The next builds reuse the cache: about 30 s when only the code changes. If
   Coolify has emptied that cache in the meantime, everything is redone (see § 1 of `docs/DEPLOYMENT.md`). The image is 2.7 GB.
7. **Create the administrator account right away.** The first account registered becomes the administrator, then public
   registration closes. Next, *Administration → System → Real IP address*, opened from outside through the domain: adjust
   `TRUST_PROXY` until the verdict is "Correct". Behind Cloudflare, Traefik must trust its address ranges
   (`forwardedHeaders.trustedIPs`, see § 3 of `docs/DEPLOYMENT.md`).
8. **Measure password hashing**, then adjust `SCRYPT_N` to aim for about 100 ms:

   ```bash
   docker exec <container> node scripts/scrypt-bench.mjs
   ```

9. **Finish**: two-factor authentication on the administrator account, fail2ban (`deploy/fail2ban/`), a copy of the
   `/data/backups` snapshots outside the VPS with a restore test, then Dashy, Kosmy Board or external storage if wanted
   (Google OAuth client, `EXTERNAL_DIRS`: `docs/DEPLOYMENT.md` § 11).

## Receiving a file from another app

The `/import` page receives a file sent by another web app, for example Tossy ("Crafty" button on a received file). That app
opens `{Crafty address}/import` in a new window; if nobody is signed in, Crafty asks for sign-in and then returns to `/import`.
The page sends `{ type: 'crafty-import:ready', v: 1 }` to `window.opener`, receives
`{ type: 'crafty-import:file', v: 1, name, file }` (`file`: a `Blob`) through `postMessage`, shows the name, the size and the site
that sends it, and does nothing without confirmation: "Open in <app>" (those that open or import this extension) or "Save only".
The file goes into the "Received" folder (created on the first delivery, counted in the account's quota), then opens in the chosen
app; the original window receives `{ type: 'crafty-import:done' }`. The file only goes through the browser: Crafty never contacts
the server of the sending app, and Crafty's CSP stays unchanged.

## Deployment and operation

Coolify, Docker, real IP address, backup and restore, updating an app, fail2ban, emergency accounts, two-factor authentication,
SSO: `docs/DEPLOYMENT.md`. Trying the image locally (bound to 127.0.0.1):

```bash
docker compose up -d --build
```

Scripts: `node scripts/update-app.mjs [slug]`, `node scripts/accounts.mjs list`, `node scripts/backup.mjs [list | restore <name>]`,
`node scripts/scrypt-bench.mjs`, `node scripts/precompress.mjs`. App icons: `python scripts/decouper-icones.py`
(Pillow and numpy) cuts `assets/app-icons-source.webp` into `public/img/apps/<slug>.png`.

## Tests

```bash
npm test
```

```bash
npm run test:e2e
```

`test:e2e` starts Chrome (installed, or `PW_CHROMIUM`) on the real apps; `HEADED=1` to see the window.

## License

Crafty's own code is under the [MIT license](LICENSE). The Craft apps it downloads are not part of this repository and keep their
own licenses. ArtCraft, Google Drive, Nextcloud and the other product names and logos belong to their respective owners; they are
used only to identify those products, and the MIT license grants no rights to them.
