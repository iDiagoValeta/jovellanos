# syntax=docker/dockerfile:1
# Jovellanos image: server, web app and the INE MCP server, for running on your own machine. Node version follows .nvmrc; PNPM_VERSION must equal package.json#packageManager.
# pragma: allowlist nextline secret
ARG NODE_IMAGE=node:26-bookworm-slim@sha256:0042e17d232a87a2cd485be1da7900fca4d10a4ad11b29e9285da1d2e54798c9
ARG UV_VERSION=0.13.10
ARG PNPM_VERSION=11.25.0
# Integrity of the pnpm tarball on the npm registry (`npm view pnpm@<version> dist.integrity`).
# pragma: allowlist nextline secret
ARG PNPM_INTEGRITY=sha512-XN6SW08HX3Jetx+64YpC/+eEUkeJ8ZthxzHLhyHsKKruFg4BqNWvT+2ypCzb8wDv4j2zVrDUoXtNY+EfirfJVg==
# tini, the init process: the static release binary, checked against its published SHA-256.
ARG TINI_VERSION=0.19.0
# pragma: allowlist nextline secret
ARG TINI_SHA256_AMD64=c5b0666b4cb676901f90dfcb37106783c5fe2077b04590973b885950611b30ee
# pragma: allowlist nextline secret
ARG TINI_SHA256_ARM64=eae1d3aa50c48fb23b8cbdf4e369d0910dfc538566bfd09df89a774aa84a48b9
ARG PYTHON_VERSION=3.12
# Official INE MCP server, installed at build time so the container never downloads it at runtime.
# INE_MCP_REF is the commit of tag v1.0.0 (a tag can be moved, a commit cannot).
# pragma: allowlist nextline secret
ARG INE_MCP_REF=814f02bc307bb71631ceb96404156ddbdcb76e4e
# SHA-256 of GitHub's source archive of that commit.
# pragma: allowlist nextline secret
ARG INE_MCP_SHA256=ec8ff0ae30562ed57f8b1cdee479bf13a537bf7b3c35c8f39f82e740f8bf64e5

# pragma: allowlist nextline secret
FROM ghcr.io/astral-sh/uv:${UV_VERSION}@sha256:a3ea1357342c1a4bf9a0c53a3deb1b55379aefa037338d8113d5771efa01774f AS uv

# ---- INE MCP server: pinned commit and Python, every package installed with hashes ---------
# The source archive is checked against INE_MCP_SHA256; the runtime dependencies come from the
# upstream uv.lock exported with hashes and installed with --require-hashes; the wheel is built
# without build isolation from docker/ine-mcp/build-requirements.txt (hatchling, also hashed).
# sandbox.py (installed as ine-mcp-sandbox) starts the server under Landlock where the kernel has it.
FROM ${NODE_IMAGE} AS ine-mcp
ARG PYTHON_VERSION
ARG INE_MCP_REF
ARG INE_MCP_SHA256
COPY --from=uv /uv /usr/local/bin/uv
ENV UV_PYTHON_INSTALL_DIR=/opt/uv/python \
    UV_PYTHON_PREFERENCE=only-managed \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_NO_CACHE=1
