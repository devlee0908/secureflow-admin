import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeJoin, stageUploadedFiles } from '../scanners/uploadScan.js';
import { normalizeSemgrep, normalizeOsv, normalizeGitleaks, cvssToSeverity, compareVersions } from '../scanners/externalScanners.js';
import { scanDirectory } from '../scanners/realCodeScanner.js';

it('safeJoin rejects traversal, absolute and drive paths', () => {
  const root = os.tmpdir();
  for (const bad of ['../x.js', 'a/../../x', '/etc/passwd', 'C:/Windows/x', 'C:x', 'a//b', 'a\0b', '', null]) {
    assert.equal(safeJoin(root, bad), null, `should reject ${bad}`);
  }
  assert.equal(safeJoin(root, 'src\\app.js'), path.resolve(root, 'src', 'app.js'));
});

it('stageUploadedFiles writes valid files, skips unsafe/duplicate ones, and scans them', () => {
  const staged = stageUploadedFiles([
    { path: 'proj/src/db.ts', content: 'const r = await db.query(`SELECT * FROM t WHERE id = ${id}`);\n' },
    { path: 'proj/src/db.ts', content: 'dup' },
    { path: '../escape.js', content: 'x' },
    { path: 'proj/server/db/repo.js', content: 'eval(input);\n' },
  ]);
  try {
    assert.equal(staged.written, 2);
    assert.equal(staged.skipped.length, 2);
    assert.ok(!fs.existsSync(path.join(path.dirname(staged.dir), 'escape.js')));
    const res = scanDirectory({ targetDir: staged.dir, externalEngines: false });
    const ids = res.findings.map((f) => f.title);
    assert.ok(ids.some((t) => t.includes('CWE-89')), 'SQL injection found');
    // server/db/ is only excluded when scanning SecureFlow itself, not uploaded projects
    assert.ok(ids.some((t) => t.includes('CWE-94')), 'eval in uploaded server/db/ found');
  } finally {
    staged.cleanup();
  }
  assert.ok(!fs.existsSync(staged.dir));
  assert.throws(() => stageUploadedFiles([]), /업로드된 파일이 없습니다/);
});

it('normalizes Semgrep, OSV-Scanner and Gitleaks JSON into findings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ext-'));
  try {
    fs.writeFileSync(path.join(dir, 'app.py'), 'import os\nos.system(cmd)\n');
    const base = { projectId: 'P', createdAt: 'now' };
    const sgAll = normalizeSemgrep({
      results: [{
        check_id: 'python.lang.security.audit.dangerous-system-call',
        path: 'app.py',
        start: { line: 2 },
        extra: { message: 'Command injection', severity: 'ERROR', metadata: { cwe: ['CWE-78: OS Command Injection'], impact: 'HIGH', confidence: 'HIGH' } },
      }, {
        // same file+line+CWE from another pack -> merged into the first finding
        check_id: 'python.lang.security.audit.subprocess-shell-true',
        path: 'app.py',
        start: { line: 2 },
        extra: { message: 'shell=True', severity: 'WARNING', metadata: { cwe: ['CWE-78: OS Command Injection'] } },
      }],
    }, dir, base);
    assert.equal(sgAll.length, 1);
    const [sg] = sgAll;
    assert.match(sg.remediationGuide, /동일 위치 탐지 규칙 2개/);
    assert.equal(sg.severity, '치명적');
    assert.equal(sg.codeSnippet, 'os.system(cmd)');
    assert.equal(sg.title, '운영체제 명령어 삽입 (CWE-78) · dangerous-system-call');

    const [osv] = normalizeOsv({
      results: [{
        source: { path: path.join(dir, 'package-lock.json') },
        packages: [{
          package: { name: 'lodash', version: '4.17.15' },
          vulnerabilities: [
            { id: 'GHSA-35jh', summary: 'Command Injection', affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }] },
            { id: 'GHSA-p6mc', summary: 'Prototype Pollution', affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.19' }] }] }] },
          ],
          groups: [
            { ids: ['GHSA-35jh'], aliases: ['CVE-2021-23337'], max_severity: '7.2' },
            { ids: ['GHSA-p6mc'], aliases: ['CVE-2020-8203'], max_severity: '5.3' },
          ],
        }],
      }],
    }, dir, base);
    // one finding per package@version: worst severity, highest fixed version
    assert.equal(osv.title, 'lodash@4.17.15: 알려진 취약점 2건 (높음 1, 중간 1)');
    assert.equal(osv.severity, '높음');
    assert.equal(osv.filePath, 'package-lock.json');
    assert.match(osv.description, /CVE-2021-23337/);
    assert.match(osv.description, /CVE-2020-8203/);
    assert.match(osv.remediationGuide, /4\.17\.21 이상/);
    assert.ok(compareVersions('1.10.0', '1.9.2') > 0);

    const [gl] = normalizeGitleaks([{ RuleID: 'aws-access-token', Description: 'AWS Access Key', File: path.join(dir, 'cfg.js'), StartLine: 3, Match: 'key = "REDACTED"', Entropy: 3.9 }], dir, base);
    assert.equal(gl.filePath, 'cfg.js');
    assert.equal(gl.severity, '치명적');
    assert.equal(gl.cwe, 'CWE-798');
    assert.equal(cvssToSeverity('9.8'), '치명적');
    assert.equal(cvssToSeverity(''), '중간');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('maps findings to the 49 KISA implementation-stage weaknesses by CWE', async () => {
  const { KISA_WEAKNESSES, kisaForCwe, withKisa } = await import('../compliance/kisaWeaknesses.js');
  assert.equal(KISA_WEAKNESSES.length, 49);
  const perCategory = KISA_WEAKNESSES.reduce((m, w) => ({ ...m, [w.category]: (m[w.category] || 0) + 1 }), {});
  assert.deepEqual(Object.values(perCategory), [17, 16, 2, 3, 5, 4, 2]);
  assert.equal(kisaForCwe('CWE-89').id, '1-1');
  assert.equal(kisaForCwe('CWE-78: OS Command Injection').name, '운영체제 명령어 삽입');
  assert.equal(kisaForCwe('CWE-798').name, '하드코드된 중요정보');
  assert.equal(kisaForCwe('CWE-918').name, '서버사이드 요청 위조');
  assert.equal(kisaForCwe('CWE-1395'), null);
  // built-in findings carry the CWE only in the title
  const f = withKisa({ title: 'SQL Injection 취약점 패턴 탐지 (CWE-89)' });
  assert.equal(f.cwe, 'CWE-89');
  assert.equal(f.kisa.name, 'SQL 삽입');
  assert.equal(withKisa({ title: 'CKV_DOCKER_3: Dockerfile USER 미지정' }).kisa, null);
});

