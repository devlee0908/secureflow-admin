import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeJoin, stageUploadedFiles } from '../scanners/uploadScan.js';
import { normalizeSemgrep, normalizeOsv, cvssToSeverity } from '../scanners/externalScanners.js';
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

it('normalizes Semgrep and OSV-Scanner JSON into findings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-ext-'));
  try {
    fs.writeFileSync(path.join(dir, 'app.py'), 'import os\nos.system(cmd)\n');
    const base = { projectId: 'P', createdAt: 'now' };
    const [sg] = normalizeSemgrep({
      results: [{
        check_id: 'python.lang.security.audit.dangerous-system-call',
        path: 'app.py',
        start: { line: 2 },
        extra: { message: 'Command injection', severity: 'ERROR', metadata: { cwe: ['CWE-78: OS Command Injection'], impact: 'HIGH', confidence: 'HIGH' } },
      }],
    }, dir, base);
    assert.equal(sg.severity, '치명적');
    assert.equal(sg.codeSnippet, 'os.system(cmd)');
    assert.equal(sg.title, 'dangerous-system-call (CWE-78)');

    const [osv] = normalizeOsv({
      results: [{
        source: { path: path.join(dir, 'package-lock.json') },
        packages: [{
          package: { name: 'lodash', version: '4.17.15' },
          vulnerabilities: [{ id: 'GHSA-35jh', summary: 'Command Injection', affected: [{ ranges: [{ events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }] }],
          groups: [{ ids: ['GHSA-35jh'], aliases: ['CVE-2021-23337'], max_severity: '7.2' }],
        }],
      }],
    }, dir, base);
    assert.equal(osv.title, 'CVE-2021-23337: lodash@4.17.15');
    assert.equal(osv.severity, '높음');
    assert.equal(osv.filePath, 'package-lock.json');
    assert.match(osv.remediationGuide, /4\.17\.21/);
    assert.equal(cvssToSeverity('9.8'), '치명적');
    assert.equal(cvssToSeverity(''), '중간');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
