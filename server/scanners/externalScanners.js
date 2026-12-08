import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

/**
 * Optional free/OSS engines that deepen the built-in regex scanner:
 *   - Semgrep CE   : AST + taint (dataflow) SAST, 30+ languages  (pip install semgrep)
 *   - OSV-Scanner  : real CVE/GHSA lookup for lockfiles/manifests (https://github.com/google/osv-scanner)
 * Each engine is used only if its CLI is on PATH; otherwise the built-in rules still run.
 */

const SEMGREP_CONFIG = process.env.SEMGREP_CONFIG || 'p/default';
const ENGINE_TIMEOUT_MS = Number(process.env.EXTERNAL_SCANNER_TIMEOUT_MS) || 120000;
const MAX_BUFFER = 64 * 1024 * 1024;

const availability = new Map();

function isAvailable(cmd) {
  if (!availability.has(cmd)) {
    try {
      execFileSync(cmd, ['--version'], { stdio: 'pipe', timeout: 20000, windowsHide: true });
      availability.set(cmd, true);
    } catch {
      availability.set(cmd, false);
    }
  }
  return availability.get(cmd);
}

export function getExternalEngineStatus() {
  return {
    semgrep: isAvailable('semgrep'),
    osvScanner: isAvailable('osv-scanner'),
  };
}

function findingId(projectId, ...parts) {
  return `FND-EXT-${crypto.createHash('sha1').update([projectId, ...parts].join(':')).digest('hex').slice(0, 8).toUpperCase()}`;
}

function readLine(targetDir, relPath, lineNo) {
  try {
    const lines = fs.readFileSync(path.join(targetDir, relPath), 'utf8').split(/\r?\n/);
    return (lines[lineNo - 1] || '').trim().slice(0, 160);
  } catch {
    return '';
  }
}

const SEMGREP_SEVERITY = { ERROR: '높음', WARNING: '중간', INFO: '낮음' };

export function semgrepSeverity(result) {
  const sev = SEMGREP_SEVERITY[result?.extra?.severity] || '중간';
  const meta = result?.extra?.metadata || {};
  // Promote high-impact, high-confidence ERRORs (e.g. confirmed taint flows) to critical.
  if (sev === '높음' && meta.impact === 'HIGH' && meta.confidence === 'HIGH') return '치명적';
  return sev;
}

