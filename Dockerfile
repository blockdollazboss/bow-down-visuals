# Bow Down Visuals — single-service production image.
# Builds the API server and the Vite frontend, then runs the API server
# which also serves the frontend's static files (same origin, so /api just works).
FROM node:22-slim

# ffmpeg + ffprobe: the export pipeline shells out to both (prepare step
# probes clip duration/resolution/codec; the render step runs ffmpeg).
# fontconfig: caption burn-in uses libass, which resolves ASS
# Fontname through fontconfig. The caption font library (see
# artifacts/api-server/src/lib/fonts.ts) is vendored in docker/fonts/
# (all OFL-licensed) and copied here so the exported video uses the
# exact same faces as the web preview. Vendored instead of downloaded:
# upstream google/fonts removed the luckiestguy and permanentmarker
# directories, and their 404s broke production Docker builds on 2026-09-25.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates ffmpeg fontconfig python3 python3-venv python3-pip gcc python3-dev \
  && rm -rf /var/lib/apt/lists/*
COPY docker/fonts/*.ttf /usr/share/fonts/bdv/
RUN fc-cache -f /usr/share/fonts/bdv \
  && echo "caption fonts installed: $(fc-list /usr/share/fonts/bdv file 2>/dev/null | wc -l)"

# Demucs (Meta vocal separation) in an isolated venv, CPU-only torch.
# DEMUCS_PYTHON points the server at this interpreter; DEMUCS_MODEL can
# override the model (default mdx_extra_q).
# yt-dlp: the Media Importer shells out to it for platform downloads
# (YouTube, SoundCloud, TikTok, Instagram, X, Vimeo). Pinned to the
# system python3 so `python3 -m yt_dlp` works as a fallback.
RUN python3 -m venv /opt/demucs-venv \
  && /opt/demucs-venv/bin/pip install --no-cache-dir --upgrade pip \
  && /opt/demucs-venv/bin/pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu \
  && /opt/demucs-venv/bin/pip install --no-cache-dir demucs numpy diffq \
  && python3 -m pip install --no-cache-dir --upgrade yt-dlp --break-system-packages
ENV DEMUCS_PYTHON=/opt/demucs-venv/bin/python

RUN corepack enable

WORKDIR /app

# Frontend build-time variables baked into the JS bundle.
# Render passes service environment variables as Docker build args.
ARG VITE_SUPABASE_URL=""
ARG VITE_SUPABASE_ANON_KEY=""
ARG VITE_LIP_SYNC_ENABLED=""
ARG VITE_STRIPE_PUBLISHABLE_KEY=""
# Build identifier baked into the bundle (App.tsx reads it as
# import.meta.env.VITE_BUILD_ID; the RouteErrorBoundary stamps every
# crash self-report with it — src/lib/boundary-report.ts). Set the
# VITE_BUILD_ID env var on the service to stamp a specific id (e.g.
# the commit); left unset, the build step below stamps the UTC build
# timestamp instead, so a production bundle NEVER carries a null
# build id. (.git is dockerignored and node:slim has no git binary,
# so the commit cannot be derived inside the build itself.)
ARG VITE_BUILD_ID=""
ARG PORT="8080"
ARG BASE_PATH="/"

COPY . .

ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL \
    VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY \
    VITE_LIP_SYNC_ENABLED=$VITE_LIP_SYNC_ENABLED \
    VITE_STRIPE_PUBLISHABLE_KEY=$VITE_STRIPE_PUBLISHABLE_KEY \
    VITE_BUILD_ID=$VITE_BUILD_ID \
    PORT=$PORT \
    BASE_PATH=$BASE_PATH

# typecheck + build every workspace package (frontend + api-server)
# Note: --frozen-lockfile installs exactly the committed pnpm-lock.yaml —
# the shipped image must match the audited lockfile, never drift from it.
# The VITE_BUILD_ID prefix applies the timestamp fallback when the
# build arg arrived empty (:- treats empty as unset); an explicitly
# provided build arg passes through untouched.
RUN pnpm install --frozen-lockfile && VITE_BUILD_ID="${VITE_BUILD_ID:-docker-$(date -u +%Y%m%dT%H%M%SZ)}" pnpm run build

ENV NODE_ENV=production

EXPOSE 8080

# Run as the node image's built-in non-root user (Aikido SAST #10
# hardening). The build above runs as root; at runtime the service
# only needs to read the app tree and write its own caches, so hand
# /app to the node user and drop privileges before CMD. The media
# pipelines' scratch dirs live in /tmp (world-writable), and the
# demucs venv + caption fonts are world-readable system paths.
RUN chown -R node:node /app
USER node

# Run pending SQL migrations on every boot before starting the server.
# migrate-boot.mjs applies lib/db/migrations/*.sql in order, exactly once
# (tracked in data_migrations), non-interactively, under an advisory lock.
# drizzle-kit push is RETIRED here: it needs a TTY for its conflict prompt
# (died on every deploy, silently skipping schema changes — the 2026-10-06
# credit-ledger outage) and can never reconcile a DB whose tables are a
# superset of the TS schema.
# A failed migration exits non-zero so the deploy stalls LOUDLY instead of
# drifting silently — Render keeps the previous healthy deploy serving.
# Transient DB connection hiccups are retried inside the runner.
# Cap the V8 heap: on a 512MB instance an uncapped Node heap grows until it
# starves the FFmpeg child (1080x1920 x264) and Render OOM-kills the service.
# 160MB heap keeps Node's RSS ~220MB, leaving ~280MB for FFmpeg.
# NODE_HEAP_MB overrides the cap per-service (e.g. staging=256: the staging
# bundle with all feature waves needs more boot headroom than production).
CMD ["sh", "-c", "pnpm --filter @workspace/db migrate-boot && exec node --max-old-space-size=${NODE_HEAP_MB:-160} artifacts/api-server/dist/index.mjs"]
