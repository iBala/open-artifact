# The whole product in one image: API, web app and migrations.
#
# Multi-stage so the thing that ships carries no compilers, no test runners and
# no source. The build stage is where pnpm and the toolchain live; the runtime
# stage gets the built app, production dependencies, and nothing else.

# --- build ------------------------------------------------------------------
FROM node:22-bookworm-slim AS build

# better-sqlite3 compiles against the Node headers, so the build stage needs a
# toolchain. None of this reaches the image that runs.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Pinned to an exact version, not a floating major. `pnpm@11` resolves to
# whatever 11.x exists on the day of the build, which means two builds of the
# same commit are not the same image — and a change in how pnpm lays out a
# deployed node_modules can break the runtime stage without a line of this
# repository changing. That happened once; see the deploy step below.
RUN corepack enable && corepack prepare pnpm@11.15.1 --activate
WORKDIR /app

# Manifests first, so a change to source code does not re-resolve every
# dependency. This is the difference between a ten second rebuild and a two
# minute one.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/doc/package.json packages/doc/
COPY packages/dashboard/package.json packages/dashboard/
COPY packages/deck/package.json packages/deck/
COPY packages/sheet/package.json packages/sheet/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/cli/package.json packages/cli/
RUN pnpm install --frozen-lockfile --filter @open-artifact/shared --filter @open-artifact/doc --filter @open-artifact/dashboard --filter @open-artifact/deck --filter @open-artifact/sheet --filter @open-artifact/server --filter @open-artifact/web

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/doc packages/doc
COPY packages/dashboard packages/dashboard
COPY packages/deck packages/deck
COPY packages/sheet packages/sheet
COPY packages/server packages/server
COPY packages/web packages/web

# The web app is built into packages/server/public, which the server serves. One
# origin for the app and the API is what keeps the session cookie simple and
# means there is no separate static host to run.
RUN pnpm --filter @open-artifact/shared build \
 && pnpm --filter @open-artifact/doc build \
 && pnpm --filter @open-artifact/dashboard build \
 && pnpm --filter @open-artifact/deck build \
 && pnpm --filter @open-artifact/sheet build \
 && pnpm --filter @open-artifact/web build \
 && pnpm --filter @open-artifact/server build

# Production dependencies only, resolved into a plain node_modules the runtime
# stage can copy without pnpm being installed there.
#
# `pnpm deploy` leaves the workspace dependency as a symlink pointing back into
# the build tree — a path that does not exist in the runtime stage, so the image
# starts, fails to resolve @open-artifact/shared, and crash-loops. Replacing it
# with the real files is what makes the runtime stage self-contained.
#
# The check on the end is not decoration. This failed silently once: the image
# built, pushed and started before anything said the package was unreachable.
# A build that produces a broken image must fail here, not in production.
RUN pnpm --filter @open-artifact/server deploy --prod --legacy /runtime \
 && rm -rf /runtime/src /runtime/test \
 && rm -rf /runtime/node_modules/@open-artifact/shared \
 && mkdir -p /runtime/node_modules/@open-artifact/shared \
 && cp -R /app/packages/shared/package.json /app/packages/shared/dist \
      /runtime/node_modules/@open-artifact/shared/ \
 && node -e "const {statSync,realpathSync}=require('fs'); \
      const p='/runtime/node_modules/@open-artifact/shared'; \
      if(!statSync(p+'/package.json').isFile()) throw new Error('shared package.json missing'); \
      if(realpathSync(p)!==p) throw new Error('shared is still a symlink: '+realpathSync(p)); \
      console.log('runtime node_modules is self-contained');" \
 && node -e "const {realpathSync}=require('fs'); \
      for (const name of ['shared','doc','dashboard','deck','sheet']) { \
        const real=realpathSync('/runtime/node_modules/@open-artifact/'+name); \
        if(!real.startsWith('/runtime/')) throw new Error(name+' resolves outside the runtime tree: '+real); \
      } \
      console.log('workspace packages resolve inside /runtime');"

# --- runtime ----------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app

# Two converters for docs. LibreOffice (Writer only, headless) turns .doc, .odt
# and .rtf into .docx for import; Chromium prints docs to PDF for export. Both
# are optional: without them the server says so and the app falls back (save
# as .docx first; the browser's own Print). Together they add about 2 GB
# unpacked, so a small server can build without them by passing it empty:
#   docker build --build-arg WITH_CONVERTERS= .
# Empty, not 0: the ENV lines below can only test whether it is set.
ARG WITH_CONVERTERS=1
RUN case "$WITH_CONVERTERS" in 1|"") ;; \
      *) echo "WITH_CONVERTERS must be 1 or empty, got: $WITH_CONVERTERS" >&2; exit 1 ;; \
    esac \
 && if [ "$WITH_CONVERTERS" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends \
           libreoffice-writer-nogui fonts-dejavu-core fonts-liberation2 \
           chromium fonts-noto-color-emoji \
      && rm -rf /var/lib/apt/lists/*; \
    fi
# An empty path is read as "not installed", so the slim image advertises
# neither converter instead of failing when someone uses one.
ENV SOFFICE_PATH=${WITH_CONVERTERS:+/usr/bin/soffice}
ENV CHROMIUM_PATH=${WITH_CONVERTERS:+/usr/bin/chromium}

# Nothing here runs as root. A process that only needs to read its own code and
# write one database file has no business being able to do more.
RUN useradd --system --uid 10001 --home /app --shell /usr/sbin/nologin app \
 && mkdir -p /home/app && chown app:app /home/app
# Chromium and LibreOffice write a profile under $HOME; /app is read-only to
# this user, and Chromium will not start without somewhere to write.
ENV HOME=/home/app

COPY --from=build --chown=app:app /runtime/node_modules ./node_modules
COPY --from=build --chown=app:app /app/packages/server/dist ./dist
COPY --from=build --chown=app:app /app/packages/server/migrations ./migrations
COPY --from=build --chown=app:app /app/packages/server/templates ./templates
COPY --from=build --chown=app:app /app/packages/server/public ./public

# The packages the server imports at start, loaded here where the build tree no
# longer exists: a link that only resolved in the build stage fails the build,
# not the first boot. (pnpm deploy installs @open-artifact/doc into the
# runtime's own .pnpm store, behind a relative link; that is fine.)
RUN node --input-type=module -e "await import('@open-artifact/shared'); await import('@open-artifact/doc'); await import('@open-artifact/dashboard'); await import('@open-artifact/deck'); console.log('runtime packages load');"

# Where the database lives. Mounted as a volume in production; backing this one
# file up is backing up everything.
RUN mkdir -p /data && chown app:app /data
VOLUME ["/data"]
ENV DATABASE_PATH=/data/open-artifact.db

USER app
EXPOSE 3000

# The healthcheck is the same endpoint the container orchestrator and any uptime
# monitor use: it answers only when the database is reachable and migrated, so a
# container that cannot read its own data is restarted rather than left serving
# errors.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