export function normalizeSemgrep(json, targetDir, base) {
  const isSecretRule = (id) => /secret|detected-|hardcoded|credential|api-key|token/i.test(id);
  return (json?.results || []).map((r) => {
    const relPath = String(r.path || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const line = r.start?.line || 1;
    const meta = r.extra?.metadata || {};
    const cwe = Array.isArray(meta.cwe) ? meta.cwe[0] : meta.cwe;
    const ruleName = String(r.check_id || 'semgrep-rule').split('.').pop();
    const secret = isSecretRule(r.check_id || '');
    const snippet = readLine(targetDir, relPath, line);
    return {
      ...base,
      id: findingId(base.projectId, relPath, line, r.check_id),
      scanType: secret ? '비밀정보 탐지' : '소스코드 정적 분석',
      tool: 'Semgrep CE',
      title: cwe ? `${ruleName} (${String(cwe).split(':')[0]})` : ruleName,
      description: `${relPath}:${line} — ${r.extra?.message || ''}`.trim(),
      severity: semgrepSeverity(r),
      filePath: relPath,
      lineNumber: `Line ${line}`,
      codeSnippet: secret ? `${snippet.slice(0, 24)}***[MASKED]` : snippet,
      remediationGuide: [
        r.extra?.fix ? `권장 수정: ${r.extra.fix}` : '',
        meta.owasp ? `OWASP: ${[].concat(meta.owasp).join(', ')}` : '',
        meta.references ? `참고: ${[].concat(meta.references).slice(0, 2).join(' , ')}` : '',
      ].filter(Boolean).join('\n') || 'Semgrep 규칙 설명을 참고하여 입력값 검증·안전한 API 사용으로 수정하십시오.',
      history: [{ timestamp: base.createdAt, actor: 'Semgrep CE', action: `규칙 ${r.check_id} 탐지` }],
    };
  });
}

export function cvssToSeverity(score) {
  const s = Number.parseFloat(score);
  if (!Number.isFinite(s)) return '중간';
  if (s >= 9) return '치명적';
  if (s >= 7) return '높음';
  if (s >= 4) return '중간';
  return '낮음';
}

export function normalizeOsv(json, targetDir, base) {
  const out = [];
  for (const result of json?.results || []) {
    const relPath = path.relative(targetDir, result.source?.path || '').replace(/\\/g, '/') || result.source?.path;
    for (const pkg of result.packages || []) {
      const { name, version } = pkg.package || {};
      for (const group of pkg.groups || [{ ids: (pkg.vulnerabilities || []).map((v) => v.id) }]) {
        const vulns = (pkg.vulnerabilities || []).filter((v) => group.ids?.includes(v.id));
        const primary = vulns[0] || { id: group.ids?.[0] };
        const cve = [...(group.aliases || []), ...group.ids].find((id) => id?.startsWith('CVE-')) || primary.id;
        const fixed = vulns
          .flatMap((v) => v.affected || [])
          .flatMap((a) => a.ranges || [])
          .flatMap((r) => r.events || [])
          .map((e) => e.fixed)
          .find(Boolean);
        out.push({
          ...base,
          id: findingId(base.projectId, relPath, name, cve),
          scanType: '의존성 취약점 분석',
          tool: 'OSV-Scanner',
          title: `${cve}: ${name}@${version}`,
          description: `${relPath}의 ${name}@${version}에서 ${primary.summary || '알려진 보안 취약점'}이(가) 확인되었습니다. (${group.ids.join(', ')})`,
          severity: cvssToSeverity(group.max_severity),
          filePath: relPath,
          lineNumber: 'dependencies',
          codeSnippet: `${name}@${version}`,
          remediationGuide: fixed ? `${name}을(를) ${fixed} 이상으로 업그레이드하십시오.` : `${name}의 패치 버전 또는 대체 패키지를 검토하십시오. https://osv.dev/${primary.id}`,
          history: [{ timestamp: base.createdAt, actor: 'OSV-Scanner', action: `OSV DB 대조로 ${primary.id} 탐지` }],
        });
      }
    }
  }
  return out;
}

function runJson(cmd, args, cwd, okExitCodes = [0]) {
  try {
    return JSON.parse(execFileSync(cmd, args, { cwd, stdio: 'pipe', timeout: ENGINE_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true }).toString('utf8'));
  } catch (err) {
    // osv-scanner exits 1 when vulnerabilities are found; stdout still holds valid JSON.
    if (okExitCodes.includes(err?.status) && err.stdout?.length) {
      return JSON.parse(err.stdout.toString('utf8'));
    }
    throw err;
  }
}

/**
 * Run every available external engine on targetDir.
 * Returns { findings, engines: { semgrep: 'ok'|'unavailable'|'error: ...', osvScanner: ... } }.
 */
export function runExternalEngines(targetDir, base, { sast = true, sca = true } = {}) {
  const findings = [];
  const engines = {};

  if (sast && isAvailable('semgrep')) {
    try {
      const json = runJson('semgrep', ['scan', '--config', SEMGREP_CONFIG, '--json', '--metrics=off', '--quiet', '--disable-version-check', '.'], targetDir);
      findings.push(...normalizeSemgrep(json, targetDir, base));
      engines.semgrep = 'ok';
    } catch (err) {
      engines.semgrep = `error: ${String(err?.message || err).split('\n')[0].slice(0, 160)}`;
    }
  } else {
    engines.semgrep = sast ? 'unavailable' : 'skipped';
  }

  if (sca && isAvailable('osv-scanner')) {
    try {
      const json = runJson('osv-scanner', ['scan', 'source', '-r', '--format', 'json', '.'], targetDir, [0, 1]);
      findings.push(...normalizeOsv(json, targetDir, base));
      engines.osvScanner = 'ok';
    } catch (err) {
      // exit 128 = no lockfile/manifest found in the tree: nothing to check, not a failure.
      engines.osvScanner = err?.status === 128 ? 'ok' : `error: ${String(err?.message || err).split('\n')[0].slice(0, 160)}`;
    }
  } else {
    engines.osvScanner = sca ? 'unavailable' : 'skipped';
  }

  return { findings, engines };
}
