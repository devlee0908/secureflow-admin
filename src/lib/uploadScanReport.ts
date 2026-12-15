import type { UploadScanResult, OsvDbInfo, KisaChecklist, KisaChecklistItem } from '@/services/api';
import { escapeHtml } from '@/lib/exportAuditReport';
import { EXCLUDE_CATEGORIES, TEST_POLICY, totalExcluded } from '@/lib/scanScope';

export const SEVERITY_ORDER = ['치명적', '높음', '중간', '낮음', '정보'] as const;

const ENGINE_LABELS: Record<string, string> = {
  semgrep: 'Semgrep CE (AST·Taint SAST)',
  osvScanner: 'OSV-Scanner (CVE DB SCA)',
  gitleaks: 'Gitleaks (비밀정보 탐지)',
  trivy: 'Trivy (IaC 설정 오류)',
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

/** Analyst decisions that take a finding out of the counts and the verdict (it stays listed, marked). */
export const SET_ASIDE_STATUSES = new Set(['오탐', '예외 승인']);

/** Current triage status (from 취약점·결함 관리) wins over the status stored at scan time. */
export type StatusById = Map<string, string>;
export const statusOf = (f: { id: string; status?: string }, statusById?: StatusById) => statusById?.get(f.id) || f.status || '신규';

/**
 * What the scan itself says about a checklist item. Only "탐지" is a machine verdict (suggests N);
 * "이상 없음" and "자동 점검 불가" never imply Y: a person decides Y/N/N/A.
 */
export type KisaAuto = { n: number; label: string; tone: 'bad' | 'ok' | 'manual' | 'design' };
export function kisaAutoStatus(item: KisaChecklistItem, open: { kisa?: { id: string } | null }[]): KisaAuto {
  if (item.stage === '설계') return { n: 0, label: '설계 검토 항목', tone: 'design' };
  const n = open.filter((f) => f.kisa?.id === item.id).length;
  if (n) return { n, label: `탐지 ${n}건`, tone: 'bad' };
  return item.autoDetect ? { n, label: '자동 점검 이상 없음', tone: 'ok' } : { n, label: '자동 점검 불가', tone: 'manual' };
}
/** A Y verdict on an item this scan found something for: the person should look again. */
export const kisaConflict = (auto: KisaAuto, verdict?: string) => auto.tone === 'bad' && verdict === 'Y';

export function kisaTally(checklist: KisaChecklist) {
  const t = { Y: 0, N: 0, 'N/A': 0, none: 0 };
  for (const i of checklist.items) {
    const v = checklist.verdicts[i.code]?.verdict;
    if (v === 'Y' || v === 'N' || v === 'N/A') t[v] += 1; else t.none += 1;
  }
  return t;
}

/** States which vulnerability DB the dependency check used, so "no CVE found" is read against its date. */
function osvDbLine(db: OsvDbInfo | null | undefined, osv: string | undefined, e: (v: unknown) => string) {
  if (osv !== 'ok') return '';
  if (!db) return '<div style="margin-top:4px;color:#64748b">의존성 취약점 DB: osv.dev 온라인 조회 (점검 시점 최신)</div>';
  const src = db.source === 'volume' ? '반입 DB' : '이미지 내장 DB';
  const warn = db.stale ? ` <b style="color:#b91c1c">· 기준일 후 ${e(db.ageDays)}일 경과: 이후 공개된 취약점은 반영되지 않았습니다</b>` : '';
  return `<div style="margin-top:4px;color:#64748b">의존성 취약점 DB: 오프라인 ${src} · 기준일 ${e(db.date)}${warn}</div>`;
}

export function buildUploadScanReportHtml(result: UploadScanResult, author: string, diff?: ScanDiff, statusById?: StatusById, checklist?: KisaChecklist | null): string {
  const e = (v: unknown) => escapeHtml(String(v ?? ''));
  const findings = [...result.findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const open = findings.filter((f) => !SET_ASIDE_STATUSES.has(statusOf(f, statusById)));
  const setAside = findings.length - open.length;
  const counts = SEVERITY_ORDER.map((s) => [s, open.filter((f) => f.severity === s).length] as const);
  const engines = Object.entries(result.metrics?.engines || {});
  // Scan time, not report time: history reports are regenerated later.
  const now = result.run?.startedAt || new Date().toISOString().replace('T', ' ').slice(0, 19);
  const kisaRows = Object.values(
    open.reduce<Record<string, { id: string; category: string; name: string; n: number; worst: string }>>((m, f) => {
      if (!f.kisa) return m;
      const r = (m[f.kisa.id] ||= { ...f.kisa, n: 0, worst: f.severity });
      r.n += 1;
      if (SEVERITY_ORDER.indexOf(f.severity) < SEVERITY_ORDER.indexOf(r.worst as any)) r.worst = f.severity;
      return m;
    }, {}),
  ).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const scope = result.scope;
  const scopeRows = scope
    ? [
        ...EXCLUDE_CATEGORIES.filter((c) => scope.excluded[c.id]).map((c) => [c.label, `${scope.excluded[c.id]}개`, c.handling, c.reason]),
        ...(scope.serverSkipped ? [['서버 검증 제외', `${scope.serverSkipped}개`, '제외', '허용되지 않는 경로·중복 경로·크기 초과']] : []),
        [TEST_POLICY.label, `${scope.testFiles}개`, scope.includeTests ? '정적 분석 포함' : '정적 분석 제외 · 비밀키 탐지 포함', TEST_POLICY.reason],
      ]
    : [];
  const unmapped = open.filter((f) => !f.kisa).length;
  const verdict = counts[0][1] + counts[1][1] > 0 ? '조치 필요' : open.length > 0 ? '검토 권고' : '양호';

  const rows = findings
    .map(
      (f, i) => `<tr${SET_ASIDE_STATUSES.has(statusOf(f, statusById)) ? ' class="aside"' : ''}>
  <td>${i + 1}</td>
  <td><span class="sev" style="${SEV_STYLE[f.severity] || ''}">${e(f.severity)}</span></td>
  <td>${e(f.scanType)}<br><small>${e((f.engines?.length ? f.engines : [f.tool]).join(" + "))}</small><br><small>상태: ${e(statusOf(f, statusById))}</small></td>
  <td><b>${e(f.title)}</b><div class="loc">${e(f.filePath)} · ${e(f.lineNumber)}</div>
    <div class="loc">${f.kisa ? `KISA CR${e(f.kisa.id)} ${e(f.kisa.name)}` : 'KISA 해당 항목 없음'}${f.cwe ? ` · ${e(f.cwe)}` : ''}</div>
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
  tr.aside td { color:#94a3b8; } tr.stage td { background:#f1f5f9; font-weight:700; }
  .crit { color:#64748b; font-size:10px; margin-top:2px; } .crit div { margin-top:1px; } .crit .sel { color:#0f172a; font-weight:700; }
  .ab { color:#b91c1c; font-weight:700; } .ao { color:#047857; } .am { color:#64748b; } .warn { color:#b91c1c; font-size:11px; } tr.aside pre { opacity:.6; }
  .print { position:fixed; top:16px; right:16px; } @media print { .print { display:none; } }
</style></head><body>
<button class="print" onclick="window.print()">인쇄 / PDF 저장</button>
<h1>소스코드 보안 취약점 진단 보고서</h1>
<div style="color:#64748b;margin-bottom:16px">SecureFlow 소스코드 업로드 점검 · ${e(result.run?.id)}</div>
<div class="meta">
  <div><b>대상</b>${e(result.projectName)}</div><div><b>진단 일시</b>${e(now)}</div>
  <div><b>진단자</b>${e(author)}</div><div><b>종합 판정</b>${e(verdict)}</div>
  <div><b>점검 파일</b>${e(result.filesWritten)}개 (제외 ${e(scope ? totalExcluded(scope) : result.skipped.length)}개)</div>
  <div><b>소요 시간</b>${e(result.metrics?.executionDurationMs ?? '-')}ms</div>
  ${diff ? `<div><b>직전 회차 대비</b>신규 ${diff.added} · 해결 ${diff.resolved} · 유지 ${diff.persisting}</div>` : ''}
</div>
<h2>심각도별 요약 (조치 대상 ${open.length}건)</h2>
<div class="cards">${counts.map(([s, n]) => `<div class="card" style="${SEV_STYLE[s]}">${e(s)}<div>${n}</div></div>`).join('')}</div>${setAside ? `<div style="color:#64748b;margin-top:6px">오탐·예외 승인으로 처리된 ${setAside}건은 집계와 종합 판정에서 제외했습니다(아래 목록에는 흐리게 표시).</div>` : ''}
${checklist ? checklistSection(checklist, open, e) : `<h2>행안부·KISA 소프트웨어 보안약점 기준 (구현단계 49개 항목)</h2>
${kisaRows.length ? `<table><thead><tr><th>항목</th><th>분류</th><th>보안약점</th><th>건수</th><th>최고 심각도</th></tr></thead><tbody>${kisaRows
    .map((r) => `<tr><td>CR${e(r.id)}</td><td>${e(r.category)}</td><td>${e(r.name)}</td><td>${r.n}</td><td><span class="sev" style="${SEV_STYLE[r.worst] || ''}">${e(r.worst)}</span></td></tr>`)
    .join('')}</tbody></table>` : '<p>49개 항목에 해당하는 결함이 없습니다.</p>'}
<p style="color:#64748b;font-size:11px">49개 항목 중 ${kisaRows.length}개 항목 해당 · 항목 외 결함 ${unmapped}건(의존성 취약점·설정 오류 등은 구현단계 49개 항목에 포함되지 않음). 기준: 소프트웨어 보안약점 진단가이드(2021), CWE 기준 자동 매핑.</p>`}
${scope ? `<h2>진단 범위</h2>
<p>검사 ${e(result.filesWritten)}개 파일 · 제외 ${e(totalExcluded(scope))}개. 아래 항목은 진단 범위 기준에 따라 제외하거나 따로 처리했습니다.</p>
<table><thead><tr><th>대상</th><th>파일 수</th><th>처리</th><th>사유</th></tr></thead><tbody>${scopeRows
    .map((row) => `<tr>${row.map((v) => `<td>${e(v)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>` : ''}
<h2>진단 엔진</h2>
<div>내장 규칙 엔진(SAST·Secret·SCA·IaC) 사용${engines
    .map(([k, v]) => ` · ${e(ENGINE_LABELS[k] || k)}: ${v === 'ok' ? '사용' : v === 'unavailable' ? '미설치' : v === 'no-lockfile' ? '잠금 파일 없음(내장 SCA로 대체)' : v === 'timeout' ? '시간 초과로 중단(이 엔진 결과 없음)' : e(v)}`)
    .join('')}</div>
${osvDbLine(result.metrics?.osvDb, result.metrics?.engines?.osvScanner, e)}
<h2>상세 결함 목록</h2>
${findings.length ? `<table><thead><tr><th>#</th><th>심각도</th><th>유형/도구</th><th>결함 내용</th><th>조치 방안</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>탐지된 결함이 없습니다.</p>'}
<p style="color:#94a3b8;margin-top:24px;font-size:11px">본 보고서는 자동화 도구 결과이며 오탐이 포함될 수 있습니다. 조치 전 담당자 검토를 권장합니다.</p>
</body></html>`;
}

/**
 * Open the report tab inside the click handler: browsers block window.open after an await,
 * so callers that fetch first reserve the tab here and pass it to openUploadScanReport.
 */
export function reserveReportWindow(): Window | null {
  const w = window.open('', '_blank');
  if (w) {
    w.opener = null;
    w.document.title = '보고서 생성 중…';
    w.document.body.textContent = '보고서를 생성하고 있습니다…';
  }
  return w;
}

export function openUploadScanReport(result: UploadScanResult, author: string, diff?: ScanDiff, statusById?: StatusById, checklist?: KisaChecklist | null, target?: Window | null) {
  const blob = new Blob([buildUploadScanReportHtml(result, author, diff, statusById, checklist)], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  if (target && !target.closed) target.location.href = url;
  else window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function downloadUploadScanReport(result: UploadScanResult, author: string, diff?: ScanDiff, statusById?: StatusById, checklist?: KisaChecklist | null) {
  const blob = new Blob([buildUploadScanReportHtml(result, author, diff, statusById, checklist)], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  const day = String(result.run?.startedAt || new Date().toISOString()).slice(0, 10);
  a.download = `보안취약점진단보고서_${result.projectName}_${day}_${result.run?.id || ''}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Full 69-row KISA checklist: auto result from this scan, verdict and note as currently saved for the project. */
function checklistSection(checklist: KisaChecklist, open: UploadScanResult['findings'], e: (v: unknown) => string) {
  const t = kisaTally(checklist);
  const tone = { bad: 'ab', ok: 'ao', manual: 'am', design: 'am' } as const;
  let stage = '';
  const rows = checklist.items.map((i) => {
    const auto = kisaAutoStatus(i, open);
    const v = checklist.verdicts[i.code];
    const head = i.stage !== stage ? `<tr class="stage"><td colspan="6">${e(i.stage)}단계</td></tr>` : '';
    stage = i.stage;
    return `${head}<tr><td>${e(i.code)}</td><td>${e(i.category)}</td><td><b>${e(i.name)}</b><div class="crit">${e(i.description)}${(['Y', 'N', 'N/A'] as const)
      .map((k) => `<div${v?.verdict === k ? ' class="sel"' : ''}>[${k}] ${e(i.criteria[k])}</div>`).join('')}</div></td><td class="${tone[auto.tone]}">${e(auto.label)}</td>
<td><b>${e(v?.verdict || '미판정')}</b>${kisaConflict(auto, v?.verdict) ? '<div class="warn">탐지 결과와 불일치</div>' : ''}</td>
<td>${e(v?.note || '')}${v?.verdict ? `<div class="loc">${e(v.actor)} · ${e(v.updatedAt.slice(0, 10))}</div>` : ''}</td></tr>`;
  }).join('');
  return `<h2>KISA 진단 체크리스트 (설계단계 20 · 구현단계 49)</h2>
<p>판정 완료 ${checklist.items.length - t.none}/${checklist.items.length} · Y ${t.Y} · N ${t.N} · N/A ${t['N/A']} · 미판정 ${t.none}</p>
<table><thead><tr><th>코드</th><th>분류</th><th>유형 · 진단기준</th><th>자동 점검(이 회차)</th><th>판정</th><th>근거</th></tr></thead><tbody>${rows}</tbody></table>
<p style="color:#64748b;font-size:11px">자동 점검은 이 회차 결과(오탐·예외 승인 제외)이며, 판정과 근거는 담당자가 입력한 현재 값입니다. 「자동 점검 이상 없음」은 탐지 규칙이 있으나 결과가 없다는 뜻으로 양호(Y)를 뜻하지 않습니다. 기준: ${e(checklist.guide)}.</p>`;
}
