import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { api, UploadScanResult, UploadScanSnapshotMeta } from '@/services/api';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useDevSecOps } from '@/context/DevSecOpsContext';
import { openUploadScanReport, downloadUploadScanReport, reserveReportWindow, SEVERITY_ORDER, SET_ASIDE_STATUSES, statusOf, type ScanDiff, type StatusById } from '@/lib/uploadScanReport';
import type { ActiveMenu } from '@/components/layout/Sidebar';
import { readZip } from '@/lib/unzip';
import { classifyPath, EXCLUDE_CATEGORIES, REVIEWABLE, TEST_POLICY, totalExcluded, type ExcludedCounts, type ScanScope } from '@/lib/scanScope';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { KisaChecklistPanel, useKisaChecklist } from './KisaChecklistPanel';
import { UploadScanProgress, applyProgress, initialSteps, type ScanSteps, type StepState, type StepStatus } from './UploadScanProgress';
import { FolderUp, FileUp, Loader2, ScanSearch, FileText, Download, ShieldAlert, X, RefreshCw, Eye, ChevronDown, ChevronRight, Info } from 'lucide-react';
import { toast } from 'sonner';

/** Findings rendered per "더 보기" step: hundreds of expandable rows at once make the panel sluggish. */
const PAGE = 50;
const SCAN_TYPES = ['소스코드 정적 분석', '의존성 취약점 분석', '비밀정보 탐지', '설정 오류 분석'];
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 30 * 1024 * 1024; // server body cap is 36MB incl. JSON overhead

type Picked = { path: string; file: File };
type Excluded = { counts: ExcludedCounts; review: ExcludedPaths };
type ExcludedPaths = Partial<Record<(typeof REVIEWABLE)[number], string[]>>;
const NO_EXCLUDED: Excluded = { counts: {}, review: {} };

const relPathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
const isZip = (f: File) => /\.zip$/i.test(f.name);

/** Files under a dropped folder or file, with paths relative to the drop (folder name first, like the folder picker). */
async function filesFromDrop(items: DataTransferItemList): Promise<Picked[]> {
  const entries = Array.from(items).map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  const out: Picked[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ path: entry.fullPath.replace(/^\//, ''), file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns at most ~100 entries per call: read until it comes back empty.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e);
    }
  };
  for (const e of entries) await walk(e);
  return out;
}

/** Split candidates into scanned files and per-category exclusion counts (paths kept for the reviewable groups). */
function partition<T>(items: T[], pathOf: (x: T) => string, sizeOf: (x: T) => number) {
  const ok: T[] = [];
  const ex: Excluded = { counts: {}, review: {} };
  for (const x of items) {
    const cat = classifyPath(pathOf(x), sizeOf(x));
    if (!cat) { ok.push(x); continue; }
    ex.counts[cat] = (ex.counts[cat] || 0) + 1;
    if ((REVIEWABLE as string[]).includes(cat)) (ex.review[cat as keyof ExcludedPaths] ||= []).push(pathOf(x));
  }
  return { ok, ex };
}

const card = 'p-4 rounded-xl bg-white dark:bg-[#0f0f11] border border-zinc-200/80 dark:border-white/[0.08]';

const sevVariant = (s: string) =>
  s === '치명적' || s === '높음' ? 'danger' : s === '중간' ? 'warning' : s === '낮음' ? 'info' : 'neutral';

