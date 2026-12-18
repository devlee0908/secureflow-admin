import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type KisaChecklist, type KisaChecklistItem, type KisaVerdict, type UploadScanResult } from '@/services/api';
import { kisaAutoStatus, kisaConflict, kisaTally } from '@/lib/uploadScanReport';

/** Checklist items + this project's saved verdicts; save() updates one row and says whether it stuck. */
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
  const save = async (code: string, verdict: KisaVerdict, note: string): Promise<string | null> => {
    try {
      const v = await api.saveKisaVerdict(projectId, code, verdict, note);
      setData((d) => d && { ...d, verdicts: { ...d.verdicts, [code]: v } });
      return null;
    } catch (err: any) {
      return err?.message || '판정을 저장하지 못했습니다.';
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
};

const VERDICTS = ['Y', 'N', 'N/A'] as const;
type SaveState = { status: 'idle' | 'saving' | 'saved' | 'error'; verdict?: KisaVerdict; note?: string; message?: string };

const Row: React.FC<{
  item: KisaChecklistItem;
  open: UploadScanResult['findings'];
  saved?: KisaChecklist['verdicts'][string];
  /** Rated since the current filter was applied: kept in place, dimmed. */
  settled: boolean;
  onSave: (verdict: KisaVerdict, note: string) => Promise<string | null>;
  onShowFindings?: (kisaId: string) => void;
}> = ({ item, open, saved, settled, onSave, onShowFindings }) => {
  const [note, setNote] = useState(saved?.note || '');
  const [showCriteria, setShowCriteria] = useState(false);
  const [st, setSt] = useState<SaveState>({ status: 'idle' });
  const savedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => setNote(saved?.note || ''), [saved?.note]);
  useEffect(() => () => clearTimeout(savedTimer.current), []);
  const auto = kisaAutoStatus(item, open);
  // While saving, show what was just picked; otherwise what the server holds.
  const verdict = (st.status === 'saving' ? st.verdict : saved?.verdict || '') as KisaVerdict;
  const conflict = kisaConflict(auto, verdict);

  const save = async (v: KisaVerdict, n: string) => {
    clearTimeout(savedTimer.current);
    setSt({ status: 'saving', verdict: v, note: n });
    const err = await onSave(v, n);
    if (err) return setSt({ status: 'error', verdict: v, note: n, message: err });
    setSt({ status: 'saved' });
    savedTimer.current = setTimeout(() => setSt({ status: 'idle' }), 2000);
  };

  return (
    <>
    <tr className={`border-t border-zinc-100 dark:border-white/[0.06] align-top transition-opacity ${settled ? 'opacity-50' : ''}`}>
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
      <td className={`px-2 py-1.5 text-xs whitespace-nowrap ${TONE[auto.tone]}`}>
        {auto.tone === 'bad' && onShowFindings ? (
          <button type="button" className="underline decoration-dotted underline-offset-2 hover:decoration-solid" title="결함 목록에서 이 항목의 결함 보기" onClick={() => onShowFindings(item.id)}>
            {auto.label}
          </button>
        ) : auto.label}
      </td>
      <td className="px-2 py-1.5 whitespace-nowrap">
        <div role="group" aria-label={`${item.code} 판정`} className={`inline-flex rounded border overflow-hidden ${conflict ? 'border-red-400' : 'border-zinc-300 dark:border-white/[0.15]'}`}>
          {VERDICTS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={verdict === k}
              title={`[${k}] ${item.criteria[k]}${verdict === k ? '\n(다시 누르면 미판정으로)' : ''}`}
              disabled={st.status === 'saving'}
              onClick={() => save(verdict === k ? '' : k, note)}
              className={`h-7 px-2 text-xs border-l first:border-l-0 border-zinc-300 dark:border-white/[0.15] ${verdict === k
                ? k === 'N' ? 'bg-red-600 text-white' : 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                : 'hover:bg-zinc-100 dark:hover:bg-white/[0.06]'}`}
            >
              {k}
            </button>
          ))}
        </div>
        {conflict && <div className="text-[11px] text-red-600 mt-0.5">탐지 결과와 불일치</div>}
        {auto.tone === 'bad' && !verdict && (
          <button type="button" className="block text-[11px] text-sky-700 dark:text-sky-400 hover:underline mt-0.5" onClick={() => save('N', note)}>
            N 제안 적용
          </button>
        )}
      </td>
      <td className="px-2 py-1.5 w-[36%]">
        <input
          aria-label={`${item.code} 근거`}
          value={note}
          maxLength={500}
          placeholder="판정 근거"
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note.trim() !== (saved?.note || '') && save(verdict, note)}
          className={`h-7 w-full rounded border bg-transparent px-2 text-xs ${st.status === 'error' ? 'border-red-400' : 'border-zinc-300 dark:border-white/[0.15]'}`}
        />
        <div className="text-[10px] mt-0.5 min-h-[14px]" aria-live="polite">
          {st.status === 'saving' && <span className="text-zinc-500">저장 중…</span>}
          {st.status === 'saved' && <span className="text-emerald-600">저장됨 ✓</span>}
          {st.status === 'error' && (
            <span className="text-red-600">
              저장 실패: {st.message} ·{' '}
              <button type="button" className="underline" onClick={() => save(st.verdict ?? '', st.note ?? note)}>다시 시도</button>
            </span>
          )}
          {st.status === 'idle' && saved?.verdict && <span className="text-zinc-400">{saved.actor} · {saved.updatedAt.slice(0, 10)}</span>}
        </div>
      </td>
    </tr>
    {showCriteria && (
      <tr className={settled ? 'opacity-50' : undefined}>
        <td />
        <td colSpan={4} className="px-2 pb-2 text-[11px] text-zinc-600 dark:text-zinc-400">
          <p className="mb-1">{item.description}</p>
          <ul className="space-y-0.5">
            {VERDICTS.map((k) => (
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
  /** Show the findings behind a "탐지 N건" item (switches to the findings list). */
  onShowFindings?: (kisaId: string) => void;
}> = ({ checklist, open, onShowFindings }) => {
  const [filter, setFilter] = useState<Filter>('all');
  const [applied, setApplied] = useState(0); // bumped on every filter click: re-reads the list
  const { data, error, save } = checklist;

  const matches = (i: KisaChecklistItem, f: Filter, verdicts: KisaChecklist['verdicts']) => {
    if (f === 'none') return !verdicts[i.code]?.verdict;
    const tone = kisaAutoStatus(i, open).tone;
    if (f === 'bad') return tone === 'bad';
    if (f === 'manual') return tone === 'manual';
    return true;
  };
  // The row set is fixed when a filter is applied, so rating a row under 미판정 does not yank it away.
  const verdictsRef = useRef(data?.verdicts);
  verdictsRef.current = data?.verdicts;
  const rows = useMemo(
    () => (data ? data.items.filter((i) => matches(i, filter, verdictsRef.current || {})) : []),
    [data?.items, filter, applied, open], // eslint-disable-line react-hooks/exhaustive-deps
  );

  if (error) return <p className="text-xs text-red-600">{error}</p>;
  if (!data) return <p className="text-xs text-zinc-500">KISA 체크리스트를 불러오는 중…</p>;
  const t = kisaTally(data);
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, data.items.filter((i) => matches(i, k, data.verdicts)).length]));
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
              aria-pressed={filter === k}
              onClick={() => { setFilter(k); setApplied((n) => n + 1); }}
              className={`rounded px-2 py-0.5 border ${filter === k ? 'bg-zinc-900 text-white border-zinc-900 dark:bg-white dark:text-zinc-900' : 'border-zinc-300 dark:border-white/[0.15]'}`}
            >
              {label} <span className="font-mono opacity-70">{counts[k]}</span>
            </button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-zinc-500">
        자동 점검은 이 회차 결과이며 판정(Y/N/N/A)은 담당자가 정합니다. 「자동 점검 이상 없음」은 양호(Y)를 뜻하지 않습니다. 판정은 프로젝트 단위로 저장되어 다음 점검에도 이어집니다.
        판정 버튼에 마우스를 올리면 해당 진단기준이 보입니다.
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
            {rows.map((i) => (
              <Row
                key={i.code}
                item={i}
                open={open}
                saved={data.verdicts[i.code]}
                settled={filter !== 'all' && !matches(i, filter, data.verdicts)}
                onSave={(v, n) => save(i.code, v, n)}
                onShowFindings={onShowFindings}
              />
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="text-xs text-zinc-500 py-2">해당하는 항목이 없습니다.</p>}
        {filter !== 'all' && rows.some((i) => !matches(i, filter, data.verdicts)) && (
          <p className="text-[11px] text-zinc-500 py-1">흐린 행은 이 필터를 적용한 뒤 판정된 항목입니다. 필터를 다시 누르면 목록에서 빠집니다.</p>
        )}
      </div>
    </div>
  );
};
