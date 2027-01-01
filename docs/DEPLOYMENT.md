# Deploying and running Crafty (Coolify)

Written on 2026-11-17, when everything was ready in the repository and nothing was deployed. Each point says what was **verified**
(executed here, Docker Desktop, image `crafty:test`) and what was **read in the docs** (to be confirmed on the VPS).

## 1. The image

`Dockerfile`, three stages:

1. **deps**: `npm ci --omit=dev` (prebuilt better-sqlite3; compilation as a fallback). Verified: the database opens in the image.
2. **vendor**: `scripts/vendor-install.mjs` downloads each **enabled** app of `apps.json` from its GitHub release and refuses any
   zip whose SHA-256 is not the pinned one; `verify-vendor.mjs` checks every file; `precompress.mjs` produces `precompressed/` in
   Brotli 7 and gzip. This stage depends only on `apps.json` and its scripts: changing the code does not redo it. BuildKit caches:
   a modified `apps.json` only downloads and compresses again what has changed.
3. **final**: Node 24, user `node` (not root), `HOST=0.0.0.0`, `DATA_DIR=/data` (volume), health check `/api/health`
   (database readable, `/data` writable, at least one app).

Measurements (verified, 12 cores):

| | |
|---|---|
| Precompressing all the apps, Brotli 7 | 25 to 30 s (294 files, 1241 MB → 347 MB) |
| The same at level 11 (before 2026-12-31) | 11 min for 181 files (747 MB → 164 MB); full build: 13 min |
| Rebuild after a code change, cache present | 37 s |
| Image size | 2.3 GB (apps 735 MB, precompressed 410 MB) |
| PdfCraft wasm as served | 16.4 MB in Brotli 7 (13.6 MB at level 11; 60.6 MB uncompressed), from disk |
| Shutdown (`docker stop`) | 2.2 s, code 0 (SIGTERM: requests finished, database closed) |

The full build at level 7 has not been measured yet; what remains is mostly downloading the apps. The build argument
`PRECOMPRESS_QUALITY=11` makes the files about 17% smaller, at the cost of a much longer build. If it is already among the Coolify
variables, it overrides the value in the `Dockerfile`.

**Unusually long build after a simple code change**: the build cache has probably been emptied. Coolify's Docker cleanup runs
`docker builder prune -af` (read in its code), which also erases the BuildKit caches; observed on the VPS at level 11: 32 s with the
cache, 11 min 18 s when 15 apps out of 18 had to be redone. To keep it longer: *Servers → (server) → Docker Cleanup*, with a less
frequent cleanup or one triggered by a disk usage threshold. The build details appear with *Show Debug Logs*.

Local trial (verified):

```bash
docker compose up -d --build
```

→ http://127.0.0.1:8787 (bound to the loopback interface; `CRAFTY_BIND` to change it).

## 2. Coolify resource

Read in the Coolify docs, to be confirmed at installation:

- **New resource** → GitHub repository `PetitOursManu/Crafty`, branch `main`, *Build Pack* **Dockerfile**.
- **Exposed port**: `8787`. **Domain**: `https://crafty.example.com` (or another), Traefik handles TLS.
- **Persistent Storage**: a volume mounted on `/data`. All the state is there: database, files, logs, snapshots.
- **Environment variables**: see `.env.example`. At least `CRAFTY_SECRET`, `COOKIE_SECURE=1`,
  `TRUST_PROXY` (§ 3), `PUBLIC_ORIGIN` if you use SSO.
- **Limits**: CPU 2, memory 1 GiB. The on-the-fly compression cache is bounded (`STATIC_CACHE_MB=64`).
  Each sign-in in progress takes 32 MiB while hashing (`SCRYPT_N=32768`).
- **Healthcheck**: the one in the Dockerfile (`/api/health`).

## 3. Real IP address (`TRUST_PROXY`)

Per-IP limits, lockout, the audit log and fail2ban all rely on the visitor's address. If it is wrong, everyone shares the same
limit, and fail2ban would ban the proxy.

Intended chain: visitor → Cloudflare → Traefik → Crafty. Read in the docs, not verified:

