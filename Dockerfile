# ==============================================================================
# Stage 1: Frontend Production Build (Vite + TypeScript)
# ==============================================================================
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

# ==============================================================================
# Stage 2: Hardened Production Runtime (Node 22 Native SQLite + Zero-Trust API)
# ==============================================================================
# Debian slim (glibc) instead of Alpine: Semgrep's native core does not support musl.
FROM node:22-slim AS runner

# Optional OSS scan engines picked up automatically by server/scanners/externalScanners.js
#   - Semgrep CE   : AST/taint SAST (Python venv, pinned)
#   - OSV-Scanner  : CVE/GHSA dependency lookup (pinned release binary, SHA-256 verified)
ARG SEMGREP_VERSION=1.188.0
ARG OSV_SCANNER_VERSION=2.7.1
ARG TARGETARCH=amd64
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates curl \
 && python3 -m venv /opt/semgrep \
 && /opt/semgrep/bin/pip install --no-cache-dir "semgrep==${SEMGREP_VERSION}" \
 && case "${TARGETARCH}" in \
      amd64) OSV_SHA=fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8 ;; \
      arm64) OSV_SHA=983d22fbad9724514e3fcc6acc83b5fa64c5ffa6b0d9f510028f22c1b223ff81 ;; \
      *) echo "unsupported arch ${TARGETARCH}" && exit 1 ;; \
    esac \
 && curl -fsSL -o /usr/local/bin/osv-scanner \
      "https://github.com/google/osv-scanner/releases/download/v${OSV_SCANNER_VERSION}/osv-scanner_linux_${TARGETARCH}" \
 && echo "${OSV_SHA}  /usr/local/bin/osv-scanner" | sha256sum -c - \
 && chmod 755 /usr/local/bin/osv-scanner \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
ENV PATH="/opt/semgrep/bin:${PATH}"

# Create persistent data volume directory with strict ownership
RUN mkdir -p /app/server/data && chown -R node:node /app

COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server ./server

USER node

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
