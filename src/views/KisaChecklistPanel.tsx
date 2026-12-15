import React, { useEffect, useMemo, useState } from 'react';
import { api, type KisaChecklist, type KisaChecklistItem, type KisaVerdict, type UploadScanResult } from '@/services/api';
import { kisaAutoStatus, kisaConflict, kisaTally } from '@/lib/uploadScanReport';
import { toast } from 'sonner';

/** Checklist items + this project's saved verdicts; save() updates one row. */
export function useKisaChecklist(projectId: string) {
  const [data, setData] = useState<KisaChecklist | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    api.getKisaChecklist(projectId)
      .then((d) => live && setData(d))
      .catch((err) => live && setError(err?.message || 'KISA 체크리스트를 불러오지 못했습니다.'));
    return () => { live = false; };
  }, [projectId]);
  const save = async (code: string, verdict: KisaVerdict, note: string) => {
    try {
      const v = await api.saveKisaVerdict(projectId, code, verdict, note);
      setData((d) => d && { ...d, verdicts: { ...d.verdicts, [code]: v } });
    } catch (err: any) {
      toast.error(err?.message || '판정을 저장하지 못했습니다.');
    }
  };
  return { data, error, save };
}

const FILTERS = [
  ['all', '전체'],
  ['none', '미판정'],
  ['bad', '탐지됨'],
  ['manual', '수동 확인 필요'],
] as const;
type Filter = (typeof FILTERS)[number][0];

const TONE = {
  bad: 'text-red-600 dark:text-red-400 font-semibold',
  ok: 'text-emerald-700 dark:text-emerald-400',
  manual: 'text-zinc-500',
  design: 'text-zinc-500',
};

const Row: React.FC<{
  item: KisaChecklistItem;
  open: UploadScanResult['findings'];
  saved?: KisaChecklist['verdicts'][string];
  onSave: (verdict: KisaVerdict, note: string) => void;
}> = ({ item, open, saved, onSave }) => {
  const [note, setNote] = useState(saved?.note || '');
  const [showCriteria, setShowCriteria] = useState(false);
  useEffect(() => setNote(saved?.note || ''), [saved?.note]);
  const auto = kisaAutoStatus(item, open);
  const verdict = (saved?.verdict || '') as KisaVerdict;
  const conflict = kisaConflict(auto, verdict);
  return (
    <>
    <tr className="border-t border-zinc-100 dark:border-white/[0.06] align-top">
      <td className="px-2 py-1.5 font-mono text-xs whitespace-nowrap">{item.code}</td>
      <td className="px-2 py-1.5 text-xs">
        <div className="text-zinc-900 dark:text-zinc-100">{item.name}</div>
        <div className="text-[11px] text-zinc-500">
          {item.category} ·{' '}
          <button type="button" aria-expanded={showCriteria} onClick={() => setShowCriteria((v) => !v)} className="text-sky-700 dark:text-sky-400 hover:underline">
            진단기준 {showCriteria ? '접기' : '보기'}
          </button>
        </div>
      </td>
      <td className={`px-2 py-1.5 text-xs whitespace-nowrap ${TONE[auto.tone]}`}>{auto.label}</td>
      <td className="px-2 py-1.5">
        <select
          aria-label={`${item.code} 판정`}
          value={verdict}
          onChange={(e) => onSave(e.target.value as KisaVerdict, note)}
          className={`h-7 rounded border bg-transparent px-1 text-xs ${conflict ? 'border-red-400' : 'border-zinc-300 dark:border-white/[0.15]'}`}
        >
          <option value="">미판정</option>
          <option value="Y">Y</option>
          <option value="N">N</option>
          <option value="N/A">N/A</option>
        </select>
        {conflict && <div className="text-[11px] text-red-600 mt-0.5">탐지 결과와 불일치</div>}
        {auto.tone === 'bad' && !verdict && <div className="text-[11px] text-zinc-500 mt-0.5">N 제안</div>}
      </td>
      <td className="px-2 py-1.5 w-[38%]">
        <input
          aria-label={`${item.code} 근거`}
          value={note}
          maxLength={500}
          placeholder="판정 근거"
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note.trim() !== (saved?.note || '') && onSave(verdict, note)}
          className="h-7 w-full rounded border border-zinc-300 dark:border-white/[0.15] bg-transparent px-2 text-xs"
        />
        {saved?.verdict && <div className="text-[10px] text-zinc-400 mt-0.5">{saved.actor} · {saved.updatedAt.slice(0, 10)}</div>}
      </td>
    </tr>
    {showCriteria && (
      <tr>
        <td />
        <td colSpan={4} className="px-2 pb-2 text-[11px] text-zinc-600 dark:text-zinc-400">
          <p className="mb-1">{item.description}</p>
          <ul className="space-y-0.5">
            {(['Y', 'N', 'N/A'] as const).map((k) => (
              <li key={k} className={verdict === k ? 'font-semibold text-zinc-900 dark:text-zinc-100' : undefined}>
                <span className="inline-block w-9 font-mono">[{k}]</span>{item.criteria[k]}
              </li>
            ))}
          </ul>
        </td>
      </tr>
    )}
    </>
  );
};