- By default, Traefik **replaces** `X-Forwarded-For` with Cloudflare's address: the visitor's address is lost. Traefik has to
  trust Cloudflare: in Coolify (*Servers → Proxy*), on the `web` and `websecure` entry points,
  `forwardedHeaders.trustedIPs` = the ranges published by Cloudflare (https://www.cloudflare.com/ips/).
- Then `X-Forwarded-For` = `visitor, Cloudflare`, and the connection comes from Traefik: **`TRUST_PROXY=2`**.
- Without Cloudflare (DNS only): `TRUST_PROXY=1`.

**Check** (the tool is ready, verified locally): *Administration → System → Real IP address*, from outside through the public
domain. The verdict is "Correct" when the address retained is the one in `CF-Connecting-IP` (the address Cloudflare received).
Compare it with your public address too.

## 4. Secrets

- `CRAFTY_SECRET` (`openssl rand -base64 48`) encrypts the AI keys, the two-factor authentication secrets and the external storage
  credentials. Keep it with the backups: without it, every account has to set up two-factor authentication again (§ 9).
- `SCRYPT_N`: measure on the VPS with the command below and aim for about 100 ms. Measured here: 32768 → 130 ms.

```bash
docker exec crafty node scripts/scrypt-bench.mjs
```

## 5. Backup and restore

Verified in the container:

- A consistent snapshot of the database every `BACKUP_EVERY_HOURS` hours (24 in the image) in `/data/backups/`, 14 kept. It is
  taken live through SQLite's backup API.
- The contents (`blobs/`, `appdata/`, `thumbs/`) are never rewritten once created (UUID name, atomic write). A copy of the volume
  by the host is enough for them, together with `backups/`.
- A copy outside the VPS still has to be set up on the host side (restic, rsync, the provider's backups), on the volume's folder:

```bash
docker volume inspect <volume> --format '{{ .Mountpoint }}'
```

Commands:

```bash
docker exec crafty node scripts/backup.mjs
```

```bash
docker exec crafty node scripts/backup.mjs list
```

Restore (verified: refused while the server responds; then database put back, the old one kept next to it, healthy restart,
snapshot data found again):

1. Stop the resource in Coolify.
2. Run the restore in a throwaway container attached to the same volume:

   ```bash
   docker run --rm -v <volume>:/data <image> node scripts/backup.mjs restore craft-YYYYMMDD-HHMMSS.db
   ```

3. Start the resource again.

Files uploaded after the snapshot stay on disk but no longer appear (the database predates them).

## 6. Updating an app (phase 5)

Compare the pinned versions with the latest releases (verified: reported MailCraft 0.13.0 and SolidCraft 0.44.0 on 2026-11-17):

```bash
node scripts/update-app.mjs
```

Update an app, on the development machine (Chrome is needed for the tests):

```bash
node scripts/update-app.mjs solidcraft
```

What the script does:

1. It downloads the release and checks its SHA-256.
2. It pins the new version in `apps.json`.
3. It runs the app's e2e tests.
4. If a test fails, or if there is no test for the app, `apps.json` goes back to the previous version.

Verified: SolidCraft 0.41.0 → 0.44.1 on 2026-11-17 (test passed, version pinned), and as a failure on a tag that does not exist
(`apps.json` intact).

Then: commit `apps.json` and redeploy. Sessions and files are in `/data`, so nobody is signed out. To go back, put the previous
version back in `apps.json`.

## 7. fail2ban

Files: `deploy/fail2ban/crafty.conf` (filter) and `deploy/fail2ban/jail.local.example` (jail). The log is `/data/logs/auth.log` in
the volume (rotated at 5 MB, 3 old files). It is also on the container's output.

- Banned events: `AUTH_FAIL` (password, two-factor authentication code, SSO refused), `AUTH_LOCKED`, `AUTH_RATELIMIT`.
- The filter was verified with an approximation in Node (IPv4, IPv6, with and without a date, journald prefix). It was **not**
  verified with the real `fail2ban-regex`. On the VPS:

```bash
fail2ban-regex <volume>/_data/logs/auth.log /etc/fail2ban/filter.d/crafty.conf
```

- **Behind Cloudflare**, an iptables block has no effect: connections come from Cloudflare. You need the `cloudflare-token` action,
  which bans at Cloudflare (read in the fail2ban docs).
- Only enable it once `TRUST_PROXY` is verified (§ 3).

## 8. Emergency accounts

Verified on a test database, useful when no administrator can sign in any more:

```bash
docker exec -it crafty node scripts/accounts.mjs list
```

Other commands:

- `create <name> [--admin]`;
- `reset-password <name>`: temporary password shown once, sessions closed;
- `unlock <name>`;
- `disable <name>` and `enable <name>`;
- `role <name> admin|user`: refused if it removes the last active administrator;
- `reset-2fa <name>`.

Every action is written to the audit log.

## 9. Two-factor authentication (phase 6)

On the user's side, *Settings → Sign-in and security → Two-factor authentication*:

- The password is asked again, then a QR code appears (TOTP SHA-1, 6 digits, 30 s) for Aegis, Google Authenticator, 1Password or
  Bitwarden.
- It is turned on by entering a first correct code.
- 10 recovery codes are given, each usable once and stored hashed.

At sign-in, a correct password gives a ticket (5 min, 5 attempts), then the code opens the session. Protections:

- a code that was already used is refused;
- a wrong code counts as a failed sign-in (lockout at 10, fail2ban log);
- a correct password does not reset the counter before the code.

If the device is lost, the administrator removes two-factor authentication (*Accounts → … → Remove two-factor authentication*), or
you use `accounts.mjs reset-2fa`.

## 10. Single sign-on with Dashy (phase 6)

It is the same protocol as Mocky: Dashy signs an HS256 token valid for 60 s (`iss` = `dashy`, `aud` = Crafty's address, single-use
`jti`).

On the Crafty side:

- `SSO_SHARED_SECRET`, the same as Dashy's;
- `SSO_DASHY_URL` (`https://dashy…`);
- `PUBLIC_ORIGIN` (`https://crafty…`).

If any of the three is missing, SSO stays off.

On the Dashy side: add `https://crafty…/sso/dashy/callback` to `SSO_ALLOWED_REDIRECTS`. The exact address is shown in
*Administration → Single sign-on*.

How it works:

- Sign-in starts with "Sign in with Dashy" on the sign-in page.
- An unknown identity gets an account, unless the administrator turns off *Accounts created by Dashy*. That account has no
  password; it is an administrator if it is one in Dashy.
- An existing account is linked from *Settings → Sign-in and security → Linked accounts*.

Additions compared with Mocky: the `state` is checked by the server, with a `__Host-` cookie that other subdomains cannot set (no
forced sign-in to someone else's account). The role is only set at creation.

Verified by the tests (`test/sso.test.js`) with tokens signed the way Dashy does. **Not verified with a real Dashy instance.**

## 11. External storage

Each account can connect file spaces outside Crafty: **Nextcloud** (sign-in through the browser, Login Flow v2, or app password),
**WebDAV** (NAS, kDrive, ownCloud, Hetzner Storage Box…), **Google Drive** ("My Drive"), and for the administrator a **folder of the
server**. They appear in the sidebar, under "My files" (and in the apps' "Open" dialog, and in "Copy to…"). The server relays
everything: the credentials stay in the database, sealed with `CRAFTY_SECRET`, and are never sent back to the browser.

- **No Crafty versions, trash, thumbnails, favorites or share links** on an external storage: those of the storage apply. No Crafty
  quota; maximum file size and signature check as for "My files".
- **Saving** replaces the file on the storage; if it has changed there since it was opened (sync client, another person), Crafty
  refuses and offers "Replace anyway".
- **Sharing by the administrator**: in *Settings → External storage*, the "Available to other accounts" box (read-only, or
  writable). The other accounts access it with the administrator's credentials, without seeing them.
- **Settings** (*Administration → Storage*): personal storage allowed or not; private addresses for everyone (off by default: only
  an administrator can connect a storage at 10.x, 192.168.x, localhost…, so that an account cannot use Crafty to probe the internal
  network; the check applies to the address actually resolved at connection time, and redirects to another host are refused).
- **Google Drive**: in Google Cloud,
  1. **enable the Google Drive API** (*APIs & Services › Library*); otherwise, opening the storage shows a message saying that the
     Google Drive API is not enabled;
  2. consent screen: user type **External** (with "Internal", a gmail.com account is refused: error 403 `org_internal`), status
     "Testing", allowed Google accounts added to *Test users*; scope `https://www.googleapis.com/auth/drive` (full access to the
     Drive), to be typed in by hand if it is not listed. Google classifies it as "restricted": in "Testing", access expires after 7
     days ("Reconnect" in *External storage*);
  3. OAuth client of type "Web application", with the redirect address shown in *Administration → Storage*
     (`https://crafty.example.com/api/storages/google/callback`, hence `PUBLIC_ORIGIN`); copy the client ID and secret into that
     same page.
- **Folder of the server**: mount the folder in the container (Coolify volume) and list it in `EXTERNAL_DIRS`. Symbolic links and
  hidden files are ignored; writes go through a temporary file, then a rename.

Verified by the tests (`test/storage.test.js`) against a fake WebDAV / Nextcloud server and a local folder, and in the browser
(folder of the server opened in PdfCraft, save, conflict). **Google Drive verified in production** on 2026-12-12: connection,
opening a document in an app, editing and saving. **Not verified against a real Nextcloud or a real WebDAV server.**

## 12. Go-live checklist

1. Coolify resource, `/data` volume, domain, variables (§ 2, § 4).
2. First deployment: check that the health check turns green.
3. Create the administrator account (the first one registered). Public registration closes by itself.
4. *Administration → System* from outside: adjust `TRUST_PROXY` until the verdict is "Correct" (§ 3).
5. `scripts/scrypt-bench.mjs` on the VPS, then adjust `SCRYPT_N`.
6. Turn on two-factor authentication on the administrator account.
7. fail2ban (§ 7), then a backup outside the VPS (§ 5) with a restore test.
8. Dashy SSO if wanted (§ 10).
9. External storage if wanted: Google OAuth client, `EXTERNAL_DIRS` (§ 11).
