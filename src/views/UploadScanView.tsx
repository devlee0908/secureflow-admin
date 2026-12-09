import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { api, UploadScanResult, UploadScanSnapshotMeta } from '@/services/api';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useDevSecOps } from '@/context/DevSecOpsContext';
import { openUploadScanReport, downloadUploadScanReport, SEVERITY_ORDER, type ScanDiff } from '@/lib/uploadScanReport';
import type { ActiveMenu } from '@/components/layout/Sidebar';
import { readZip } from '@/lib/unzip';
import { UploadScanProgress, applyProgress, initialSteps, type ScanSteps, type StepState, type StepStatus } from './UploadScanProgress';
import { FolderUp, FileUp, FileArchive, Loader2, ScanSearch, FileText, Download, ShieldAlert, X, RefreshCw, Eye } from 'lucide-react';
import { toast } from 'sonner';

const SCAN_TYPES = ['소스코드 정적 분석', '의존성 취약점 분석', '비밀정보 탐지', '설정 오류 분석'];
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '.cache', 'vendor', '__pycache__', '.venv', 'venv', 'target']);
const TEXT_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'java', 'kt', 'php', 'rb', 'cs', 'c', 'cc', 'cpp', 'h', 'hpp',
  'swift', 'rs', 'scala', 'vue', 'svelte', 'html', 'sql', 'sh', 'json', 'yaml', 'yml', 'tf', 'tfvars', 'toml', 'xml',
  'gradle', 'properties', 'lock', 'mod', 'sum', 'txt', 'cfg', 'ini',
]);
const SPECIAL_NAMES = /^(dockerfile|gemfile|pipfile|makefile|\.env.*)$/i;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 2000;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // server body cap is 25MB incl. JSON overhead

type Picked = { path: string; file: File };

const relPathOf = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

function isScannable(path: string, size: number) {
  if (size > MAX_FILE_BYTES) return false;
  const parts = path.split('/');
  if (parts.some((p) => IGNORED_DIRS.has(p))) return false;
  const name = parts[parts.length - 1];
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return SPECIAL_NAMES.test(name) || TEXT_EXTS.has(ext);
}

const card = 'p-4 rounded-xl bg-white dark:bg-[#0f0f11] border border-zinc-200/80 dark:border-white/[0.08]';

const sevVariant = (s: string) =>
  s === '치명적' || s === '높음' ? 'danger' : s === '중간' ? 'warning' : s === '낮음' ? 'info' : 'neutral';

