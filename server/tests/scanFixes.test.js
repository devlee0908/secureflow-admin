import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reconcileUploadFindings } from '../scanners/uploadScan.js';
import { normalizeTrivy, maskFromColumn } from '../scanners/externalScanners.js';
import { scanDirectory, maskSecret } from '../scanners/realCodeScanner.js';

const KEY = 'AKIA' + 'Q3EGRT7XHZ2LMN4P';

it('built-in secret snippet never contains the key, even on short lines', () => {
  assert.equal(maskSecret(`const k='${KEY}';`, /\bAKIA[0-9A-Z]{16}\b/), "const k='***[MASKED]';");
  assert.equal(maskFromColumn(`  token = "${KEY}" # x`, 11), 'token = ***[MASKED]');
});

it('scans every file (no 400 cap), masks secrets, and labels built-in findings truthfully', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-all-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'));
    for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(dir, `f${i}.js`), 'export const x = 1;\n');
    fs.writeFileSync(path.join(dir, 'data', 'z.js'), `const k='${KEY}';\neval(input);\n`);
    const res = scanDirectory({ targetDir: dir, projectId: 'PRJ-T', externalEngines: false });
    assert.equal(res.filesScannedCount, 451);
    const secret = res.findings.find((f) => f.scanType === '비밀정보 탐지');
    assert.ok(secret, 'secret in data/ found');
    assert.ok(!secret.codeSnippet.includes(KEY));
    assert.equal(secret.tool, '내장 규칙 (Secret)');
    assert.ok(res.findings.every((f) => f.tool.startsWith('내장 규칙')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('normalizes Trivy misconfigurations and ignores passed checks', () => {
  const json = { Results: [{ Target: 'Dockerfile', Misconfigurations: [
    { AVDID: 'AVD-DS-0002', Title: "Image user should not be 'root'", Message: 'Specify USER', Severity: 'HIGH', Status: 'FAIL', Resolution: 'Add USER', CauseMetadata: { StartLine: 1 } },
    { AVDID: 'AVD-DS-0001', Severity: 'MEDIUM', Status: 'PASS' },
  ] }] };
  const out = normalizeTrivy(json, '/x', { projectId: 'P', createdAt: 'now' });
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, '높음');
  assert.equal(out[0].tool, 'Trivy');
  assert.equal(out[0].scanType, '설정 오류 분석');
  assert.match(out[0].title, /^AVD-DS-0002/);
});

function memDb(rows) {
  const m = new Map(rows.map((r) => [r.id, structuredClone(r)]));
  return {
    m,
    getFindingById: (id) => (m.has(id) ? structuredClone(m.get(id)) : null),
    saveFinding: (f) => m.set(f.id, structuredClone(f)),
    updateFinding: (id, u) => m.set(id, { ...m.get(id), ...u }),
  };
}

it('rescan keeps triage, reopens fixed ones, and auto-resolves only what was actually re-checked', () => {
  const f = (id, extra = {}) => ({ id, status: '신규', scanType: '소스코드 정적 분석', tool: '내장 규칙 (SAST)', history: [], ...extra });
  const db = memDb([
    f('A', { status: '오탐', falsePositiveReason: 'test code' }),
    f('B', { status: '해결' }),
    f('C'),
    f('D', { tool: 'Semgrep CE' }),
    f('E', { scanType: '비밀정보 탐지' }),
  ]);
  const previous = [f('A'), f('C'), f('D', { tool: 'Semgrep CE' }), f('E', { scanType: '비밀정보 탐지' })];
  const r = reconcileUploadFindings(db, {
    findings: [f('A'), f('B')],
    previousFindings: previous,
    scanTypes: ['소스코드 정적 분석'],
    engines: { semgrep: 'error: timeout' },
    runId: 'SCN-2',
    now: 'now',
  });
  assert.deepEqual(r, { reopened: 1, resolved: 1 });
  assert.equal(db.m.get('A').status, '오탐');
  assert.equal(db.m.get('A').falsePositiveReason, 'test code');
  assert.equal(db.m.get('B').status, '신규');
  assert.equal(db.m.get('C').status, '해결');
  assert.equal(db.m.get('D').status, '신규', 'Semgrep failed this run: not resolved');
  assert.equal(db.m.get('E').status, '신규', 'secret scan not selected this run: not resolved');
});

it('test code: SAST skipped unless opted in, secrets always checked; semgrepignore matches the choice', async () => {
  const { isTestPath, writeScanIgnore, sanitizeExcluded } = await import('../scanners/uploadScan.js');
  assert.deepEqual(['a/test/x.js', 'src/a.test.ts', 'pkg/foo_test.go', 'src/FooTest.java', 'src/app.js', 'contest/x.js'].map(isTestPath),
    [true, true, true, true, false, false]);
  assert.deepEqual(sanitizeExcluded({ deps: 3, large: '2', evil: 9, build: -1, zip: 1.5 }), { deps: 3, large: 2 });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tests-'));
  try {
    fs.mkdirSync(path.join(dir, 'tests'));
    fs.writeFileSync(path.join(dir, 'tests', 'a.js'), `eval(x);\nconst k='${KEY}';\n`);
    const off = scanDirectory({ targetDir: dir, projectId: 'P', externalEngines: false, includeTests: false });
    assert.deepEqual(off.findings.map((f) => f.scanType), ['비밀정보 탐지']);
    const on = scanDirectory({ targetDir: dir, projectId: 'P', externalEngines: false, includeTests: true });
    assert.equal(on.findings.length, 2);

    writeScanIgnore(dir, false);
    assert.match(fs.readFileSync(path.join(dir, '.semgrepignore'), 'utf8'), /^tests\/$/m);
    writeScanIgnore(dir, true);
    assert.doesNotMatch(fs.readFileSync(path.join(dir, '.semgrepignore'), 'utf8'), /tests\//);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('built-in rules flag a request parameter echoed straight into a JSP view, not the escaped form', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-jsp-'));
  try {
    fs.writeFileSync(path.join(dir, 'login.jsp'), '<p><%= request.getParameter("name") %></p>\n<c:out value="${param.name}"/>\n');
    const res = scanDirectory({ targetDir: dir, projectId: 'P', externalEngines: false });
    assert.equal(res.findings.length, 1);
    assert.equal(res.findings[0].lineNumber, 'Line 1');
    assert.match(res.findings[0].title, /CWE-79/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('client scope classifier: JSP/ASP and build files are scanned, libraries and binaries are not', async () => {
  const { classifyPath } = await import('../../src/lib/scanScope.ts');
  const cases = {
    'web/WEB-INF/views/login.jsp': null, 'site/Default.aspx': null, 'ci/Jenkinsfile': null, 'Dockerfile.prod': null,
    'deploy.ps1': null, 'web.config': null, 'app/node_modules/x/index.js': 'deps', 'app/dist/a.js': 'build',
    '.git/config': 'tools', 'img/logo.png': 'unsupported',
  };
  for (const [p, want] of Object.entries(cases)) assert.equal(classifyPath(p, 100), want, p);
  const MB = 1024 * 1024;
  assert.equal(classifyPath('src/legacy.jsp', 1.5 * MB), null, 'big hand-written source is kept up to 2MB');
  assert.equal(classifyPath('src/huge.js', 3 * MB), 'oversize');
  assert.equal(classifyPath('web/package-lock.json', 6 * MB), null, 'lockfiles kept up to 10MB');
  assert.equal(classifyPath('web/package-lock.json', 11 * MB), 'oversize');
  assert.equal(classifyPath('web/js/jquery.min.js', 80 * 1024), 'generated', 'minified excluded even when small');
  assert.equal(classifyPath('web/js/app.js.map', 100), 'generated');
});

it('server per-file limit: lockfiles 10MB, other files 2MB', async () => {
  const { fileByteLimit } = await import('../scanners/uploadScan.js');
  assert.equal(fileByteLimit('a/b/package-lock.json'), 10 * 1024 * 1024);
  assert.equal(fileByteLimit('a\\b\\Cargo.lock'), 10 * 1024 * 1024);
  assert.equal(fileByteLimit('a/b/app.js'), 2 * 1024 * 1024);
});

it('upload history is isolated per entity; CISO sees all; same name in two entities is two projects', async () => {
  const { uploadProjectId, makeUploadVisibility, uploadScanTimeoutMs } = await import('../scanners/uploadScan.js');
  const a = uploadProjectId('ENT-01', 'payment-api');
  const b = uploadProjectId('ENT-02', 'payment-api');
  assert.notEqual(a, b);
  assert.equal(a, uploadProjectId('ENT-01', 'payment-api'), 'stable for the same entity');

  const entityOf = (id) => ({ [a]: 'ENT-01', [b]: 'ENT-02' })[id];
  const dev1 = makeUploadVisibility({ role: 'developer', entityId: 'ENT-01' }, entityOf);
  assert.equal(dev1(a), true);
  assert.equal(dev1(b), false);
  assert.equal(dev1('PRJ-UNKNOWN'), false, 'unknown project is hidden');
  const mgr2 = makeUploadVisibility({ role: 'entity_manager', entityId: 'ENT-02' }, entityOf);
  assert.deepEqual([mgr2(a), mgr2(b)], [false, true]);
  const ciso = makeUploadVisibility({ role: 'group_admin', entityId: 'ALL' }, entityOf);
  assert.deepEqual([ciso(a), ciso(b)], [true, true]);
  assert.equal(makeUploadVisibility({ role: 'developer' }, entityOf)(a), false, 'no entity claim sees nothing');

  assert.ok(uploadScanTimeoutMs(120000) > 4 * 120000, 'scan budget exceeds the sum of engine timeouts');
});

it('an engine killed by its timeout is reported as timeout, other failures keep their message', async () => {
  const { errText } = await import('../scanners/externalScanners.js');
  assert.equal(errText(Object.assign(new Error('spawnSync semgrep ETIMEDOUT'), { code: 'ETIMEDOUT' })), 'timeout');
  assert.equal(errText(Object.assign(new Error('x'), { signal: 'SIGTERM' })), 'timeout');
  assert.match(errText(new Error('bad config')), /^error: bad config/);
});

it('a secret on a line never leaks through another engine; other snippets get secret patterns masked', async () => {
  const { maskSnippetsOnSecretLines, SECRET_LINE_HIDDEN } = await import('../scanners/realCodeScanner.js');
  const k = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const out = maskSnippetsOnSecretLines([
    { scanType: '비밀정보 탐지', filePath: 'Dockerfile', lineNumber: 'Line 2', codeSnippet: 'REDACTED' },
    { scanType: '설정 오류 분석', filePath: 'Dockerfile', lineNumber: 'Line 2', codeSnippet: `ENV T=${k}` },
    { scanType: '소스코드 정적 분석', filePath: 'a.js', lineNumber: 'Line 1', codeSnippet: `q(x) // ${k}` },
    { scanType: '소스코드 정적 분석', filePath: 'a.js', lineNumber: 'Line 9', codeSnippet: 'eval(x)' },
  ]);
  assert.equal(out[1].codeSnippet, SECRET_LINE_HIDDEN);
  assert.ok(!out.some((f) => f.codeSnippet.includes(k)));
  assert.equal(out[3].codeSnippet, 'eval(x)');
});

it('scan slots: one per user, server-wide cap, release frees the slot once', async () => {
  const { acquireScanSlot, MAX_SCANS_TOTAL } = await import('../scanners/uploadScan.js');
  const a = acquireScanSlot('u1');
  assert.ok(a.release);
  assert.match(acquireScanSlot('u1').error, /진행 중인 점검/);
  a.release(); a.release();
  const held = Array.from({ length: MAX_SCANS_TOTAL }, (_, i) => acquireScanSlot(`x${i}`));
  assert.match(acquireScanSlot('late').error, /요청이 많습니다/);
  held.forEach((h) => h.release());
  const again = acquireScanSlot('u1');
  assert.ok(again.release);
  again.release();
});

it('OSV offline DB: volume wins over image, DB_DATE drives staleness, empty dirs mean online', async () => {
  const { getOsvDbInfo } = await import('../scanners/externalScanners.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osvdb-'));
  const mk = (name, date, ecos) => {
    const d = path.join(root, name);
    for (const e of ecos) { fs.mkdirSync(path.join(d, 'osv-scalibr', e), { recursive: true }); fs.writeFileSync(path.join(d, 'osv-scalibr', e, 'all.zip'), 'x'); }
    if (date) fs.writeFileSync(path.join(d, 'DB_DATE'), date);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const vol = mk('vol', '2026-12-01', ['npm', 'PyPI']);
  const img = mk('img', '2026-10-01', ['npm']);
  const empty = mk('empty', null, []);
  const now = Date.parse('2026-12-11T00:00:00Z');
  const v = getOsvDbInfo([{ source: 'volume', dir: vol }, { source: 'image', dir: img }], now);
  assert.deepEqual([v.source, v.date, v.ageDays, v.stale, v.ecosystems], ['volume', '2026-12-01', 10, false, ['PyPI', 'npm']]);
  const i = getOsvDbInfo([{ source: 'volume', dir: empty }, { source: 'image', dir: img }], now);
  assert.deepEqual([i.source, i.ageDays, i.stale], ['image', 71, true]);
  assert.equal(getOsvDbInfo([{ source: 'volume', dir: empty }, { source: 'image', dir: path.join(root, 'none') }], now), null);
  fs.rmSync(root, { recursive: true, force: true });
});

it('KISA checklist: 20 design + 49 implementation rows, 30 auto-detectable, verdicts upsert per project', async () => {
  const { KISA_CHECKLIST } = await import('../compliance/kisaWeaknesses.js');
  const design = KISA_CHECKLIST.filter((i) => i.stage === '설계');
  const impl = KISA_CHECKLIST.filter((i) => i.stage === '구현');
  assert.equal(design.length, 20);
  assert.equal(impl.length, 49);
  assert.equal(impl.filter((i) => i.autoDetect).length, 30);
  assert.equal(new Set(KISA_CHECKLIST.map((i) => i.code)).size, 69);
  for (const i of KISA_CHECKLIST) assert.ok(i.description && i.criteria.Y && i.criteria.N && i.criteria['N/A'], i.code);
  assert.deepEqual([design[0].code, design.at(-1).code, impl[0].code, impl.at(-1).code], ['SR1-1', 'SR4-1', 'CR1-1', 'CR7-2']);

  const { SqliteDatabaseAdapter: SqliteAdapter } = await import('../db/sqliteAdapter.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-kisa-'));
  const db = new SqliteAdapter(path.join(dir, 't.db'));
  try {
    db.saveKisaVerdict({ projectId: 'P1', code: 'CR1-1', verdict: 'N', note: 'a', actor: 'u' });
    db.saveKisaVerdict({ projectId: 'P1', code: 'CR1-1', verdict: 'Y', note: 'b', actor: 'u2' });
    db.saveKisaVerdict({ projectId: 'P2', code: 'CR1-1', verdict: 'N/A', note: '', actor: 'u' });
    const p1 = db.getKisaVerdicts('P1');
    assert.equal(Object.keys(p1).length, 1);
    assert.equal(p1['CR1-1'].verdict, 'Y');
    assert.equal(p1['CR1-1'].actor, 'u2');
    assert.equal(db.getKisaVerdicts('P2')['CR1-1'].verdict, 'N/A');
  } finally {
    db.db?.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('mergeSameLine: one finding per file + line + KISA item across engines, higher severity wins', async () => {
  const { mergeSameLine } = await import('../scanners/realCodeScanner.js');
  const base = { scanType: '소스코드 정적 분석', filePath: 'a.js', lineNumber: 'Line 1', history: [], createdAt: 't' };
  const out = mergeSameLine([
    { ...base, id: 'B1', tool: '내장 규칙 (SAST)', severity: '높음', title: 'eval (CWE-94)', cwe: 'CWE-94', kisa: { id: '1-2' } },
    { ...base, id: 'S1', tool: 'Semgrep CE', severity: '중간', title: 'eval-detected', cwe: 'CWE-95', kisa: { id: '1-2' } },
    { ...base, id: 'S2', tool: 'Semgrep CE', severity: '치명적', title: 'sqli', cwe: 'CWE-89', kisa: { id: '1-1' } },
    { ...base, id: 'B2', tool: '내장 규칙 (SAST)', severity: '중간', title: 'sql', cwe: 'CWE-89', kisa: { id: '1-1' }, lineNumber: 'Line 1' },
    { ...base, id: 'X1', scanType: '비밀정보 탐지', tool: 'Gitleaks', severity: '높음', title: 'key' },
  ]);
  assert.equal(out.length, 3);
  const evalF = out.find((f) => f.kisa?.id === '1-2');
  assert.equal(evalF.id, 'B1');
  assert.equal(evalF.severity, '높음');
  assert.deepEqual(evalF.engines, ['내장 규칙 (SAST)', 'Semgrep CE']);
  const sqli = out.find((f) => f.kisa?.id === '1-1');
  assert.equal(sqli.id, 'S2'); // the critical Semgrep finding outranks the built-in one
  assert.deepEqual(sqli.engines, ['Semgrep CE', '내장 규칙 (SAST)']);
  assert.equal(sqli.history.length, 1);
  assert.ok(out.find((f) => f.id === 'X1') && !out.find((f) => f.id === 'X1').engines);
});
