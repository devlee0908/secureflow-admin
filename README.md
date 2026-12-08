# SecureFlow Enterprise DevSecOps Governance Platform (v2.4)

엔터프라이즈 멀티 법인(Multi-Entity) 보안점검 파이프라인, 배포 게이트 심사, KMS 봉투 암호화 금고(Vault), CycloneDX v1.5 SBOM & SLSA v1.0 증명서, 불변 감사 로그(SHA-256 Hash Chain) 통합 관제 플랫폼입니다.

---

## 1. 요구 사항 (Prerequisites)
다른 PC에서 프로젝트를 이어서 개발하려면 아래 환경이 필요합니다.
- **Node.js v22.5.0 이상 권장** (내장 `node:sqlite`, `node:worker_threads`, `node:crypto` 모듈을 무설치 네이티브로 사용합니다)
- **npm** (Node.js 설치 시 기본 포함)

---

## 2. 다른 PC에서 설치 및 실행 방법

### Step 1. 프로젝트 클론 및 패키지 설치
```bash
git clone <YOUR_GIT_REPO_URL>
cd secureflow-admin
npm install
```

### Step 2. 개발 서버 실행
Vite 개발 서버에 백엔드 API 미들웨어(`server/apiMiddleware.js`)가 내장되어 있어 **단 하나의 명령어**로 프론트엔드와 백엔드가 동시에 실행됩니다.
```bash
npm run dev -- --host 0.0.0.0 --port 3000
```
- 브라우저 접속: `http://localhost:3000`
- (선택) 독립형 백엔드 데몬(`3001` 포트)을 별도로 띄우려면:
  ```bash
  npm run server
  ```

### Step 3. 프로덕션 빌드 및 보안 테스트 검증
```bash
npm test
npm run build
```

### Step 4. Docker 컨테이너 원클릭 배포 (선택)
```bash
docker compose up -d --build
```
- 컨테이너 헬스체크 및 영구 볼륨(`secureflow_data:/app/server/data`)이 자동 마운트되며 `http://localhost:3001`에서 단독 실행됩니다.

### Step 5. (선택) 소스코드 진단 고도화 엔진 설치
`소스코드 업로드 점검` 메뉴와 파이프라인 스캔은 아래 무료 오픈소스 CLI가 PATH에 있으면 자동으로 함께 사용합니다. 없으면 내장 규칙 엔진만으로 점검합니다.
```bash
pip install semgrep                 # Semgrep CE: AST·Taint(데이터 흐름) 기반 SAST, 30+ 언어
winget install Google.OSVScanner    # OSV-Scanner: 실제 CVE/GHSA DB 기반 의존성 취약점 대조
winget install Gitleaks.Gitleaks    # Gitleaks: 150+ 종 비밀키·토큰 탐지
```
- 설치 후 개발 서버를 재시작하세요. 상태는 `GET /api/scans/engines`로 확인할 수 있습니다.
- Docker 이미지(`docker compose up -d --build`)에는 세 엔진이 버전 고정·체크섬 검증으로 포함되어 있습니다.
- Semgrep 규칙셋은 `SEMGREP_CONFIG`(쉼표 구분, 기본 `p/default,p/owasp-top-ten,p/cwe-top-25`)로, 엔진별 제한 시간은 `EXTERNAL_SCANNER_TIMEOUT_MS`(기본 120000)로 바꿀 수 있습니다.

---

## 3. 핵심 아키텍처 요약 (AI 에이전트 인수인계용 컨텍스트)
다른 PC에서 AI 코딩 어시스턴트(Antigravity, Cursor, Claude Code 등)에게 작업을 이어서 지시할 때 아래 파일 구조를 참고하도록 안내하세요.

1. **멀티 엔진 DB 어댑터 (Pluggable Multi-Engine DB)**:
   - `server/db/index.js`: DB 프록시 파사드 (`DB_ENGINE=sqlite | postgres` 환경변수로 무중단 전환)
   - `server/db/sqliteAdapter.js`: SQLite WAL 모드(`PRAGMA journal_mode = WAL`) 어댑터 (`server/data/secureflow.db`)
   - `server/db/postgresAdapter.js`: 엔터프라이즈 PostgreSQL Connection Pool 어댑터
2. **듀얼 스테이트 정합성 & 낙관적 롤백 (Dual-State Consistency)**:
   - `src/context/DevSecOpsContext.tsx`: `/api/sync/state` SWR 동기화, SSE 실시간 이벤트 수신, API 실패 시 자동 스냅샷 롤백(`executeOptimisticMutation`)
3. **멀티스레드 스캐너 워커 풀 (Worker Thread Isolation)**:
   - `server/workers/scannerPool.js` & `server/workers/scanWorker.js`: 4-Core `node:worker_threads` 스레드 풀 격리로 이벤트 루프 블로킹 0ms 보장
4. **지수 백오프 & 알림 Dead-Letter Queue (DLQ)**:
   - `server/notifications.js`: Full-Jitter Exponential Backoff (최대 3회 자동 재시도) + 영구 실패 건 `notification_dlq` 격리 및 수동/일괄 재전송(Redrive)
5. **2-Tier 봉투 암호화 (Envelope Encryption DEK+KEK) & KMS 연동**:
   - `server/kms/providers.js` & `server/kms/index.js`: Local Software HSM, HashiCorp Vault Transit, AWS Cloud KMS 프로바이더
   - `server/vault.js`: AES-256-GCM(DEK) + AES-256-KW(KEK) 2계층 봉투 암호화, 메모리 제로화(`dek.fill(0)`), 무중단 KEK 키 회전(`rotateVaultMasterKey`)
6. **CycloneDX v1.5 SBOM & SLSA v1.0 Provenance 증명서**:
   - `server/sbomGenerator.js` & `src/components/common/SbomInspectorModal.tsx`: PURL/라이선스/VEX 매핑 및 KMS 전자서명 증명서 발급
7. **Zero-Trust API Security Guard & Rate Limiter**:
   - `server/securityGuard.js`: 버킷별(`webhook`, `vault`, `general`) 슬라이딩 윈도우 Rate Limiting + OWASP 보안 헤더 강제 주입
8. **Zero-Trust RFC 7519 JWT/OIDC 인증 & RBAC 및 자동화 보안 테스트**:
   - `server/auth.js`: HS256 상수 시간 서명 검증, 역할 기반 접근 통제(`group_admin`, `entity_manager`, `developer`)
   - `server/tests/security.test.js`: Node 22 내장 `node:test` 기반 5대 핵심 보안 엔진 무설치 자동 검증 스위트 (`npm test`)
