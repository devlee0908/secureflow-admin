import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const MAX_UPLOAD_FILES = 2000;
// Lockfiles may be up to 10MB (OSV-Scanner needs them whole); every other file up to 2MB. Same rules as src/lib/scanScope.ts.
export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_BODY_BYTES = 36 * 1024 * 1024; // 30MB of source plus JSON escaping overhead
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'composer.lock', 'gemfile.lock',
  'poetry.lock', 'pipfile.lock', 'uv.lock', 'cargo.lock', 'go.sum', 'gradle.lockfile', 'packages.lock.json', 'pubspec.lock',
]);
export const fileByteLimit = (relPath) =>
  LOCKFILES.has(String(relPath).replace(/\\/g, '/').split('/').pop().toLowerCase()) ? MAX_UPLOAD_FILE_BYTES : MAX_SOURCE_FILE_BYTES;

/**
 * Validate a client-supplied relative path and resolve it strictly inside root.
 * Rejects absolute paths, drive letters, NUL bytes and any `..` traversal.
 */
export function safeJoin(root, relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.length > 512 || relPath.includes('\0')) return null;
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => s === '..' || s === '')) return null;
  const resolvedRoot = path.resolve(root);
  const full = path.resolve(resolvedRoot, ...segments);
  return full.startsWith(resolvedRoot + path.sep) ? full : null;
}

/**
 * Write uploaded text files into a fresh temp directory. Files are only ever read by
 * the scanners, never executed. Returns { dir, written, skipped, cleanup }.
 */