COPY docker/fetch-verified.mjs docker/ine-mcp/build-requirements.txt /tmp/
COPY --chmod=755 docker/ine-mcp/sandbox.py /opt/uv/bin/ine-mcp-sandbox
RUN uv python install "${PYTHON_VERSION}" \
 && node /tmp/fetch-verified.mjs "https://github.com/es-ine/mcp/archive/${INE_MCP_REF}.tar.gz" sha256 "${INE_MCP_SHA256}" /tmp/mcp.tgz \
 && mkdir /tmp/mcp-src && tar -xzf /tmp/mcp.tgz -C /tmp/mcp-src --strip-components=1 \
 && uv export --project /tmp/mcp-src --frozen --no-dev --no-emit-project -o /tmp/requirements.txt \
 && uv venv /tmp/build-venv --python "${PYTHON_VERSION}" \
 && uv pip install --python /tmp/build-venv/bin/python --require-hashes -r /tmp/build-requirements.txt \
 && uv build --wheel --no-build-isolation --python /tmp/build-venv/bin/python --out-dir /tmp/wheel /tmp/mcp-src \
 && uv venv /opt/uv/ine-mcp --python "${PYTHON_VERSION}" \
 && uv pip install --python /opt/uv/ine-mcp/bin/python --require-hashes -r /tmp/requirements.txt \
 && uv pip install --python /opt/uv/ine-mcp/bin/python --no-deps /tmp/wheel/*.whl \
 && ln -s /opt/uv/ine-mcp/bin/ine-mcp /opt/uv/bin/ine-mcp \
 && rm -rf /tmp/build-venv /tmp/wheel /tmp/mcp-src /tmp/mcp.tgz /tmp/requirements.txt /tmp/build-requirements.txt /tmp/fetch-verified.mjs \
 && find /opt/uv/python -type d \( -path '*/lib/python*/test' -o -name idlelib -o -name turtledemo \) -prune -exec rm -rf {} +
# (the find drops the CPython test suite, IDLE and turtle demos: unused by the server)

# ---- pnpm, from its registry tarball checked against PNPM_INTEGRITY ----------------------------
FROM ${NODE_IMAGE} AS pnpm
ARG PNPM_VERSION
ARG PNPM_INTEGRITY
COPY docker/fetch-verified.mjs /tmp/
# Node 26 no longer bundles corepack. pnpm's package has no dependencies, so installing the
# checked tarball fetches nothing else.
RUN node /tmp/fetch-verified.mjs "https://registry.npmjs.org/pnpm/-/pnpm-${PNPM_VERSION}.tgz" sha512 "${PNPM_INTEGRITY#sha512-}" /tmp/pnpm.tgz \
 && npm install --global --offline /tmp/pnpm.tgz \
 && rm /tmp/pnpm.tgz /tmp/fetch-verified.mjs \
 && pnpm --version

# ---- tini, the static release binary checked against its SHA-256 -------------------------------
FROM ${NODE_IMAGE} AS tini
ARG TARGETARCH
ARG TINI_VERSION
ARG TINI_SHA256_AMD64
ARG TINI_SHA256_ARM64
COPY docker/fetch-verified.mjs /tmp/
RUN case "${TARGETARCH}" in \
      amd64) sum="${TINI_SHA256_AMD64}" ;; \
      arm64) sum="${TINI_SHA256_ARM64}" ;; \
      *) echo "no tini checksum for ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && node /tmp/fetch-verified.mjs "https://github.com/krallin/tini/releases/download/v${TINI_VERSION}/tini-static-${TARGETARCH}" sha256 "$sum" /tini \
 && chmod 755 /tini

# ---- Build: server (dist/) and web (web/dist) ------------------------------------------------
FROM pnpm AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src src
COPY web web
RUN pnpm build

# ---- Production dependencies only (fresh stage so dev dependencies never leak in) ------------
FROM pnpm AS prod-deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --prod

# ---- Runtime ---------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# tini is PID 1: forwards SIGTERM to node and reaps the MCP children it spawns.
COPY --from=tini /tini /usr/bin/tini
COPY --from=ine-mcp /opt/uv /opt/uv
# HOST: inside a container the server must listen on every interface to be published at all;
# publish the port on 127.0.0.1 only (compose.yaml does) so it stays off the network.
# --mode=auto: sandboxed where the kernel has Landlock, unsandboxed (with a warning) where it has not.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATABASE_PATH=/data/jovellanos.db \
    INE_MCP_COMMAND="/opt/uv/bin/ine-mcp-sandbox --mode=auto /opt/uv/bin/ine-mcp"
WORKDIR /app
COPY --from=prod-deps /app/package.json ./
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY --from=build /app/web/dist web/dist
# The node image ships a "node" user (uid 1000).
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
# One line in the logs says whether this kernel can sandbox the INE MCP server, then node takes over.
CMD ["sh", "-c", "/opt/uv/bin/ine-mcp-sandbox --status; exec node dist/composition/main.js"]