it('summarizeUploadScan counts severities and diffs against the previous run by finding id', async () => {
  const { summarizeUploadScan } = await import('../scanners/uploadScan.js');
  const prev = [{ id: 'a', severity: '높음' }, { id: 'b', severity: '중간' }];
  const cur = [{ id: 'b', severity: '중간' }, { id: 'c', severity: '치명적' }, { id: 'd', severity: '중간' }];
  assert.deepEqual(summarizeUploadScan(cur, prev, 7), {
    total: 3,
    counts: { 중간: 2, 치명적: 1 },
    filesScanned: 7,
    diff: { added: 2, resolved: 1, persisting: 1 },
  });
  assert.equal(summarizeUploadScan(cur).diff, undefined);
});

it('sqlite upload snapshots round-trip and list newest first per project', async () => {
  const { SqliteDatabaseAdapter } = await import('../db/sqliteAdapter.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-snap-'));
  const db = new SqliteDatabaseAdapter(path.join(dir, 't.db'));
  try {
    const mk = (runId, projectId, createdAt) => ({
      runId, projectId, projectName: projectId, actor: 'tester', createdAt,
      summary: { total: 1, counts: { 높음: 1 }, filesScanned: 1 },
      payload: { projectName: projectId, findings: [{ id: runId, severity: '높음', kisa: { id: '1-1' } }] },
    });
    db.saveUploadSnapshot(mk('R1', 'P1', '2026-12-01T00:00:00Z'));
    db.saveUploadSnapshot(mk('R2', 'P1', '2026-12-02T00:00:00Z'));
    db.saveUploadSnapshot(mk('R3', 'P2', '2026-12-03T00:00:00Z'));
    assert.deepEqual(db.listUploadSnapshots('P1').map((s) => s.runId), ['R2', 'R1']);
    assert.equal(db.listUploadSnapshots().length, 3);
    assert.equal(db.listUploadSnapshots()[0].payload, undefined);
    assert.equal(db.getUploadSnapshot('R1').payload.findings[0].kisa.id, '1-1');
    assert.equal(db.getUploadSnapshot('nope'), null);
    assert.throws(() => db.saveUploadSnapshot(mk('R1', 'P1', '2026-12-04T00:00:00Z')), /UNIQUE|PRIMARY/);
  } finally {
    db.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('scanDirectory reports progress for the built-in engine and every external engine stage', () => {
  const staged = stageUploadedFiles([{ path: 'p/a.js', content: 'eval(req.body.x);\n' }]);
  try {
    const events = [];
    scanDirectory({ targetDir: staged.dir, scanTypes: ['소스코드 정적 분석'], onProgress: (e) => events.push(e) });
    assert.deepEqual(events.slice(0, 2).map((e) => [e.stage, e.status]), [['builtin', 'running'], ['builtin', 'done']]);
    const last = Object.fromEntries(events.map((e) => [e.stage, e.status]));
    assert.deepEqual(Object.keys(last).sort(), ['builtin', 'gitleaks', 'osv', 'semgrep', 'trivy']);
    assert.equal(last.osv, 'skipped'); // SCA not selected
    assert.equal(last.gitleaks, 'skipped'); // secret scan not selected
  } finally {
    staged.cleanup();
  }
});