export const UploadScanView: React.FC<{ onNavigate: (menu: ActiveMenu, filter?: any) => void }> = ({ onNavigate }) => {
  const { currentUser, invalidateCache } = useDevSecOps();
  const [projectName, setProjectName] = useState('');
  const [picked, setPicked] = useState<Picked[]>([]);
  const [excluded, setExcluded] = useState<Excluded>(NO_EXCLUDED);
  const [includeTests, setIncludeTests] = useState(false);
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [scanTypes, setScanTypes] = useState<string[]>(SCAN_TYPES);
  const [engines, setEngines] = useState<Awaited<ReturnType<typeof api.getScanEngines>>>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [result, setResult] = useState<UploadScanResult | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const [isUnzipping, setIsUnzipping] = useState(false);
  const [progress, setProgress] = useState<{ steps: ScanSteps; startedAt: number; endedAt?: number } | null>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  // Progress and result render below the form: bring each into view when it appears
  // (scroll-mt clears the 56px sticky header).
  const scanning = !!progress && !progress.endedAt;
  useEffect(() => { if (scanning) progressRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [scanning]);
  useEffect(() => { if (result) resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [result]);

  useEffect(() => {
    api.getScanEngines().then(setEngines);
  }, []);

  const tooMany = (n: number) => {
    if (n <= MAX_FILES) return false;
    toast.error(`점검 가능한 파일이 ${n}개입니다. 최대 ${MAX_FILES}개까지 업로드할 수 있습니다.`);
    return true;
  };

  const applyPicked = (ok: Picked[], ex: Excluded, defaultName?: string) => {
    setPicked(ok);
    setExcluded(ex);
    setResult(null);
    setProgress(null);
    if (!projectName && defaultName) setProjectName(defaultName);
  };

  const handlePick = (list: FileList | null) => {
    if (!list?.length) return;
    // One picker for files and ZIP: a single .zip is unpacked, anything else is scanned as files.
    if (list.length === 1 && isZip(list[0])) return void handleZip(list[0]);
    pickFiles(Array.from(list).map((file) => ({ path: relPathOf(file), file })));
  };

  const [dragOver, setDragOver] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const busy = isScanning || isUnzipping || isReading;
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (busy) return;
    const single = e.dataTransfer.files.length === 1 ? e.dataTransfer.files[0] : null;
    if (single && isZip(single)) return void handleZip(single);
    setIsReading(true);
    try {
      const files = Array.from(e.dataTransfer.files);
      const fromEntries = await filesFromDrop(e.dataTransfer.items);
      // No entry API (or plain files only): fall back to the dropped file list.
      const all = fromEntries.length ? fromEntries : files.map((file) => ({ path: file.name, file }));
      if (!all.length) return void toast.error('끌어다 놓은 항목에서 파일을 찾지 못했습니다.');
      pickFiles(all);
    } catch {
      toast.error('끌어다 놓은 폴더를 읽지 못했습니다. 「폴더 선택」으로 다시 시도해 주세요.');
    } finally {
      setIsReading(false);
    }
  };

  const pickFiles = (all: Picked[]) => {
    const { ok, ex } = partition(all, (p) => p.path, (p) => p.file.size);
    if (tooMany(ok.length)) return;
    applyPicked(ok, ex, all[0]?.path.includes('/') ? all[0].path.split('/')[0] : undefined);
  };

  // ZIP is unpacked in the browser and fed through the same filters as a folder upload.
  const handleZip = async (zip: File | undefined) => {
    if (!zip) return;
    setIsUnzipping(true);
    try {
      const { entries, skipped } = readZip(await zip.arrayBuffer());
      const { ok: wanted, ex } = partition(entries, (e) => e.path, (e) => e.size); // declared size, checked before inflating
      if (tooMany(wanted.length)) return;
      const total = wanted.reduce((n, e) => n + e.size, 0);
      if (total > MAX_TOTAL_BYTES) {
        toast.error(`압축 해제 후 소스 용량이 ${(total / 1048576).toFixed(1)}MB입니다. 최대 ${MAX_TOTAL_BYTES / 1048576}MB까지 점검할 수 있습니다.`);
        return;
      }
      const ok: Picked[] = [];
      for (const e of wanted) {
        try {
          ok.push({ path: e.path, file: new File([(await e.read()) as BlobPart], e.path.split('/').pop()!) });
        } catch {
          skipped.push({ path: e.path, reason: '압축 해제 실패' });
        }
      }
      if (skipped.length) ex.counts.zip = skipped.length;
      applyPicked(ok, ex, zip.name.replace(/\.zip$/i, ''));
      if (skipped.length) toast.warning(`ZIP 항목 ${skipped.length}개를 건너뛰었습니다 (${skipped[0].reason} 등).`);
    } catch (err: any) {
      toast.error(err?.message || 'ZIP 파일을 읽지 못했습니다.');
    } finally {
      setIsUnzipping(false);
    }
  };

  const handleScan = async () => {
    if (picked.length === 0) return toast.error('점검할 소스코드 폴더 또는 파일을 선택하세요.');
    if (scanTypes.length === 0) return toast.error('점검 유형을 하나 이상 선택하세요.');
    setIsScanning(true);
    setResult(null);
    let current = 'read';
    const mark = (stage: string, status: StepStatus, extra?: Partial<StepState>) => {
      if (status === 'running') current = stage;
      setProgress((p) => p && { ...p, steps: applyProgress(p.steps, stage, status, extra) });
    };
    setProgress({ steps: applyProgress(initialSteps(), 'read', 'running'), startedAt: Date.now() });
    try {
      const files = await Promise.all(picked.map(async (p) => ({ path: p.path, content: await p.file.text() })));
      mark('read', 'done', { count: files.length });
      mark('upload', 'running');
      let uploaded = false;
      const res = await api.uploadSourceScan({ projectName: projectName || '업로드 소스코드', scanTypes, files, includeTests, excluded: excluded.counts }, (ev) => {
        if (!uploaded) { uploaded = true; mark('upload', 'done', { count: files.length }); }
        mark(ev.stage, ev.status, { count: ev.count, detail: ev.detail });
      });
      setProgress((p) => p && { ...p, endedAt: Date.now() });
      setResult(res);
      invalidateCache('findings');
      toast.success(`점검 완료: ${res.findings.length}건의 결함이 탐지되었습니다.`);
    } catch (err: any) {
      mark(current, 'error', { detail: err?.message });
      setProgress((p) => p && { ...p, endedAt: Date.now() });
      toast.error(err?.message || '업로드 점검에 실패했습니다.');
    } finally {
      setIsScanning(false);
    }
  };

  const totalBytes = picked.reduce((n, p) => n + p.file.size, 0);
  
  return (
    <div className="space-y-6 animate-in fade-in-50 duration-200">
      <Breadcrumbs
        currentMenuTitle="소스코드 업로드 점검"
        subtitle="소스코드 폴더를 업로드하면 SAST·의존성·비밀정보·설정 오류를 진단하고 보고서를 생성합니다. 원본 소스 파일은 점검 직후 서버에서 삭제되며, 결함이 발견된 위치와 해당 코드 한 줄(비밀키는 가림 처리)은 점검 이력에 보관됩니다."
      />

      <Tabs defaultValue="new" className="space-y-4">
        <TabsList>
          <TabsTrigger value="new">새 점검</TabsTrigger>
          <TabsTrigger value="history">점검 이력</TabsTrigger>
        </TabsList>
        <TabsContent value="new" className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className={`${card} lg:col-span-2 space-y-4`}>
          <div className="space-y-1.5">
            <label htmlFor="upload-project-name" className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">
              점검 대상 이름
            </label>
            <Input
              id="upload-project-name"
              value={projectName}
              maxLength={80}
              placeholder="예: payment-api"
              onChange={(e) => setProjectName(e.target.value)}
            />
          </div>

          <input ref={(el) => { folderRef.current = el; el?.setAttribute('webkitdirectory', ''); /* not in React typings */ }} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
          <input ref={filesRef} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
          <div
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = busy ? 'none' : 'copy'; if (!busy) setDragOver(true); }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
            onDrop={handleDrop}
            className={`rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors ${dragOver ? 'border-sky-500 bg-sky-50 dark:bg-sky-500/10' : 'border-zinc-300 dark:border-white/[0.12]'}`}
          >
            {isUnzipping || isReading ? (
              <div className="flex items-center justify-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                <Loader2 className="w-4 h-4 animate-spin" /> {isUnzipping ? 'ZIP 압축을 푸는 중…' : '폴더를 읽는 중…'}
              </div>
            ) : (
              <>
                <FolderUp className={`w-7 h-7 mx-auto mb-2 ${dragOver ? 'text-sky-500' : 'text-zinc-400'}`} />
                <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">소스코드 폴더·파일·ZIP을 여기에 끌어다 놓으세요</div>
                <div className="text-xs text-zinc-500 mt-0.5">ZIP은 자동으로 압축을 풀어 점검합니다</div>
                <div className="flex flex-wrap justify-center gap-2 mt-3">
                  <Button variant="outline" size="sm" onClick={() => folderRef.current?.click()} disabled={busy}>
                    <FolderUp className="w-4 h-4 mr-1.5" /> 폴더 선택
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => filesRef.current?.click()} disabled={busy}>
                    <FileUp className="w-4 h-4 mr-1.5" /> 파일·ZIP 선택
                  </Button>
                  {picked.length > 0 && (
                    <Button variant="ghost" size="sm" onClick={() => { setPicked([]); setExcluded(NO_EXCLUDED); setResult(null); setProgress(null); }} disabled={isScanning}>
                      <X className="w-4 h-4 mr-1" /> 선택 해제
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="text-xs text-zinc-500" aria-live="polite">
            {picked.length > 0 ? (
              <ExcludedSummary
                scanned={picked.length}
                totalKb={totalBytes / 1024}
                excluded={excluded}
                onCriteria={() => setCriteriaOpen(true)}
              />
            ) : '선택된 파일이 없습니다. 소스코드 최상위 폴더 또는 ZIP 파일을 선택하세요.'}
          </div>
          <ScopeCriteriaDialog open={criteriaOpen} onOpenChange={setCriteriaOpen} />

          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-zinc-600 dark:text-zinc-400 mb-1">점검 유형</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {SCAN_TYPES.map((t) => (
                <label key={t} className="flex items-center gap-1.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="accent-zinc-900 dark:accent-zinc-100"
                    checked={scanTypes.includes(t)}
                    onChange={(e) => setScanTypes((prev) => (e.target.checked ? [...prev, t] : prev.filter((x) => x !== t)))}
                  />
                  {t}
                </label>
              ))}
            </div>
          </fieldset>

          <label className="flex items-center gap-1.5 text-sm cursor-pointer">
            <input
              type="checkbox"
              className="accent-zinc-900 dark:accent-zinc-100"
              checked={includeTests}
              onChange={(e) => setIncludeTests(e.target.checked)}
            />
            테스트 코드도 정적 분석에 포함
            <span className="text-xs text-zinc-500">(비밀키 탐지는 항상 포함)</span>
          </label>

          <Button onClick={handleScan} disabled={isScanning || picked.length === 0}>
            {isScanning ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <ScanSearch className="w-4 h-4 mr-1.5" />}
            {isScanning ? '점검 중…' : '취약점 점검 시작'}
          </Button>
        </div>

        <div className={`${card} space-y-3`}>
          <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">진단 엔진</div>
          <EngineRow label="내장 규칙 엔진" desc="SAST·Secret·SCA·IaC 패턴" on />
          <EngineRow label="Semgrep CE" desc="AST·Taint(데이터 흐름) 정적 분석" on={engines ? !!engines.semgrep : null} hint="pip install semgrep" />
          <EngineRow label="OSV-Scanner" desc="실제 CVE/GHSA DB 의존성 대조" on={engines ? !!engines.osvScanner : null} hint="winget install Google.OSVScanner" />
          {engines?.osvScanner && (
            <div className={`-mt-1 text-[11px] ${engines.osvDb?.stale ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-500'}`}>
              {engines.osvDb
                ? `오프라인 DB(${engines.osvDb.source === 'volume' ? '반입' : '이미지 내장'}) · 기준일 ${engines.osvDb.date}${engines.osvDb.stale ? ` · ${engines.osvDb.ageDays}일 경과, DB 갱신 필요` : ''}`
                : '오프라인 DB 없음 · osv.dev 온라인 조회'}
            </div>
          )}
          <EngineRow label="Gitleaks" desc="150+ 종 비밀키·토큰 탐지" on={engines ? !!engines.gitleaks : null} hint="winget install Gitleaks.Gitleaks" />
          <EngineRow label="Trivy" desc="Dockerfile·K8s·Terraform 설정 오류 점검" on={engines ? !!engines.trivy : null} hint="winget install AquaSecurity.Trivy" />
          <p className="text-[11px] text-zinc-400">미설치 엔진은 건너뛰고 내장 엔진으로 점검합니다. 설치 후 서버를 재시작하세요.</p>
        </div>
      </div>

      {progress && (
        <div ref={progressRef} className="scroll-mt-[72px]">
          <UploadScanProgress className={card} steps={progress.steps} startedAt={progress.startedAt} endedAt={progress.endedAt} />
        </div>
      )}
      {result && (
        <div ref={resultRef} className="scroll-mt-[72px]">
          <ResultPanel result={result} author={currentUser.name} onNavigate={onNavigate} />
        </div>
      )}
        </TabsContent>
        <TabsContent value="history">
          <UploadScanHistory onNavigate={onNavigate} />
        </TabsContent>
      </Tabs>
    </div>
  );
};