export const KisaChecklistPanel: React.FC<{
  checklist: ReturnType<typeof useKisaChecklist>;
  /** Findings still to act on (오탐·예외 승인 removed). */
  open: UploadScanResult['findings'];
}> = ({ checklist, open }) => {
  const [filter, setFilter] = useState<Filter>('all');
  const { data, error, save } = checklist;
  const rows = useMemo(() => {
    if (!data) return [];
    return data.items.filter((i) => {
      if (filter === 'none') return !data.verdicts[i.code]?.verdict;
      const tone = kisaAutoStatus(i, open).tone;
      if (filter === 'bad') return tone === 'bad';
      if (filter === 'manual') return tone === 'manual' || tone === 'design';
      return true;
    });
  }, [data, filter, open]);

  if (error) return <p className="text-xs text-red-600">{error}</p>;
  if (!data) return <p className="text-xs text-zinc-500">KISA 체크리스트를 불러오는 중…</p>;
  const t = kisaTally(data);
  let stage = '';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-zinc-600 dark:text-zinc-400">
          판정 완료 <b>{data.items.length - t.none}/{data.items.length}</b> · Y {t.Y} · N {t.N} · N/A {t['N/A']} · 미판정 {t.none}
        </span>
        <div className="flex gap-1">
          {FILTERS.map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`rounded px-2 py-0.5 border ${filter === k ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-900' : 'border-zinc-300 dark:border-white/[0.15]'}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-zinc-500">
        자동 점검은 이 회차 결과이며 판정(Y/N/N/A)은 담당자가 정합니다. 「자동 점검 이상 없음」은 양호(Y)를 뜻하지 않습니다. 판정은 프로젝트 단위로 저장되어 다음 점검에도 이어집니다.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-[11px] text-zinc-500">
              <th className="px-2 py-1">코드</th>
              <th className="px-2 py-1">유형</th>
              <th className="px-2 py-1">자동 점검</th>
              <th className="px-2 py-1">판정</th>
              <th className="px-2 py-1">근거</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const head = i.stage !== stage;
              stage = i.stage;
              return (
                <React.Fragment key={i.code}>
                  {head && (
                    <tr><td colSpan={5} className="px-2 pt-3 pb-1 text-xs font-semibold text-zinc-700 dark:text-zinc-300">{i.stage}단계</td></tr>
                  )}
                  <Row item={i} open={open} saved={data.verdicts[i.code]} onSave={(v, n) => save(i.code, v, n)} />
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="text-xs text-zinc-500 py-2">해당하는 항목이 없습니다.</p>}
      </div>
    </div>
  );
};