export const UploadScanView: React.FC<{ onNavigate: (menu: ActiveMenu, filter?: any) => void }> = ({ onNavigate }) => {
  const { currentUser, invalidateCache } = useDevSecOps();
  const [projectName, setProjectName] = useState('');
  const [picked, setPicked] = useState<Picked[]>([]);
  const [ignoredCount, setIgnoredCount] = useState(0);
  const [scanTypes, setScanTypes] = useState<string[]>(SCAN_TYPES);
  const [engines, setEngines] = useState<{ semgrep: boolean; osvScanner: boolean; gitleaks?: boolean } | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [result, setResult] = useState<UploadScanResult | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const [isUnzipping, setIsUnzipping] = useState(false);
  const [progress, setProgress] = useState<{ steps: ScanSteps; startedAt: number; endedAt?: number } | null>(null);

  useEffect(() => {
    api.getScanEngines().then(setEngines);
  }, []);

  const tooMany = (n: number) => {
    if (n <= MAX_FILES) return false;
    toast.error(`점검 가능한 파일이 ${n}개입니다. 최대 ${MAX_FILES}개까지 업로드할 수 있습니다.`);
    return true;
  };

  const applyPicked = (ok: Picked[], ignored: number, defaultName?: string) => {
    setPicked(ok);
    setIgnoredCount(ignored);
    setResult(null);
    setProgress(null);
    if (!projectName && defaultName) setProjectName(defaultName);
  };

  const handlePick = (list: FileList | null) => {
    if (!list) return;
    const all = Array.from(list).map((file) => ({ path: relPathOf(file), file }));
    const ok = all.filter((p) => isScannable(p.path, p.file.size));
    if (tooMany(ok.length)) return;
    applyPicked(ok, all.length - ok.length, all[0]?.path.includes('/') ? all[0].path.split('/')[0] : undefined);
  };

  // ZIP is unpacked in the browser and fed through the same filters as a folder upload.
  const handleZip = async (zip: File | undefined) => {
    if (!zip) return;
    setIsUnzipping(true);
    try {
      const { entries, skipped } = readZip(await zip.arrayBuffer());
      const wanted = entries.filter((e) => isScannable(e.path, e.size)); // declared size, checked before inflating
      if (tooMany(wanted.length)) return;
      const total = wanted.reduce((n, e) => n + e.size, 0);
      if (total > MAX_TOTAL_BYTES) {
        toast.error(`압축 해제 후 소스 용량이 ${(total / 1048576).toFixed(1)}MB입니다. 최대 ${MAX_TOTAL_BYTES / 1048576}MB까지 점검할 수 있습니다.`);
        return;
      }
      const unsupported = skipped.length;
      const ok: Picked[] = [];
      for (const e of wanted) {
        try {
          ok.push({ path: e.path, file: new File([(await e.read()) as BlobPart], e.path.split('/').pop()!) });
        } catch {
          skipped.push({ path: e.path, reason: '압축 해제 실패' });
        }
      }
      applyPicked(ok, entries.length - ok.length + unsupported, zip.name.replace(/\.zip$/i, ''));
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
      const res = await api.uploadSourceScan({ projectName: projectName || '업로드 소스코드', scanTypes, files }, (ev) => {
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
        subtitle="소스코드 폴더를 업로드하면 SAST·의존성·비밀정보·설정 오류를 진단하고 보고서를 생성합니다. 업로드 파일은 점검 직후 서버에서 삭제됩니다."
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

          <div className="flex flex-wrap gap-2">
            <input ref={(el) => { folderRef.current = el; el?.setAttribute('webkitdirectory', ''); /* not in React typings */ }} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
            <input ref={filesRef} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
            <input ref={zipRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => { handleZip(e.target.files?.[0]); e.target.value = ''; }} />
            <Button variant="outline" onClick={() => folderRef.current?.click()} disabled={isScanning || isUnzipping}>
              <FolderUp className="w-4 h-4 mr-1.5" /> 폴더 선택
            </Button>
            <Button variant="outline" onClick={() => filesRef.current?.click()} disabled={isScanning || isUnzipping}>
              <FileUp className="w-4 h-4 mr-1.5" /> 파일 선택
            </Button>
            <Button variant="outline" onClick={() => zipRef.current?.click()} disabled={isScanning || isUnzipping}>
              {isUnzipping ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <FileArchive className="w-4 h-4 mr-1.5" />} ZIP 선택
            </Button>
            {picked.length > 0 && (
              <Button variant="ghost" onClick={() => { setPicked([]); setIgnoredCount(0); setResult(null); setProgress(null); }} disabled={isScanning}>
                <X className="w-4 h-4 mr-1" /> 선택 해제
              </Button>
            )}
          </div>

          <div className="text-xs text-zinc-500" aria-live="polite">
            {picked.length > 0
              ? `점검 대상 ${picked.length}개 파일 (${(totalBytes / 1024).toFixed(0)}KB)` + (ignoredCount ? ` · 제외 ${ignoredCount}개 (node_modules·바이너리·512KB 초과 등)` : '')
              : '선택된 파일이 없습니다. 소스코드 최상위 폴더 또는 ZIP 파일을 선택하세요.'}
          </div>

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

          <Button onClick={handleScan} disabled={isScanning || picked.length === 0}>
            {isScanning ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <ScanSearch className="w-4 h-4 mr-1.5" />}
            {isScanning ? '점검 중…' : '취약점 점검 시작'}
          </Button>
        </div>

        <div className={`${card} space-y-3`}>
          <div className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">진단 엔진</div>
          <EngineRow label="내장 규칙 엔진" desc="SAST·Secret·SCA·IaC 패턴" on />
          <EngineRow label="Semgrep CE" desc="AST·Taint(데이터 흐름) 정적 분석" on={engines?.semgrep} hint="pip install semgrep" />
          <EngineRow label="OSV-Scanner" desc="실제 CVE/GHSA DB 의존성 대조" on={engines?.osvScanner} hint="winget install Google.OSVScanner" />
          <EngineRow label="Gitleaks" desc="150+ 종 비밀키·토큰 탐지" on={engines?.gitleaks} hint="winget install Gitleaks.Gitleaks" />
          <p className="text-[11px] text-zinc-400">미설치 엔진은 건너뛰고 내장 엔진으로 점검합니다. 설치 후 서버를 재시작하세요.</p>
        </div>
      </div>

      {progress && <UploadScanProgress className={card} steps={progress.steps} startedAt={progress.startedAt} endedAt={progress.endedAt} />}
      {result && <ResultPanel result={result} author={currentUser.name} onNavigate={onNavigate} />}
        </TabsContent>
        <TabsContent value="history">
          <UploadScanHistory onNavigate={onNavigate} />
        </TabsContent>
      </Tabs>
    </div>
  );
};

const EngineRow: React.FC<{ label: string; desc: string; on?: boolean; hint?: string }> = ({ label, desc, on, hint }) => (
  <div className="flex items-start justify-between gap-2">
    <div>
      <div className="text-sm font-medium">{label}</div>
      <div className="text-[11px] text-zinc-500">{desc}</div>
      {!on && hint && <code className="text-[11px] text-zinc-400">{hint}</code>}
    </div>
    <Badge variant={on ? 'success' : 'neutral'} className="shrink-0 whitespace-nowrap">{on ? '사용' : '미설치'}</Badge>
  </div>
);

const ResultPanel: React.FC<{
  result: UploadScanResult;
  author: string;
  diff?: ScanDiff;
  onNavigate: (menu: ActiveMenu, filter?: any) => void;
}> = ({ result, author, diff, onNavigate }) => {
  const sortedFindings = useMemo(
    () => [...result.findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)),
    [result],
  );
  return (
      <div className={`${card} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-zinc-900 dark:text-white">점검 결과 · {result.projectName}</div>
            <div className="text-xs text-zinc-500 font-mono">
              {result.run?.id} · {result.filesWritten}개 파일 · {result.metrics?.executionDurationMs ?? '-'}ms
              {diff && ` · 직전 회차 대비 신규 ${diff.added} · 해결 ${diff.resolved} · 유지 ${diff.persisting}`}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => openUploadScanReport(result, author, diff)}>
              <FileText className="w-4 h-4 mr-1.5" /> 보고서 보기
            </Button>
            <Button size="sm" variant="outline" onClick={() => downloadUploadScanReport(result, author, diff)}>
              <Download className="w-4 h-4 mr-1.5" /> 보고서 다운로드
            </Button>
            <Button size="sm" variant="outline" onClick={() => onNavigate('findings')}>
              <ShieldAlert className="w-4 h-4 mr-1.5" /> 취약점·결함 관리에서 보기
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {SEVERITY_ORDER.map((s) => (
            <div key={s} className="rounded-lg border border-zinc-200/80 dark:border-white/[0.08] p-3">
              <Badge variant={sevVariant(s) as any}>{s}</Badge>
              <div className="text-2xl font-bold font-mono mt-1">{result.findings.filter((f) => f.severity === s).length}</div>
            </div>
          ))}
        </div>

        {sortedFindings.length === 0 ? (
          <p className="text-sm text-emerald-600">탐지된 결함이 없습니다.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-white/[0.06]">
            {sortedFindings.map((f) => (
              <li key={f.id}>
                <details className="py-2.5 group">
                  <summary className="flex items-start gap-3 cursor-pointer list-none">
                    <Badge variant={sevVariant(f.severity) as any} className="shrink-0">{f.severity}</Badge>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">{f.title}</div>
                      <div className="text-xs text-zinc-500 font-mono truncate">{f.filePath} · {f.lineNumber} · {f.tool}</div>
                      {f.kisa && (
                        <div className="text-[11px] text-sky-700 dark:text-sky-400 truncate">KISA {f.kisa.id} {f.kisa.name}{f.cwe ? ` · ${f.cwe}` : ''}</div>
                      )}
                    </div>
                  </summary>
                  <div className="mt-2 ml-14 space-y-2 text-xs">
                    {f.codeSnippet && (
                      <pre className="p-2 rounded bg-zinc-50 dark:bg-white/[0.04] border border-zinc-200/80 dark:border-white/[0.08] whitespace-pre-wrap break-all">{f.codeSnippet}</pre>
                    )}
                    <p className="text-zinc-600 dark:text-zinc-400 whitespace-pre-line">{f.description}</p>
                    <p className="text-emerald-700 dark:text-emerald-400 whitespace-pre-line">{f.remediationGuide}</p>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}

        {result.skipped.length > 0 && (
          <p className="text-xs text-zinc-500">서버에서 제외된 파일 {result.skipped.length}개 (경로·크기 제한)</p>
        )}
      </div>
  );
};

type Snapshot = UploadScanSnapshotMeta & { payload: UploadScanResult };

const UploadScanHistory: React.FC<{ onNavigate: (menu: ActiveMenu, filter?: any) => void }> = ({ onNavigate }) => {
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

  const withSnapshot = async (runId: string, fn: (s: Snapshot) => void) => {
    setBusyId(runId);
    try {
      let snap = cache.current.get(runId);
      if (!snap) {
        snap = await api.getUploadScan(runId);
        cache.current.set(runId, snap);
      }
      fn(snap);
    } catch (err: any) {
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
                  <tr key={s.runId} className={selected?.runId === s.runId ? 'bg-zinc-50 dark:bg-white/[0.03]' : ''}>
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
                      <div className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="결과 보기"
                          onClick={() => withSnapshot(s.runId, setSelected)}>
                          {busyId === s.runId ? <Loader2 className="w-4 h-4 animate-spin" /> : <Eye className="w-4 h-4" />}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="보고서 보기"
                          onClick={() => withSnapshot(s.runId, (x) => openUploadScanReport(x.payload, x.actor, x.summary.diff))}>
                          <FileText className="w-4 h-4" />
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busyId === s.runId} aria-label="보고서 다운로드"
                          onClick={() => withSnapshot(s.runId, (x) => downloadUploadScanReport(x.payload, x.actor, x.summary.diff))}>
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

      {selected && (
        <ResultPanel result={selected.payload} author={selected.actor} diff={selected.summary.diff} onNavigate={onNavigate} />
      )}
    </div>
  );
};