/** on: true = installed, false = not installed, null = still checking (do not flash "미설치"). */
const EngineRow: React.FC<{ label: string; desc: string; on?: boolean | null; hint?: string }> = ({ label, desc, on, hint }) => (
  <div className="flex items-start justify-between gap-2">
    <div>
      <div className="text-sm font-medium">{label}</div>
      <div className="text-[11px] text-zinc-500">{desc}</div>
      {on === false && hint && <code className="text-[11px] text-zinc-400">{hint}</code>}
    </div>
    <Badge variant={on ? 'success' : 'neutral'} className="shrink-0 whitespace-nowrap">{on ? '사용' : on === null ? '확인 중' : '미설치'}</Badge>
  </div>
);

const linkBtn = 'inline-flex items-center gap-0.5 text-sky-700 dark:text-sky-400 hover:underline';
const scopeRow = 'grid grid-cols-[minmax(0,1fr)_3.5rem_minmax(0,1.4fr)] gap-3';

/** One line by default; exclusion groups only on demand, raw file names only for the group worth double-checking. */
const ExcludedSummary: React.FC<{ scanned: number; totalKb: number; excluded: Excluded; onCriteria: () => void }> = ({
  scanned, totalKb, excluded, onCriteria,
}) => {
  const [open, setOpen] = useState(false);
  const groups = EXCLUDE_CATEGORIES.filter((c) => excluded.counts[c.id]);
  const total = groups.reduce((n, c) => n + (excluded.counts[c.id] || 0), 0);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>점검 대상 <b className="text-zinc-800 dark:text-zinc-200">{scanned}개</b> 파일 ({totalKb.toFixed(0)}KB)</span>
        {total > 0 && (
          <>
            <span>·</span>
            <button type="button" className={linkBtn} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              제외 {total}개 <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
          </>
        )}
        <button type="button" className={`${linkBtn} ml-auto !text-zinc-500`} onClick={onCriteria}>
          <Info className="w-3.5 h-3.5" /> 진단 범위 기준
        </button>
      </div>
      {open && total > 0 && (
        <div className="rounded-lg bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/[0.06] px-3 py-2 space-y-1">
          {groups.map((c) => (
            <div key={c.id}>
              <div className={scopeRow}>
                <span className="text-zinc-700 dark:text-zinc-300" title={c.examples}>{c.label}</span>
                <span className="font-mono text-right">{excluded.counts[c.id]}개</span>
                <span>{c.reason.split('.')[0]}</span>
              </div>
              {excluded.review[c.id as keyof ExcludedPaths]?.length ? (
                <details className="mt-1">
                  <summary className={`${linkBtn} cursor-pointer list-none`}>파일 보기</summary>
                  <div className="mt-1 max-h-32 overflow-y-auto font-mono text-[11px] leading-5 text-zinc-500">
                    {excluded.review[c.id as keyof ExcludedPaths]!.slice(0, 200).map((p) => <div key={p} className="truncate">{p}</div>)}
                  </div>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const ScopeCriteriaDialog: React.FC<{ open: boolean; onOpenChange: (v: boolean) => void }> = ({ open, onOpenChange }) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>진단 범위 기준</DialogTitle>
        <DialogDescription>아래 항목은 점검에서 제외하거나 따로 처리합니다. 같은 기준이 보고서의 「진단 범위」에 기록됩니다.</DialogDescription>
      </DialogHeader>
      <table className="w-full text-sm">
        <thead className="text-xs text-zinc-500 border-b border-zinc-200 dark:border-white/[0.08]">
          <tr><th className="text-left py-1.5 pr-3">대상</th><th className="text-left py-1.5 pr-3">처리</th><th className="text-left py-1.5">사유</th></tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-white/[0.06] align-top">
          {EXCLUDE_CATEGORIES.filter((c) => !c.legacy).map((c) => (
            <tr key={c.id}>
              <td className="py-1.5 pr-3">{c.label}<div className="text-[11px] text-zinc-400">{c.examples}</div></td>
              <td className="py-1.5 pr-3 whitespace-nowrap">{c.handling}</td>
              <td className="py-1.5 text-zinc-600 dark:text-zinc-400">{c.reason}</td>
            </tr>
          ))}
          <tr>
            <td className="py-1.5 pr-3">{TEST_POLICY.label}<div className="text-[11px] text-zinc-400">{TEST_POLICY.examples}</div></td>
            <td className="py-1.5 pr-3 whitespace-nowrap">정적 분석 선택<br />비밀키 탐지 항상</td>
            <td className="py-1.5 text-zinc-600 dark:text-zinc-400">{TEST_POLICY.reason}</td>
          </tr>
        </tbody>
      </table>
    </DialogContent>
  </Dialog>
);

/** Bottom of the result list: collapsed by default, so the findings stay the focus. */
const ScopeDetails: React.FC<{ scope: ScanScope; scanned: number }> = ({ scope, scanned }) => (
  <div className="space-y-1 text-xs text-zinc-500">
    <div className="font-medium text-zinc-600 dark:text-zinc-400 mb-2">{scanned}개 파일 검사 · 제외 {totalExcluded(scope)}개</div>
    {EXCLUDE_CATEGORIES.filter((c) => scope.excluded[c.id]).map((c) => (
      <div key={c.id} className={scopeRow}>
        <span className="text-zinc-700 dark:text-zinc-300">{c.label}</span>
        <span className="font-mono text-right">{scope.excluded[c.id]}개</span>
        <span>{c.reason}</span>
      </div>
    ))}
    {scope.serverSkipped > 0 && (
      <div className={scopeRow}>
        <span className="text-zinc-700 dark:text-zinc-300">서버 검증 제외</span>
        <span className="font-mono text-right">{scope.serverSkipped}개</span>
        <span>허용되지 않는 경로·중복 경로·크기 초과</span>
      </div>
    )}
    <div className={scopeRow}>
      <span className="text-zinc-700 dark:text-zinc-300">{TEST_POLICY.label}</span>
      <span className="font-mono text-right">{scope.testFiles}개</span>
      <span>{scope.includeTests ? '정적 분석 포함 (전체 점검)' : '정적 분석 제외 · 비밀키 탐지는 포함'}</span>
    </div>
  </div>
);

type ScanFinding = UploadScanResult['findings'][number];
const enginesOf = (f: ScanFinding) => f.engines?.length ? f.engines : [f.tool];
const fmtDuration = (ms?: number) => (ms == null ? '-' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}초`);
const chevron = 'w-4 h-4 shrink-0 mt-0.5 text-zinc-400 transition-transform';

/** One finding; `lineOnly` drops the title when it sits under a group that already shows it. */
const FindingRow: React.FC<{ f: ScanFinding; status: string; aside: boolean; lineOnly?: boolean }> = ({ f, status, aside, lineOnly }) => (
  <li className={aside ? 'opacity-50' : undefined}>
    <details className="py-2.5 group/row">
      <summary className="flex items-start gap-3 cursor-pointer list-none">
        <ChevronRight className={`${chevron} group-open/row:rotate-90`} />
        {!lineOnly && <Badge variant={sevVariant(f.severity) as any} className="shrink-0">{f.severity}</Badge>}
        <div className="min-w-0 flex-1">
          {!lineOnly && <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">{f.title}</div>}
          <div className="text-xs text-zinc-500 font-mono truncate">
            {lineOnly ? f.lineNumber : `${f.filePath} · ${f.lineNumber} · ${enginesOf(f).join(' + ')}`}{status !== '신규' ? ` · ${status}` : ''}
            {lineOnly && f.codeSnippet ? <span className="text-zinc-400"> — {f.codeSnippet}</span> : null}
          </div>
          {!lineOnly && f.kisa && (
            <div className="text-[11px] text-sky-700 dark:text-sky-400 truncate">KISA CR{f.kisa.id} {f.kisa.name}{f.cwe ? ` · ${f.cwe}` : ''}</div>
          )}
        </div>
      </summary>
      <div className="mt-2 ml-7 space-y-2 text-xs">
        {f.codeSnippet && (
          <pre className="p-2 rounded bg-zinc-50 dark:bg-white/[0.04] border border-zinc-200/80 dark:border-white/[0.08] whitespace-pre-wrap break-all">{f.codeSnippet}</pre>
        )}
        <p className="text-zinc-600 dark:text-zinc-400 whitespace-pre-line">{f.description}</p>
        <p className="text-emerald-700 dark:text-emerald-400 whitespace-pre-line">{f.remediationGuide}</p>
      </div>
    </details>
  </li>
);

const ResultPanel: React.FC<{
  result: UploadScanResult;
  author: string;
  diff?: ScanDiff;
  /** In the history side panel the sheet header already shows name, date and run id. */
  inSheet?: boolean;
  onNavigate: (menu: ActiveMenu, filter?: any) => void;
}> = ({ result, author, diff, inSheet, onNavigate }) => {
  const statusById = useStatusById();
  const isAside = (f: { id: string; status?: string }) => SET_ASIDE_STATUSES.has(statusOf(f, statusById));
  const setAside = result.findings.filter(isAside).length;
  const openFindings = useMemo(() => result.findings.filter((f) => !isAside(f)), [result, statusById]); // eslint-disable-line react-hooks/exhaustive-deps
  const checklist = useKisaChecklist(result.projectId);
  const sortedFindings = useMemo(
    () => [...result.findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)),
    [result],
  );
  const [tab, setTab] = useState('findings');
  const [sev, setSev] = useState<string | null>(null);
  const [tool, setTool] = useState('');
  const [state, setState] = useState<'all' | 'open' | 'aside'>('all');
  const [q, setQ] = useState('');
  const [kisa, setKisa] = useState<string | null>(null); // KISA item id from the checklist's 「탐지 N건」
  const [grouped, setGrouped] = useState(true);
  const [shown, setShown] = useState(PAGE);
  const tools = useMemo(() => Array.from(new Set(result.findings.flatMap(enginesOf))).sort(), [result]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return sortedFindings.filter((f) =>
      (!sev || f.severity === sev) &&
      (!tool || enginesOf(f).includes(tool)) &&
      (state === 'all' || (state === 'aside') === isAside(f)) &&
      (!kisa || f.kisa?.id === kisa) &&
      (!needle || `${f.title} ${f.filePath} ${f.cwe || ''} ${f.kisa ? 'CR' + f.kisa.id + ' ' + f.kisa.name : ''}`.toLowerCase().includes(needle)),
    );
  }, [sortedFindings, sev, tool, state, q, kisa, statusById]); // eslint-disable-line react-hooks/exhaustive-deps
  // Same rule in the same file → one row with its lines underneath (first-seen order keeps severity sort).
  const groups = useMemo(() => {
    const m = new Map<string, ScanFinding[]>();
    for (const f of filtered) {
      const k = grouped ? `${f.title}\u0000${f.filePath}` : f.id;
      m.set(k, [...(m.get(k) || []), f]);
    }
    return [...m.values()];
  }, [filtered, grouped]);
  useEffect(() => setShown(PAGE), [sev, tool, state, q, kisa, grouped, result]);
  const filtering = !!(sev || tool || state !== 'all' || q.trim() || kisa);
  const clearFilters = () => { setSev(null); setTool(''); setState('all'); setQ(''); setKisa(null); };
  const showKisaFindings = (id: string) => { clearFilters(); setState('open'); setKisa(id); setTab('findings'); };
  const hasRepeats = groups.length < filtered.length || !grouped;
  const row = (f: ScanFinding, lineOnly?: boolean) => (
    <FindingRow key={f.id} f={f} status={statusOf(f, statusById)} aside={isAside(f)} lineOnly={lineOnly} />
  );
  const unit = grouped ? '개 항목' : '건';
  return (
      <div className={`${card} space-y-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {!inSheet && <div className="font-semibold text-zinc-900 dark:text-white">점검 결과 · {result.projectName}</div>}
            <div className="text-sm text-zinc-700 dark:text-zinc-300">
              조치 대상 <b className="text-zinc-900 dark:text-white">{openFindings.length}건</b>
              {setAside > 0 && <span className="text-zinc-500"> · 오탐·예외 승인 {setAside}건 제외</span>}
              {diff && <span className="text-zinc-500"> · 직전 회차 대비 신규 {diff.added} · 해결 {diff.resolved} · 유지 {diff.persisting}</span>}
            </div>
            <div className="text-xs text-zinc-500">
              {result.filesWritten}개 파일 검사
              {result.scope && (
                <> · <button type="button" className={linkBtn} onClick={() => setTab('scope')}>제외 {totalExcluded(result.scope)}개</button></>
              )}
              {' · '}{fmtDuration(result.metrics?.executionDurationMs)}
              {!inSheet && result.run?.id && <span className="font-mono text-zinc-400"> · {result.run.id}</span>}
            </div>
            {!!(result.reconciled?.resolved || result.reconciled?.reopened) && (
              <div className="text-xs text-emerald-700 dark:text-emerald-400">
                취약점·결함 관리 반영: 자동 해결 {result.reconciled.resolved}건 · 재오픈 {result.reconciled.reopened}건
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => openUploadScanReport(result, author, diff, statusById, checklist.data)}>
              <FileText className="w-4 h-4 mr-1.5" /> 보고서 보기
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadUploadScanReport(result, author, diff, statusById, checklist.data)}>
              <Download className="w-4 h-4 mr-1.5" /> 보고서 다운로드
            </Button>
            <Button size="sm" variant="outline" onClick={() => onNavigate('findings', { search: result.projectName })}>
              <ShieldAlert className="w-4 h-4 mr-1.5" /> 취약점·결함 관리에서 보기
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {SEVERITY_ORDER.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={sev === s}
              title={sev === s ? '심각도 필터 해제' : `${s}만 보기`}
              onClick={() => { setSev((cur) => (cur === s ? null : s)); setTab('findings'); }}
              className={`text-left rounded-lg border p-3 transition-colors hover:bg-zinc-50 dark:hover:bg-white/[0.04] ${sev === s ? 'border-sky-500 ring-1 ring-sky-500' : 'border-zinc-200/80 dark:border-white/[0.08]'}`}
            >
              <Badge variant={sevVariant(s) as any}>{s}</Badge>
              <div className="text-2xl font-bold font-mono mt-1">{result.findings.filter((f) => f.severity === s && !isAside(f)).length}</div>
            </button>
          ))}
        </div>

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="findings">결함 목록 ({sortedFindings.length})</TabsTrigger>
            <TabsTrigger value="kisa">KISA 체크리스트</TabsTrigger>
            <TabsTrigger value="scope">진단 범위</TabsTrigger>
          </TabsList>

          <TabsContent value="findings" className="space-y-3">
            {sortedFindings.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Input className="h-8 max-w-xs text-sm" placeholder="제목·파일·CWE·KISA 검색" value={q} onChange={(e) => setQ(e.target.value)} aria-label="결함 검색" />
                <select aria-label="엔진 필터" value={tool} onChange={(e) => setTool(e.target.value)}
                  className="h-8 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-transparent px-2 text-sm">
                  <option value="">전체 엔진</option>
                  {tools.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <select aria-label="처리 상태 필터" value={state} onChange={(e) => setState(e.target.value as typeof state)}
                  className="h-8 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-transparent px-2 text-sm">
                  <option value="all">전체 상태</option>
                  <option value="open">조치 대상</option>
                  <option value="aside">오탐·예외 승인</option>
                </select>
                {kisa && (
                  <button type="button" onClick={() => setKisa(null)} title="KISA 항목 필터 해제"
                    className="inline-flex items-center gap-1 h-8 rounded-md border border-sky-500 px-2 text-sm text-sky-700 dark:text-sky-400">
                    KISA CR{kisa} <X className="w-3.5 h-3.5" />
                  </button>
                )}
                {hasRepeats && (
                  <label className="flex items-center gap-1.5 text-sm text-zinc-600 dark:text-zinc-400 cursor-pointer">
                    <input type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> 같은 규칙 묶기
                  </label>
                )}
                {filtering && <button type="button" className={linkBtn} onClick={clearFilters}>필터 초기화</button>}
                <span className="text-xs text-zinc-500 ml-auto">
                  {filtering ? `${filtered.length} / ${sortedFindings.length}건` : `${sortedFindings.length}건`}
                  {grouped && groups.length < filtered.length && ` · ${groups.length}개 항목`}
                </span>
              </div>
            )}

            {sortedFindings.length === 0 ? (
              <p className="text-sm text-emerald-600">탐지된 결함이 없습니다.</p>
            ) : filtered.length === 0 ? (
              <p className="text-sm text-zinc-500">조건에 맞는 결함이 없습니다. <button type="button" className={linkBtn} onClick={clearFilters}>필터 초기화</button></p>
            ) : (
              <>
              <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {groups.slice(0, shown).map((g) => g.length === 1 ? row(g[0]) : (
                  <li key={g[0].id}>
                    <details className="py-2.5 group/grp">
                      <summary className="flex items-start gap-3 cursor-pointer list-none">
                        <ChevronRight className={`${chevron} group-open/grp:rotate-90`} />
                        <Badge variant={sevVariant(g[0].severity) as any} className="shrink-0">{g[0].severity}</Badge>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">{g[0].title}</div>
                          <div className="text-xs text-zinc-500 font-mono truncate">
                            {g[0].filePath} · <b className="text-zinc-700 dark:text-zinc-300">{g.length}곳</b> ({g.slice(0, 5).map((f) => (f.lineNumber || '').replace('Line ', '')).join(', ')}{g.length > 5 ? ' …' : ''}행) · {Array.from(new Set(g.flatMap(enginesOf))).join(' + ')}
                          </div>
                          {g[0].kisa && (
                            <div className="text-[11px] text-sky-700 dark:text-sky-400 truncate">KISA CR{g[0].kisa.id} {g[0].kisa.name}{g[0].cwe ? ` · ${g[0].cwe}` : ''}</div>
                          )}
                        </div>
                      </summary>
                      <ul className="ml-7 mt-1 pl-3 border-l border-zinc-200 dark:border-white/[0.08] divide-y divide-zinc-100 dark:divide-white/[0.06]">
                        {g.map((f) => row(f, true))}
                      </ul>
                    </details>
                  </li>
                ))}
              </ul>
              {groups.length > shown && (
                <Button variant="outline" size="sm" className="w-full" onClick={() => setShown((n) => n + PAGE)}>
                  더 보기 ({shown} / {groups.length}{unit} 표시 중)
                </Button>
              )}
              </>
            )}
          </TabsContent>

          <TabsContent value="kisa">
            <p className="text-xs text-zinc-500 mb-3">구현단계 49개 항목 · 항목별 Y/N/N/A 판정</p>
            <KisaChecklistPanel checklist={checklist} open={openFindings} onShowFindings={showKisaFindings} />
          </TabsContent>

          <TabsContent value="scope">
            {result.scope ? (
              <ScopeDetails scope={result.scope} scanned={result.filesWritten} />
            ) : (
              <p className="text-xs text-zinc-500">{result.filesWritten}개 파일 검사{result.skipped.length > 0 ? ` · 서버에서 제외된 파일 ${result.skipped.length}개 (경로·크기 제한)` : ''}</p>
            )}
          </TabsContent>
        </Tabs>
      </div>
  );
};

type Snapshot = UploadScanSnapshotMeta & { payload: UploadScanResult };

/** Current triage status per finding id, from 취약점·결함 관리. */
function useStatusById(): StatusById {
  const { findings } = useDevSecOps();
  return useMemo(() => new Map(findings.map((f) => [f.id, f.status])), [findings]);
}

const UploadScanHistory: React.FC<{ onNavigate: (menu: ActiveMenu, filter?: any) => void }> = ({ onNavigate }) => {
  const statusById = useStatusById();
  const [list, setList] = useState<UploadScanSnapshotMeta[] | null>(null);
  const [project, setProject] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Snapshot | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const cache = useRef(new Map<string, Snapshot>());

  const load = () => {
    setList(null);
    api.listUploadScans().then(setList).catch((err) => { setList([]); toast.error(err?.message); });
  };
  useEffect(load, []);

  const projects = useMemo(
    () => Array.from(new Map((list || []).map((s) => [s.projectId, s.projectName])).entries()),
    [list],
  );
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list || []).filter(
      (s) => (!project || s.projectId === project) && (!q || `${s.projectName} ${s.actor} ${s.runId}`.toLowerCase().includes(q)),
    );
  }, [list, project, query]);

  const withSnapshot = async (runId: string, fn: (s: Snapshot) => void | Promise<void>, onError?: () => void) => {
    setBusyId(runId);
    try {
      let snap = cache.current.get(runId);
      if (!snap) {
        snap = await api.getUploadScan(runId);
        cache.current.set(runId, snap);
      }
      await fn(snap);
    } catch (err: any) {
      onError?.();
      toast.error(err?.message || '점검 결과를 불러오지 못했습니다.');
    } finally {
      setBusyId(null);
    }
  };

  const th = 'px-3 py-2 text-left text-[11px] font-semibold text-zinc-500 whitespace-nowrap';
  const td = 'px-3 py-2 align-middle whitespace-nowrap';

  return (
    <div className="space-y-4">
      <div className={`${card} space-y-3`}>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="점검 대상 필터"
            className="h-9 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-transparent px-2 text-sm"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">전체 대상 ({projects.length})</option>
            {projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Input className="max-w-xs" placeholder="대상·실행자·점검 ID 검색" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button variant="outline" size="sm" onClick={load}><RefreshCw className="w-4 h-4 mr-1.5" /> 새로고침</Button>
          <span className="text-xs text-zinc-500 ml-auto">{rows.length}건</span>
        </div>

        {list === null ? (
          <div className="text-sm text-zinc-500 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> 불러오는 중…</div>
        ) : rows.length === 0 ? (
          <p className="text-sm text-zinc-500">점검 이력이 없습니다. 이력은 이 기능 배포 이후 실행한 점검부터 저장됩니다.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-zinc-200/80 dark:border-white/[0.08]">
                <tr>
                  <th className={th}>점검 일시</th>
                  <th className={th}>대상</th>
                  <th className={th}>실행자</th>
                  <th className={th}>파일</th>
                  {SEVERITY_ORDER.slice(0, 4).map((s) => <th key={s} className={th}>{s}</th>)}
                  <th className={th}>전체</th>
                  <th className={th}>직전 회차 대비</th>
                  <th className={th}><span className="sr-only">작업</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
                {rows.map((s) => (
                  <tr
                    key={s.runId}
                    tabIndex={0}
                    aria-label={`${s.projectName} 점검 결과 열기`}
                    onClick={() => withSnapshot(s.runId, setSelected)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); withSnapshot(s.runId, setSelected); } }}
                    className={`cursor-pointer hover:bg-zinc-50 dark:hover:bg-white/[0.04] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-500 ${selected?.runId === s.runId ? 'bg-sky-50 dark:bg-sky-500/10' : ''}`}
                  >
                    <td className={td}>
                      <div>{new Date(s.createdAt).toLocaleString('ko-KR')}</div>
                      <div className="text-[11px] text-zinc-400 font-mono">{s.runId}</div>
                    </td>
                    <td className={td}>{s.projectName}</td>
                    <td className={td}>{s.actor}</td>
                    <td className={`${td} font-mono`}>{s.summary.filesScanned}</td>
                    {SEVERITY_ORDER.slice(0, 4).map((sev) => (
                      <td key={sev} className={`${td} font-mono`}>
                        {s.summary.counts[sev] ? <Badge variant={sevVariant(sev) as any}>{s.summary.counts[sev]}</Badge> : <span className="text-zinc-300">0</span>}
                      </td>
                    ))}
                    <td className={`${td} font-mono font-semibold`}>{s.summary.total}</td>
                    <td className={`${td} text-xs`}>
                      {s.summary.diff ? (
                        <span>
                          <span className="text-rose-600">신규 {s.summary.diff.added}</span>
                          {' · '}<span className="text-emerald-600">해결 {s.summary.diff.resolved}</span>
                          {' · '}<span className="text-zinc-500">유지 {s.summary.diff.persisting}</span>
                        </span>
                      ) : <span className="text-zinc-400">최초 점검</span>}
                    </td>
                    <td className={`${td} text-right`}>
                      {/* Row click opens the result; the report buttons must not also open it. */}
                      <div className="inline-flex gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="결과 보기"
                          onClick={() => withSnapshot(s.runId, setSelected)}>
                          {busyId === s.runId ? <Loader2 className="w-4 h-4 animate-spin" /> : <Eye className="w-4 h-4" />}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="보고서 보기"
                          onClick={() => { const win = reserveReportWindow(); withSnapshot(s.runId, async (x) => openUploadScanReport(x.payload, x.actor, x.summary.diff, statusById, await api.getKisaChecklist(x.projectId).catch(() => null), win), () => win?.close()); }}>
                          <FileText className="w-4 h-4" />
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="보고서 다운로드"
                          onClick={() => withSnapshot(s.runId, async (x) => downloadUploadScanReport(x.payload, x.actor, x.summary.diff, statusById, await api.getKisaChecklist(x.projectId).catch(() => null)))}>
                          <Download className="w-4 h-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Sheet open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <SheetContent side="right" className="w-full sm:max-w-3xl lg:max-w-5xl overflow-y-auto">
          {selected && (
            <>
              <SheetHeader className="mb-3 pr-8">
                <SheetTitle>{selected.projectName}</SheetTitle>
                <SheetDescription>
                  {new Date(selected.createdAt).toLocaleString('ko-KR')} · {selected.actor} · <span className="font-mono">{selected.runId}</span>
                </SheetDescription>
              </SheetHeader>
              <ResultPanel
                result={selected.payload}
                author={selected.actor}
                diff={selected.summary.diff}
                inSheet
                onNavigate={(menu, filter) => { setSelected(null); onNavigate(menu, filter); }}
              />
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
};
