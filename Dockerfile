# syntax=docker/dockerfile:1
# Crafty (craft-host) image for Coolify: see docs/DEPLOYMENT.md.
# The apps are not in the repository: they are downloaded at build time from their GitHub releases, at the version and
# SHA-256 pinned in apps.json (scripts/vendor-install.mjs), then precompressed in Brotli 7 + gzip
# (scripts/precompress.mjs). That stage depends only on apps.json and its scripts: changing the code does not redo it.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- Production dependencies (better-sqlite3: prebuilt binary, otherwise compiled) ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
 || (apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
     && npm ci --omit=dev --no-audit --no-fund --build-from-source) \
 && npm cache clean --force

# ---- Craft apps: downloaded, verified, precompressed ----
FROM ${NODE_IMAGE} AS vendor
WORKDIR /app
# Brotli level: 7 = 6 s per 60 MB wasm (16.4 MB); 11 = more than 100 s (13.6 MB). The build cache can be emptied between two
# deployments (Coolify's Docker cleanup): at level 11, compressing everything again took more than 10 min.
ARG PRECOMPRESS_QUALITY=7
COPY apps.json ./
COPY src/static-rules.js src/
COPY scripts/unzip.mjs scripts/vendor-lib.mjs scripts/vendor-install.mjs scripts/verify-vendor.mjs scripts/precompress.mjs scripts/
# Build caches (BuildKit): a modified apps.json only downloads and compresses again what has changed.
RUN --mount=type=cache,target=/cache \
    mkdir -p /cache/vendor /cache/precompressed \
 && VENDOR_DIR=/cache/vendor node scripts/vendor-install.mjs \
 && mkdir -p vendor && for d in /cache/vendor/*/; do \
      slug=$(basename "$d"); \
      v=$(node -e "const a=require('./apps.json')['$slug'];process.stdout.write(a&&a.enabled!==false?a.version:'')"); \
      if [ -n "$v" ] && [ -d "$d$v" ]; then mkdir -p "vendor/$slug" && cp -a "$d$v" "vendor/$slug/" && cp "$d$v.sha256" "vendor/$slug/"; fi; \
    done \
 && node scripts/verify-vendor.mjs \
 && PRECOMPRESSED_DIR=/cache/precompressed PRECOMPRESS_QUALITY=${PRECOMPRESS_QUALITY} node scripts/precompress.mjs \
 && mkdir -p precompressed && cp /cache/precompressed/manifest.json precompressed/ \
 && node -e "const m=require('./precompressed/manifest.json');for(const[k,v]of Object.entries(m)){for(const e of['br','gz'])if(v[e])console.log(k+'.'+e)}" \
    | while read -r f; do mkdir -p "precompressed/$(dirname "$f")" && cp "/cache/precompressed/$f" "precompressed/$f"; done

# ---- Final image ----
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATA_DIR=/data \
    STATIC_CACHE_MB=64 \
    BACKUP_EVERY_HOURS=24 \
    BACKUP_KEEP=14
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=vendor /app/vendor vendor
COPY --from=vendor /app/precompressed precompressed
COPY package.json apps.json server.js LICENSE ./
COPY src src
COPY public public
COPY scripts scripts
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
