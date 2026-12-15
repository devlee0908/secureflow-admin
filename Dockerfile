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
#   - Gitleaks     : secret detection (pinned release archive, SHA-256 verified)
#   - Trivy        : IaC misconfiguration checks (pinned release archive, SHA-256 verified, embedded checks)
# Semgrep registry rules are downloaded at build time, so scans run offline and give the same result for one image.
ARG SEMGREP_VERSION=1.188.0
ARG OSV_SCANNER_VERSION=2.7.1
ARG GITLEAKS_VERSION=8.30.1
ARG TRIVY_VERSION=0.76.2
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
 && case "${TARGETARCH}" in \
      amd64) GL_ARCH=x64;   GL_SHA=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;; \
      arm64) GL_ARCH=arm64; GL_SHA=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;; \
    esac \
 && curl -fsSL -o /tmp/gitleaks.tar.gz \
      "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_${GL_ARCH}.tar.gz" \
 && echo "${GL_SHA}  /tmp/gitleaks.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/gitleaks.tar.gz -C /usr/local/bin gitleaks \
 && chmod 755 /usr/local/bin/gitleaks && rm /tmp/gitleaks.tar.gz \
 && case "${TARGETARCH}" in \
      amd64) TV_ARCH=64bit; TV_SHA=bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf ;; \
      arm64) TV_ARCH=ARM64; TV_SHA=ab9d51f86e6a5fb936f605faff6b593ac51bc378fff4d3e8b9d58358b9c367c3 ;; \
    esac \
 && curl -fsSL -o /tmp/trivy.tar.gz \
      "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-${TV_ARCH}.tar.gz" \
 && echo "${TV_SHA}  /tmp/trivy.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/trivy.tar.gz -C /usr/local/bin trivy \
 && chmod 755 /usr/local/bin/trivy && rm /tmp/trivy.tar.gz \
 && mkdir -p /opt/semgrep-rules \
 && for pack in default owasp-top-ten cwe-top-25; do \
      curl -fsSL -o "/opt/semgrep-rules/${pack}.yml" "https://semgrep.dev/c/p/${pack}"; \
    done \
 && chmod -R a+rX /opt/semgrep-rules \
 && for eco in npm PyPI Maven Go crates.io RubyGems Packagist NuGet Pub; do \
      mkdir -p "/opt/osv-db/osv-scalibr/${eco}" \
      && curl -fsSL -o "/opt/osv-db/osv-scalibr/${eco}/all.zip" "https://osv-vulnerabilities.storage.googleapis.com/${eco}/all.zip"; \
    done \
 && date -u +%F > /opt/osv-db/DB_DATE \
 && chmod -R a+rX /opt/osv-db \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3001
ENV PATH="/opt/semgrep/bin:${PATH}"
# Offline OSV DB baked in above; a DB in the mounted /var/lib/secureflow/osv-db takes precedence (see osv-db/README.md).
ENV SEMGREP_CONFIG=/opt/semgrep-rules/default.yml,/opt/semgrep-rules/owasp-top-ten.yml,/opt/semgrep-rules/cwe-top-25.yml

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
