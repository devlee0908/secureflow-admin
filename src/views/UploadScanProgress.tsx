import React, { useEffect, useState } from 'react';
import { CheckCircle2, Circle, Loader2, MinusCircle, XCircle } from 'lucide-react';
import type { ScanProgress } from '@/services/api';

export type StepStatus = 'pending' | ScanProgress['status'];
export type StepState = { status: StepStatus; count?: number; detail?: string; startedAt?: number; endedAt?: number };
export type ScanSteps = Record<string, StepState>;

export const SCAN_STEPS: { id: string; label: string; desc: string }[] = [
  { id: 'read', label: '파일 준비', desc: '선택한 소스 파일 읽기' },
  { id: 'upload', label: '서버 전송', desc: '소스 파일을 점검 서버로 전송' },
  { id: 'stage', label: '수신·격리', desc: '경로 검증 후 임시 격리 폴더에 저장' },
  { id: 'builtin', label: '내장 규칙 엔진', desc: 'SAST·Secret·SCA·IaC 패턴 매칭' },
  { id: 'semgrep', label: 'Semgrep CE', desc: 'AST·Taint 데이터 흐름 분석' },
  { id: 'osv', label: 'OSV-Scanner', desc: 'CVE/GHSA DB 의존성 대조' },
  { id: 'gitleaks', label: 'Gitleaks', desc: '비밀키·토큰 탐지' },
  { id: 'trivy', label: 'Trivy', desc: 'Dockerfile·K8s·Terraform 설정 오류 점검' },
  { id: 'save', label: 'KISA 매핑·저장', desc: '49개 보안약점 매핑, 이력 스냅샷 저장' },
];

export const initialSteps = (): ScanSteps => Object.fromEntries(SCAN_STEPS.map((s) => [s.id, { status: 'pending' as StepStatus }]));

/** Merge one progress event into the step map (timestamps drive the per-step timers). */
export function applyProgress(steps: ScanSteps, stage: string, status: StepStatus, extra: Partial<StepState> = {}): ScanSteps {
  const prev = steps[stage] || { status: 'pending' };
  const now = Date.now();
  return {
    ...steps,
    [stage]: {
      ...prev,
      ...extra,
      status,
      startedAt: prev.startedAt ?? now,
      endedAt: status === 'running' || status === 'pending' ? undefined : now,
    },
  };
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}초`;

const SKIP_TEXT: Record<string, string> = { unavailable: '미설치', skipped: '점검 유형 제외', 'no-lockfile': '잠금 파일 없음 · 내장 SCA 결과 사용' };

const StepIcon: React.FC<{ status: StepStatus }> = ({ status }) => {
  if (status === 'running') return <Loader2 className="w-5 h-5 text-sky-500 animate-spin" />;
  if (status === 'done') return <CheckCircle2 className="w-5 h-5 text-emerald-500" />;
  if (status === 'skipped') return <MinusCircle className="w-5 h-5 text-zinc-400" />;
  if (status === 'error') return <XCircle className="w-5 h-5 text-rose-500" />;
  return <Circle className="w-5 h-5 text-zinc-300 dark:text-zinc-600" />;
};

export const UploadScanProgress: React.FC<{ steps: ScanSteps; startedAt: number; endedAt?: number; className?: string }> = ({
  steps,
  startedAt,
  endedAt,
  className = '',
}) => {
  const [, tick] = useState(0);
  useEffect(() => {
    if (endedAt) return;
    const t = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(t);
  }, [endedAt]);

  const now = endedAt ?? Date.now();
  const finished = SCAN_STEPS.filter((s) => ['done', 'skipped', 'error'].includes(steps[s.id]?.status)).length;
  const running = SCAN_STEPS.find((s) => steps[s.id]?.status === 'running');
  const failed = SCAN_STEPS.some((s) => steps[s.id]?.status === 'error');
  // Half credit for the running step so the bar moves while a long engine works.
  const pct = Math.min(100, Math.round(((finished + (running ? 0.5 : 0)) / SCAN_STEPS.length) * 100));

  return (
    <div className={className} role="status" aria-live="polite">
      <div className="flex items-baseline justify-between gap-2 mb-2">
        <div className="font-semibold text-zinc-900 dark:text-white">
          {endedAt ? (failed ? '점검 중 일부 단계 오류' : '점검 완료') : running ? `${running.label} 진행 중…` : '처리 중…'}
        </div>
        <div className="text-xs font-mono text-zinc-500">{secs(now - startedAt)} · {pct}%</div>
      </div>
      <div className="h-1.5 rounded-full bg-zinc-100 dark:bg-white/[0.06] overflow-hidden mb-4">
        <div
          className={`h-full rounded-full transition-all duration-500 ${failed ? 'bg-rose-500' : endedAt ? 'bg-emerald-500' : 'bg-sky-500'}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <ol className="relative">
        {SCAN_STEPS.map((s, i) => {
          const st = steps[s.id] || { status: 'pending' };
          const dur = st.startedAt ? (st.endedAt ?? now) - st.startedAt : 0;
          const last = i === SCAN_STEPS.length - 1;
          return (
            <li key={s.id} className="relative flex gap-3 pb-3">
              {!last && (
                <span
                  aria-hidden
                  className={`absolute left-[9px] top-6 bottom-0 w-px ${st.status === 'done' ? 'bg-emerald-300 dark:bg-emerald-700' : 'bg-zinc-200 dark:bg-white/[0.08]'}`}
                />
              )}
              <div className="relative z-10 bg-white dark:bg-[#0f0f11] rounded-full h-fit"><StepIcon status={st.status} /></div>
              <div
                className={`flex-1 min-w-0 flex items-start justify-between gap-3 rounded-md px-2 -mx-2 py-0.5 ${st.status === 'running' ? 'bg-sky-50 dark:bg-sky-500/10' : ''}`}
              >
                <div className="min-w-0">
                  <div className={`text-sm font-medium ${st.status === 'pending' ? 'text-zinc-400' : 'text-zinc-900 dark:text-zinc-100'}`}>{s.label}</div>
                  <div className="text-[11px] text-zinc-500 truncate">
                    {st.status === 'skipped' ? `건너뜀 · ${SKIP_TEXT[st.detail || ''] || st.detail || ''}` : st.status === 'error' ? (st.detail === 'timeout' ? '시간 초과로 중단 · 다른 엔진 결과는 정상 반영' : st.detail) : s.desc}
                  </div>
                </div>
                <div className="text-right shrink-0 text-[11px] font-mono text-zinc-500">
                  {st.status === 'done' && st.count !== undefined && (
                    <div className={st.count > 0 && !['read', 'upload', 'stage'].includes(s.id) ? 'text-rose-600 dark:text-rose-400 font-semibold' : ''}>
                      {['read', 'upload', 'stage'].includes(s.id) ? `${st.count}개 파일` : `${st.count}건`}
                    </div>
                  )}
                  {(st.status === 'running' || st.status === 'done' || st.status === 'error') && dur >= 100 && <div>{secs(dur)}</div>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
};