export function stageUploadedFiles(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw Object.assign(new Error('업로드된 파일이 없습니다.'), { statusCode: 400 });
  }
  if (files.length > MAX_UPLOAD_FILES) {
    throw Object.assign(new Error(`파일 수가 최대 허용치(${MAX_UPLOAD_FILES}개)를 초과했습니다.`), { statusCode: 413 });
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secureflow-upload-'));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  let written = 0;
  const skipped = [];
  try {
    for (const file of files) {
      const target = safeJoin(dir, file?.path);
      if (!target || typeof file.content !== 'string') {
        skipped.push({ path: String(file?.path ?? '').slice(0, 200), reason: '허용되지 않는 경로' });
        continue;
      }
      if (Buffer.byteLength(file.content, 'utf8') > fileByteLimit(file.path)) {
        skipped.push({ path: file.path, reason: '파일 크기 초과' });
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.writeFileSync(target, file.content, { encoding: 'utf8', flag: 'wx' });
        written += 1;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
        skipped.push({ path: file.path, reason: '중복 경로' });
      }
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  return { dir, written, skipped, cleanup };
}

/**
 * Per-run summary for the history list: severity counts plus a diff against the
 * previous run of the same project. Finding ids are deterministic (project+path+line+rule),
 * so id equality means "same finding".
 */
export function summarizeUploadScan(findings, previousFindings = null, filesScanned = 0) {
  const counts = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  const summary = { total: findings.length, counts, filesScanned };
  if (previousFindings) {
    const prev = new Set(previousFindings.map((f) => f.id));
    const cur = new Set(findings.map((f) => f.id));
    summary.diff = {
      added: findings.filter((f) => !prev.has(f.id)).length,
      resolved: previousFindings.filter((f) => !cur.has(f.id)).length,
      persisting: findings.filter((f) => prev.has(f.id)).length,
    };
  }
  return summary;
}

const TRIAGED = new Set(['검토 중', '조치 중', '오탐', '예외 승인']);
const ENGINE_OF_TOOL = { 'Semgrep CE': 'semgrep', 'OSV-Scanner': 'osvScanner', Gitleaks: 'gitleaks', Trivy: 'trivy' };

/**
 * Save this run's findings into the finding store without losing triage, and close what the rescan no longer sees.
 * - Seen again: keeps the analyst's status/assignee/history; a finding previously '해결' is reopened.
 * - Not seen again: '해결' with a history entry, but only if this run actually checked it
 *   (its scan type was selected and, for an external engine, that engine ran 'ok').
 */
export function reconcileUploadFindings(db, { findings, previousFindings, scanTypes, engines = {}, runId, now }) {
  let reopened = 0;
  let resolved = 0;
  for (const f of findings) {
    const existing = db.getFindingById(f.id);
    if (!existing) {
      db.saveFinding(f);
    } else if (TRIAGED.has(existing.status)) {
      db.saveFinding({ ...f, status: existing.status, assignee: existing.assignee, dueDate: existing.dueDate,
        falsePositiveReason: existing.falsePositiveReason, exceptionReason: existing.exceptionReason,
        exceptionExpiresAt: existing.exceptionExpiresAt, history: existing.history, rescanResult: existing.rescanResult });
    } else if (existing.status === '해결') {
      reopened += 1;
      db.saveFinding({ ...f, assignee: existing.assignee, rescanResult: '재탐지',
        history: [...(existing.history || []), { timestamp: now, actor: '업로드 재점검', action: `재점검(${runId})에서 다시 탐지 -> [신규] 재오픈` }] });
    } else {
      db.saveFinding({ ...f, assignee: existing.assignee, history: existing.history });
    }
  }

  const current = new Set(findings.map((f) => f.id));
  for (const prev of previousFindings || []) {
    if (current.has(prev.id) || !scanTypes.includes(prev.scanType)) continue;
    const engine = ENGINE_OF_TOOL[prev.tool];
    if (engine && engines[engine] !== 'ok') continue;
    const existing = db.getFindingById(prev.id);
    if (!existing || ['해결', '오탐', '예외 승인'].includes(existing.status)) continue;
    resolved += 1;
    db.updateFinding(prev.id, {
      status: '해결',
      rescanResult: '확인 완료(해결)',
      history: [...(existing.history || []), { timestamp: now, actor: '업로드 재점검', action: `재점검(${runId})에서 미탐지 -> [해결] 자동 전환` }],
    });
  }
  return { reopened, resolved };
}

// ---------------------------------------------------------------- scan scope

const TEST_DIRS = ['test', 'tests', '__tests__', '__mocks__', 'spec', 'specs', 'testdata'];
const TEST_FILE = /(\.(test|spec)\.[^.]+$)|(_test\.(go|py|rb)$)|(^test_.*\.py$)|(Tests?\.(java|kt|cs|scala)$)/;

/** Test code: a test directory anywhere in the path, or a test-named file. Same rules as the .semgrepignore below. */
export function isTestPath(relPath) {
  const parts = String(relPath).replace(/\\/g, '/').split('/');
  return parts.slice(0, -1).some((p) => TEST_DIRS.includes(p.toLowerCase())) || TEST_FILE.test(parts[parts.length - 1]);
}

const SEMGREP_TEST_IGNORE = [
  ...TEST_DIRS.map((d) => `${d}/`),
  '*.test.*', '*.spec.*', '*_test.go', '*_test.py', '*_test.rb', 'test_*.py',
  ...['java', 'kt', 'cs', 'scala'].flatMap((x) => [`*Test.${x}`, `*Tests.${x}`]),
].join('\n');

/**
 * Semgrep silently skips its own default list (test/, tests/ …) unless a .semgrepignore exists.
 * Write ours so the scope is exactly what the user chose: tests excluded from SAST, or nothing excluded.
 */
export function writeScanIgnore(dir, includeTests) {
  fs.writeFileSync(path.join(dir, '.semgrepignore'), includeTests ? '# 전체 점검: 기본 제외 목록을 쓰지 않음\n' : `${SEMGREP_TEST_IGNORE}\n`);
}

export const EXCLUDE_CATEGORIES = ['deps', 'build', 'tools', 'generated', 'oversize', 'large', 'unsupported', 'zip'];

/** Client-reported exclusion counts: known keys and sane integers only. */
export function sanitizeExcluded(raw) {
  const out = {};
  for (const k of EXCLUDE_CATEGORIES) {
    const n = Number(raw?.[k]);
    if (Number.isInteger(n) && n > 0 && n < 1e7) out[k] = n;
  }
  return out;
}

// ---------------------------------------------------------------- tenancy

/** Upload targets are per entity: the same name in two entities must never share history or findings. */
export const uploadProjectId = (entityId, projectName) =>
  `PRJ-UPLOAD-${crypto.createHash('sha1').update(`${entityId}:${projectName}`).digest('hex').slice(0, 8).toUpperCase()}`;

/**
 * Which upload projects a user may see: CISO (group_admin) sees every entity, everyone else only their own.
 * entityOf(projectId) returns the project's entity; results are cached per call site.
 */
export function makeUploadVisibility(user, entityOf) {
  if (user?.role === 'group_admin') return () => true;
  const cache = new Map();
  return (projectId) => {
    if (!cache.has(projectId)) cache.set(projectId, entityOf(projectId));
    return !!user?.entityId && cache.get(projectId) === user.entityId;
  };
}

// External engines run one after another, each capped at ENGINE_TIMEOUT_MS; the whole scan gets their sum plus
// headroom so one slow engine is reported as a timeout instead of failing the entire scan.
export const uploadScanTimeoutMs = (engineTimeoutMs, engines = 4) => engines * engineTimeoutMs + 120000;

// ---------------------------------------------------------------- concurrency

export const MAX_SCANS_PER_USER = 1;
export const MAX_SCANS_TOTAL = Number(process.env.UPLOAD_SCAN_MAX_CONCURRENT) || 6;
const activeScans = new Map(); // key -> count

/**
 * One running upload scan per user and a server-wide cap, so one person cannot fill the worker pool.
 * Returns a release function, or { error } with a user-facing message. Release exactly once.
 * ponytail: in-memory, per process; move to a shared store if the server ever runs more than one instance.
 */
export function acquireScanSlot(key) {
  const total = [...activeScans.values()].reduce((a, b) => a + b, 0);
  if ((activeScans.get(key) || 0) >= MAX_SCANS_PER_USER) {
    return { error: '이미 진행 중인 점검이 있습니다. 진행 중인 점검이 끝난 뒤 다시 시도해 주세요.' };
  }
  if (total >= MAX_SCANS_TOTAL) {
    return { error: '현재 점검 요청이 많습니다. 잠시 후 다시 시도해 주세요.' };
  }
  activeScans.set(key, (activeScans.get(key) || 0) + 1);
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const n = (activeScans.get(key) || 1) - 1;
      if (n <= 0) activeScans.delete(key); else activeScans.set(key, n);
    },
  };
}
