import type { UploadScanResult } from '@/services/api';
import { escapeHtml } from '@/lib/exportAuditReport';

export const SEVERITY_ORDER = ['치명적', '높음', '중간', '낮음', '정보'] as const;

const ENGINE_LABELS: Record<string, string> = {
  semgrep: 'Semgrep CE (AST·Taint SAST)',
  osvScanner: 'OSV-Scanner (CVE DB SCA)',
  gitleaks: 'Gitleaks (비밀정보 탐지)',
};

const SEV_STYLE: Record<string, string> = {
  치명적: 'background:#fee2e2;color:#b91c1c',
  높음: 'background:#ffedd5;color:#c2410c',
  중간: 'background:#fef9c3;color:#a16207',
  낮음: 'background:#e0f2fe;color:#0369a1',
  정보: 'background:#f1f5f9;color:#475569',
};

/** Self-contained printable HTML report (browser "Print → Save as PDF" for a PDF copy). */
export type ScanDiff = { added: number; resolved: number; persisting: number };

export function buildUploadScanReportHtml(result: UploadScanResult, author: string, diff?: ScanDiff): string {
  const e = (v: unknown) => escapeHtml(String(v ?? ''));
  const findings = [...result.findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const counts = SEVERITY_ORDER.map((s) => [s, findings.filter((f) => f.severity === s).length] as const);
  const engines = Object.entries(result.metrics?.engines || {});
  // Scan time, not report time: history reports are regenerated later.
  const now = result.run?.startedAt || new Date().toISOString().replace('T', ' ').slice(0, 19);
  const kisaRows = Object.values(
    findings.reduce<Record<string, { id: string; category: string; name: string; n: number; worst: string }>>((m, f) => {
      if (!f.kisa) return m;
      const r = (m[f.kisa.id] ||= { ...f.kisa, n: 0, worst: f.severity });
      r.n += 1;
      if (SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(r.worst as any)) r.worst = f.severity;
      return m;
    }, {}),
  ).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const unmapped = findings.filter((f) => !f.kisa).length;
  const verdict = counts[0][1] + counts[1][1] > 0 ? '조치 필요' : findings.length > 0 ? '검토 권고' : '양호';

  const rows = findings
    .map(
      (f, i) => `<tr>
  <td>${i + 1}</td>
  <td><span class="sev" style="${SEV_STYLE[f.severity] || ''}">${e(f.severity)}</span></td>
  <td>${e(f.scanType)}<br><small>${e(f.tool)}</small></td>
  <td><b>${e(f.title)}</b><div class="loc">${e(f.filePath)} · ${e(f.lineNumber)}</div>
    <div class="loc">${f.kisa ? `KISA ${e(f.kisa.id)} ${e(f.kisa.name)}` : 'KISA 해당 항목 없음'}${f.cwe ? ` · ${e(f.cwe)}` : ''}</div>
    ${f.codeSnippet ? `<pre>${e(f.codeSnippet)}</pre>` : ''}
    <div class="desc">${e(f.description)}</div></td>
  <td class="fix">${e(f.remediationGuide).replace(/\n/g, '<br>')}</td>
</tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="UTF-8">
<title>소스코드 보안 취약점 진단 보고서 - ${e(result.projectName)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; color:#1e293b; font-size:12px; margin:0; padding:24px; }
  h1 { font-size:20px; margin:0 0 4px; } h2 { font-size:14px; margin:24px 0 8px; border-left:3px solid #0f172a; padding-left:8px; }
  .meta { display:grid; grid-template-columns:repeat(2,1fr); gap:4px 24px; border:1px solid #e2e8f0; padding:12px; border-radius:6px; }
  .meta b { display:inline-block; width:110px; color:#64748b; font-weight:600; }
  .cards { display:flex; gap:8px; } .card { flex:1; border:1px solid #e2e8f0; border-radius:6px; padding:10px; text-align:center; }
  .card div { font-size:20px; font-weight:800; }
  table { width:100%; border-collapse:collapse; } th, td { border:1px solid #e2e8f0; padding:6px 8px; vertical-align:top; text-align:left; }
  th { background:#f8fafc; font-size:11px; } tr { page-break-inside:avoid; }
  .sev { padding:2px 6px; border-radius:4px; font-weight:700; font-size:11px; white-space:nowrap; }
  .loc { font-family:monospace; color:#64748b; font-size:11px; margin:2px 0; }
  pre { background:#f8fafc; border:1px solid #e2e8f0; padding:4px 6px; margin:4px 0; white-space:pre-wrap; word-break:break-all; font-size:11px; }
  .desc { color:#475569; white-space:pre-line; } .fix { width:28%; color:#065f46; }
  .print { position:fixed; top:16px; right:16px; } @media print { .print { display:none; } }
</style></head><body>
<button class="print" onclick="window.print()">인쇄 / PDF 저장</button>
<h1>소스코드 보안 취약점 진단 보고서</h1>
<div style="color:#64748b;margin-bottom:16px">SecureFlow 소스코드 업로드 점검 · ${e(result.run?.id)}</div>
<div class="meta">
  <div><b>대상</b>${e(result.projectName)}</div><div><b>진단 일시</b>${e(now)}</div>
  <div><b>진단자</b>${e(author)}</div><div><b>종합 판정</b>${e(verdict)}</div>
  <div><b>점검 파일</b>${e(result.filesWritten)}개 (제외 ${e(result.skipped.length)}개)</div>
  <div><b>소요 시간</b>${e(result.metrics?.executionDurationMs ?? '-')}ms</div>
  ${diff ? `<div><b>직전 회차 대비</b>신규 ${diff.added} · 해결 ${diff.resolved} · 유지 ${diff.persisting}</div>` : ''}
</div>
<h2>심각도별 요약 (총 ${findings.length}건)</h2>
<div class="cards">${counts.map(([s, n]) => `<div class="card" style="${SEV_STYLE[s]}">${e(s)}<div>${n}</div></div>`).join('')}</div>
<h2>행안부·KISA 소프트웨어 보안약점 기준 (구현단계 49개 항목)</h2>
${kisaRows.length ? `<table><thead><tr><th>항목</th><th>분류</th><th>보안약점</th><th>건수</th><th>최고 심각도</th></tr></thead><tbody>${kisaRows
    .map((r) => `<tr><td>${e(r.id)}</td><td>${e(r.category)}</td><td>${e(r.name)}</td><td>${r.n}</td><td><span class="sev" style="${SEV_STYLE[r.worst] || ''}">${e(r.worst)}</span></td></tr>`)
    .join('')}</tbody></table>` : '<p>49개 항목에 해당하는 결함이 없습니다.</p>'}
<p style="color:#64748b;font-size:11px">49개 항목 중 ${kisaRows.length}개 항목 해당 · 항목 외 결함 ${unmapped}건(의존성 취약점·설정 오류 등은 구현단계 49개 항목에 포함되지 않음). 기준: 소프트웨어 보안약점 진단가이드(2021), CWE 기준 자동 매핑.</p>
<h2>진단 엔진</h2>
<div>내장 규칙 엔진(SAST·Secret·SCA·IaC) 사용${engines
    .map(([k, v]) => ` · ${e(ENGINE_LABELS[k] || k)}: ${v === 'ok' ? '사용' : v === 'unavailable' ? '미설치' : v === 'no-lockfile' ? '잠금 파일 없음(내장 SCA로 대체)' : e(v)}`)
    .join('')}</div>
<h2>상세 결함 목록</h2>
${findings.length ? `<table><thead><tr><th>#</th><th>심각도</th><th>유형/도구</th><th>결함 내용</th><th>조치 방안</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>탐지된 결함이 없습니다.</p>'}
<p style="color:#94a3b8;margin-top:24px;font-size:11px">본 보고서는 자동화 도구 결과이며 오탐이 포함될 수 있습니다. 조치 전 담당자 검토를 권장합니다.</p>
</body></html>`;
}

export function openUploadScanReport(result: UploadScanResult, author: string, diff?: ScanDiff) {
  const blob = new Blob([buildUploadScanReportHtml(result, author, diff)], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function downloadUploadScanReport(result: UploadScanResult, author: string, diff?: ScanDiff) {
  const blob = new Blob([buildUploadScanReportHtml(result, author, diff)], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const day = String(result.run?.startedAt || new Date().toISOString()).slice(0, 10);
  a.download = `보안취약점진단보고서_${result.projectName}_${day}_${result.run?.id || ''}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
