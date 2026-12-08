import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { api, UploadScanResult } from '@/services/api';
import { useDevSecOps } from '@/context/DevSecOpsContext';
import { openUploadScanReport, buildUploadScanReportHtml, SEVERITY_ORDER } from '@/lib/uploadScanReport';
import type { ActiveMenu } from '@/components/layout/Sidebar';
import { FolderUp, FileUp, Loader2, ScanSearch, FileText, Download, ShieldAlert, X } from 'lucide-react';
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
  const folderRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.getScanEngines().then(setEngines);
    // webkitdirectory is not in React's input typings
    folderRef.current?.setAttribute('webkitdirectory', '');
  }, []);

  const handlePick = (list: FileList | null) => {
    if (!list) return;
    const all = Array.from(list).map((file) => ({ path: relPathOf(file), file }));
    const ok = all.filter((p) => isScannable(p.path, p.file.size));
    if (ok.length > MAX_FILES) {
      toast.error(`점검 가능한 파일이 ${ok.length}개입니다. 최대 ${MAX_FILES}개까지 업로드할 수 있습니다.`);
      return;
    }
    setPicked(ok);
    setIgnoredCount(all.length - ok.length);
    setResult(null);
    if (!projectName && all[0]?.path.includes('/')) setProjectName(all[0].path.split('/')[0]);
  };

  const handleScan = async () => {
    if (picked.length === 0) return toast.error('점검할 소스코드 폴더 또는 파일을 선택하세요.');
    if (scanTypes.length === 0) return toast.error('점검 유형을 하나 이상 선택하세요.');
    setIsScanning(true);
    try {
      const files = await Promise.all(picked.map(async (p) => ({ path: p.path, content: await p.file.text() })));
      const res = await api.uploadSourceScan({ projectName: projectName || '업로드 소스코드', scanTypes, files });
      setResult(res);
      invalidateCache('findings');
      toast.success(`점검 완료: ${res.findings.length}건의 결함이 탐지되었습니다.`);
    } catch (err: any) {
      toast.error(err?.message || '업로드 점검에 실패했습니다.');
    } finally {
      setIsScanning(false);
    }
  };

  const downloadReport = () => {
    if (!result) return;
    const blob = new Blob([buildUploadScanReportHtml(result, currentUser.name)], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `보안취약점진단보고서_${result.projectName}_${new Date().toISOString().slice(0, 10)}.html`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const sortedFindings = useMemo(
    () => (result ? [...result.findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)) : []),
    [result],
  );
  const totalBytes = picked.reduce((n, p) => n + p.file.size, 0);
  const card = 'p-4 rounded-xl bg-white dark:bg-[#0f0f11] border border-zinc-200/80 dark:border-white/[0.08]';

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-200">
      <Breadcrumbs
        currentMenuTitle="소스코드 업로드 점검"
        subtitle="소스코드 폴더를 업로드하면 SAST·의존성·비밀정보·설정 오류를 진단하고 보고서를 생성합니다. 업로드 파일은 점검 직후 서버에서 삭제됩니다."
      />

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
            <input ref={folderRef} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
            <input ref={filesRef} type="file" multiple hidden onChange={(e) => { handlePick(e.target.files); e.target.value = ''; }} />
            <Button variant="outline" onClick={() => folderRef.current?.click()} disabled={isScanning}>
              <FolderUp className="w-4 h-4 mr-1.5" /> 폴더 선택
            </Button>
            <Button variant="outline" onClick={() => filesRef.current?.click()} disabled={isScanning}>
              <FileUp className="w-4 h-4 mr-1.5" /> 파일 선택
            </Button>
            {picked.length > 0 && (
              <Button variant="ghost" onClick={() => { setPicked([]); setIgnoredCount(0); setResult(null); }} disabled={isScanning}>
                <X className="w-4 h-4 mr-1" /> 선택 해제
              </Button>
            )}
          </div>

          <div className="text-xs text-zinc-500" aria-live="polite">
            {picked.length > 0
              ? `점검 대상 ${picked.length}개 파일 (${(totalBytes / 1024).toFixed(0)}KB)` + (ignoredCount ? ` · 제외 ${ignoredCount}개 (node_modules·바이너리·512KB 초과 등)` : '')
              : '선택된 파일이 없습니다. 소스코드 최상위 폴더를 선택하세요.'}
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
            {isScanning ? '점검 중… (Semgrep 사용 시 최초 1회 규칙 다운로드로 1~2분 소요)' : '취약점 점검 시작'}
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

      {result && (
        <div className={`${card} space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-zinc-900 dark:text-white">점검 결과 · {result.projectName}</div>
              <div className="text-xs text-zinc-500 font-mono">
                {result.run?.id} · {result.filesWritten}개 파일 · {result.metrics?.executionDurationMs ?? '-'}ms
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => openUploadScanReport(result, currentUser.name)}>
                <FileText className="w-4 h-4 mr-1.5" /> 보고서 보기
              </Button>
              <Button size="sm" variant="outline" onClick={downloadReport}>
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
      )}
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
