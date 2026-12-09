import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

/**
 * Optional free/OSS engines that deepen the built-in regex scanner:
 *   - Semgrep CE   : AST + taint (dataflow) SAST, 30+ languages  (pip install semgrep)
 *   - OSV-Scanner  : real CVE/GHSA lookup for lockfiles/manifests (https://github.com/google/osv-scanner)
 *   - Gitleaks     : 150+ secret/credential detectors          (https://github.com/gitleaks/gitleaks)
 * Each engine is used only if its CLI is on PATH; otherwise the built-in rules still run.
 */

// Comma-separated Semgrep registry packs (or local rule paths for offline use).
const SEMGREP_CONFIGS = (process.env.SEMGREP_CONFIG || 'p/default,p/owasp-top-ten,p/cwe-top-25')
  .split(',').map((s) => s.trim()).filter(Boolean);
const ENGINE_TIMEOUT_MS = Number(process.env.EXTERNAL_SCANNER_TIMEOUT_MS) || 120000;
const MAX_BUFFER = 64 * 1024 * 1024;

const VERSION_ARGS = { gitleaks: ['version'] };
const availability = new Map();

function isAvailable(cmd) {
  if (!availability.has(cmd)) {
    try {
      execFileSync(cmd, VERSION_ARGS[cmd] || ['--version'], { stdio: 'pipe', timeout: 20000, windowsHide: true });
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
    gitleaks: isAvailable('gitleaks'),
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

const toRel = (targetDir, p) => {
  const s = String(p || '');
  return (path.isAbsolute(s) ? path.relative(targetDir, s) : s).replace(/\\/g, '/').replace(/^\.\//, '');
};

const SEVERITY_RANK = { 치명적: 4, 높음: 3, 중간: 2, 낮음: 1, 정보: 0 };

// ---------------------------------------------------------------- Semgrep

const SEMGREP_SEVERITY = { ERROR: '높음', WARNING: '중간', INFO: '낮음' };

export function semgrepSeverity(result) {
  const sev = SEMGREP_SEVERITY[result?.extra?.severity] || '중간';
  const meta = result?.extra?.metadata || {};
  // Promote high-impact, high-confidence ERRORs (e.g. confirmed taint flows) to critical.
  if (sev === '높음' && meta.impact === 'HIGH' && meta.confidence === 'HIGH') return '치명적';
  return sev;
}

/**
 * Several packs often flag the same line for the same weakness with different rule ids.
 * Collapse results that share file + line + CWE into one finding (highest severity wins).
 */
export function normalizeSemgrep(json, targetDir, base) {
  const isSecretRule = (id) => /secret|detected-|hardcoded|credential|api-key|token/i.test(id);
  const groups = new Map();
  for (const r of json?.results || []) {
    const relPath = toRel(targetDir, r.path);
    const line = r.start?.line || 1;
    const meta = r.extra?.metadata || {};
    const cwe = String((Array.isArray(meta.cwe) ? meta.cwe[0] : meta.cwe) || '').split(':')[0];
    const key = `${relPath}:${line}:${cwe || r.check_id}`;
    const g = groups.get(key);
    if (!g) groups.set(key, { r, relPath, line, meta, cwe, ruleIds: [r.check_id] });
    else {
      g.ruleIds.push(r.check_id);
      if (SEVERITY_RANK[semgrepSeverity(r)] > SEVERITY_RANK[semgrepSeverity(g.r)]) Object.assign(g, { r, meta });
    }
  }

  return [...groups.values()].map(({ r, relPath, line, meta, cwe, ruleIds }) => {
    const ruleName = String(r.check_id || 'semgrep-rule').split('.').pop();
    const secret = isSecretRule(r.check_id || '');
    const snippet = readLine(targetDir, relPath, line);
    const owasp = meta.owasp ? [].concat(meta.owasp) : [];
    return {
      ...base,
      id: findingId(base.projectId, relPath, line, cwe || r.check_id),
      scanType: secret ? '비밀정보 탐지' : '소스코드 정적 분석',
      tool: 'Semgrep CE',
      title: cwe ? `${ruleName} (${cwe})` : ruleName,
      description: `${relPath}:${line} — ${r.extra?.message || ''}`.trim(),
      severity: semgrepSeverity(r),
      filePath: relPath,
      lineNumber: `Line ${line}`,
      codeSnippet: secret ? `${snippet.slice(0, 24)}***[MASKED]` : snippet,
      cwe: cwe || undefined,
      owasp: owasp.length ? owasp : undefined,
      remediationGuide: [
        r.extra?.fix ? `권장 수정: ${r.extra.fix}` : '',
        owasp.length ? `OWASP: ${owasp.join(', ')}` : '',
        meta.references ? `참고: ${[].concat(meta.references).slice(0, 2).join(' , ')}` : '',
        ruleIds.length > 1 ? `동일 위치 탐지 규칙 ${ruleIds.length}개: ${ruleIds.map((id) => id.split('.').pop()).join(', ')}` : '',
      ].filter(Boolean).join('\n') || 'Semgrep 규칙 설명을 참고하여 입력값 검증·안전한 API 사용으로 수정하십시오.',
      history: [{ timestamp: base.createdAt, actor: 'Semgrep CE', action: `규칙 ${ruleIds.join(', ')} 탐지` }],
    };
  });
}

// ---------------------------------------------------------------- OSV-Scanner

export function cvssToSeverity(score) {
  const s = Number.parseFloat(score);
  if (!Number.isFinite(s)) return '중간';
  if (s >= 9) return '치명적';
  if (s >= 7) return '높음';
  if (s >= 4) return '중간';
  return '낮음';
}

/** Compare dotted versions numerically (1.10.0 > 1.9.2); non-numeric parts compare as 0. */
export function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).split(/[.+-]/).map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** One finding per vulnerable package@version (not per CVE): worst severity, one upgrade target. */
export function normalizeOsv(json, targetDir, base) {
  const out = [];
  for (const result of json?.results || []) {
    const relPath = toRel(targetDir, result.source?.path);
    for (const pkg of result.packages || []) {
      const { name, version, ecosystem } = pkg.package || {};
      const vulns = pkg.vulnerabilities || [];
      const groups = pkg.groups?.length ? pkg.groups : vulns.map((v) => ({ ids: [v.id], aliases: v.aliases || [] }));
      if (!groups.length) continue;

      const entries = groups.map((g) => {
        const vs = vulns.filter((v) => g.ids?.includes(v.id));
        const ids = [...(g.aliases || []), ...(g.ids || [])];
        return {
          label: ids.find((id) => id?.startsWith('CVE-')) || g.ids?.[0],
          severity: cvssToSeverity(g.max_severity),
          summary: vs[0]?.summary || '',
          fixed: vs.flatMap((v) => v.affected || []).flatMap((a) => a.ranges || []).flatMap((r) => r.events || []).map((e) => e.fixed).filter(Boolean),
        };
      }).sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);

      const worst = entries[0].severity;
      // The highest "fixed" version across all advisories clears every one of them.
      const target = entries.flatMap((e) => e.fixed).sort(compareVersions).pop();
      const bySev = Object.entries(entries.reduce((m, e) => ({ ...m, [e.severity]: (m[e.severity] || 0) + 1 }), {}))
        .sort((a, b) => SEVERITY_RANK[b[0]] - SEVERITY_RANK[a[0]])
        .map(([s, n]) => `${s} ${n}`).join(', ');

      out.push({
        ...base,
        id: findingId(base.projectId, relPath, name, version),
        scanType: '의존성 취약점 분석',
        tool: 'OSV-Scanner',
        title: `${name}@${version}: 알려진 취약점 ${entries.length}건 (${bySev})`,
        description: `${relPath}의 ${ecosystem ? `${ecosystem} ` : ''}패키지 ${name}@${version}에서 취약점 ${entries.length}건이 확인되었습니다.\n`
          + entries.map((e) => `- [${e.severity}] ${e.label}${e.summary ? `: ${e.summary}` : ''}`).join('\n'),
        severity: worst,
        filePath: relPath,
        lineNumber: 'dependencies',
        codeSnippet: `${name}@${version}`,
        cwe: 'CWE-1395',
        remediationGuide: target
          ? `${name}을(를) ${target} 이상으로 업그레이드하면 확인된 ${entries.length}건이 모두 해소됩니다.`
          : `${name}의 패치 버전이 공개되지 않았습니다. 대체 패키지 또는 완화 조치를 검토하십시오. https://osv.dev/list?q=${encodeURIComponent(name)}`,
        history: [{ timestamp: base.createdAt, actor: 'OSV-Scanner', action: `OSV DB 대조로 ${entries.map((e) => e.label).join(', ')} 탐지` }],
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Gitleaks

/** Gitleaks runs with --redact, so Secret/Match never carry the real value. */
export function normalizeGitleaks(json, targetDir, base) {
  return (Array.isArray(json) ? json : []).map((l) => {
    const relPath = toRel(targetDir, l.File);
    const line = l.StartLine || 1;
    return {
      ...base,
      id: findingId(base.projectId, relPath, line, l.RuleID),
      scanType: '비밀정보 탐지',
      tool: 'Gitleaks',
      title: `하드코딩된 비밀정보: ${l.RuleID} (CWE-798)`,
      description: `${relPath}:${line}에서 ${l.RuleID} 규칙에 해당하는 비밀정보가 탐지되었습니다.${l.Entropy ? ` (엔트로피 ${Number(l.Entropy).toFixed(2)})` : ''}${l.Description ? `
${l.Description}` : ''}`,
      severity: '치명적',
      filePath: relPath,
      lineNumber: `Line ${line}`,
      codeSnippet: String(l.Match || '').slice(0, 120),
      cwe: 'CWE-798',
      remediationGuide: '해당 키/토큰을 즉시 폐기(Revoke)·재발급하고, 소스코드 대신 KMS/Vault 또는 환경변수에서 주입하십시오. 저장소 이력에서도 제거해야 합니다.',
      history: [{ timestamp: base.createdAt, actor: 'Gitleaks', action: `규칙 ${l.RuleID} 탐지` }],
    };
  });
}

// ---------------------------------------------------------------- runner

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

const errText = (err) => `error: ${String(err?.message || err).split('\n')[0].slice(0, 160)}`;

/**
 * Run every available external engine on targetDir.
 * Returns { findings, engines: { semgrep|osvScanner|gitleaks: 'ok'|'unavailable'|'skipped'|'no-lockfile'|'error: ...' } }.
 * onProgress({ stage, status: 'running'|'done'|'skipped'|'error', count?, detail? }) is called around each engine.
 */
export function runExternalEngines(targetDir, base, { sast = true, sca = true, secret = true } = {}, onProgress = () => {}) {
  const findings = [];
  const engines = {};
  let before = 0;
  const start = (stage) => { before = findings.length; onProgress({ stage, status: 'running' }); };
  const finish = (stage, state) => onProgress({
    stage,
    status: state === 'ok' ? 'done' : ['unavailable', 'skipped', 'no-lockfile'].includes(state) ? 'skipped' : 'error',
    count: state === 'ok' ? findings.length - before : 0,
    detail: state,
  });

  if (sast && isAvailable('semgrep')) {
    start('semgrep');
    try {
      const args = ['scan', ...SEMGREP_CONFIGS.flatMap((c) => ['--config', c]), '--json', '--metrics=off', '--quiet', '--disable-version-check', '.'];
      findings.push(...normalizeSemgrep(runJson('semgrep', args, targetDir), targetDir, base));
      engines.semgrep = 'ok';
    } catch (err) {
      engines.semgrep = errText(err);
    }
  } else {
    engines.semgrep = sast ? 'unavailable' : 'skipped';
  }
  finish('semgrep', engines.semgrep);

  if (sca && isAvailable('osv-scanner')) {
    start('osv');
    try {
      const json = runJson('osv-scanner', ['scan', 'source', '-r', '--format', 'json', '.'], targetDir, [0, 1]);
      findings.push(...normalizeOsv(json, targetDir, base));
      engines.osvScanner = 'ok';
    } catch (err) {
      // exit 128 = no lockfile in the tree (e.g. bare package.json). Not a failure, but OSV checked nothing,
      // so it must not replace the built-in SCA findings.
      engines.osvScanner = err?.status === 128 ? 'no-lockfile' : errText(err);
    }
  } else {
    engines.osvScanner = sca ? 'unavailable' : 'skipped';
  }
  finish('osv', engines.osvScanner);

  if (secret && isAvailable('gitleaks')) {
    start('gitleaks');
    // Report goes to a temp file outside the scanned tree so it is never scanned itself.
    const reportPath = path.join(os.tmpdir(), `gitleaks-${crypto.randomBytes(6).toString('hex')}.json`);
    try {
      execFileSync('gitleaks', ['dir', '.', '--redact', '--no-banner', '--exit-code', '0', '--report-format', 'json', '--report-path', reportPath], {
        cwd: targetDir, stdio: 'pipe', timeout: ENGINE_TIMEOUT_MS, maxBuffer: MAX_BUFFER, windowsHide: true,
      });
      findings.push(...normalizeGitleaks(JSON.parse(fs.readFileSync(reportPath, 'utf8') || '[]'), targetDir, base));
      engines.gitleaks = 'ok';
      // Semgrep's secret rules often hit the same lines; keep the Gitleaks finding.
      const leakLines = new Set(findings.filter((f) => f.tool === 'Gitleaks').map((f) => `${f.filePath}:${f.lineNumber}`));
      for (let i = findings.length - 1; i >= 0; i--) {
        const f = findings[i];
        if (f.tool === 'Semgrep CE' && f.scanType === '비밀정보 탐지' && leakLines.has(`${f.filePath}:${f.lineNumber}`)) findings.splice(i, 1);
      }
    } catch (err) {
      engines.gitleaks = errText(err);
    } finally {
      fs.rmSync(reportPath, { force: true });
    }
  } else {
    engines.gitleaks = secret ? 'unavailable' : 'skipped';
  }
  finish('gitleaks', engines.gitleaks);

  return { findings, engines };
}
