// One definition of the upload-scan scope, shared by the file picker, the criteria dialog,
// the result panel and the report, so their wording never drifts apart.

// Exclusion is by file type, not size: minified/generated files are skipped even when small,
// lockfiles are always kept (OSV-Scanner needs exact versions), other sources are kept up to 2MB.
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_LOCKFILE_BYTES = 10 * 1024 * 1024; // same as the server's per-file ceiling

export type ExcludeCategory = 'deps' | 'build' | 'tools' | 'generated' | 'oversize' | 'large' | 'unsupported' | 'zip';

export const EXCLUDE_CATEGORIES: { id: ExcludeCategory; label: string; examples: string; handling: string; reason: string; legacy?: boolean }[] = [
  { id: 'deps', label: '외부 라이브러리', examples: 'node_modules, vendor, .venv', handling: '정적 분석 제외', reason: '직접 작성한 코드가 아님. 의존성 점검(SCA)으로 알려진 취약점 버전을 확인' },
  { id: 'build', label: '빌드 결과물', examples: 'dist, build, target, coverage', handling: '제외', reason: '원본 소스에서 자동 생성됨. 원본을 점검하므로 중복 탐지 방지' },
  { id: 'tools', label: '버전관리·도구 폴더', examples: '.git, .idea, .vscode', handling: '제외', reason: '소스코드가 아닌 도구 설정과 이력' },
  { id: 'generated', label: '압축·자동 생성 파일', examples: '*.min.js, *.bundle.js, *.chunk.js, *.map', handling: '제외', reason: '사람이 수정하는 소스가 아니며 오탐 위주. 원본 소스를 점검' },
  { id: 'oversize', label: '2MB 초과 파일', examples: '잠금 파일은 10MB까지 포함', handling: '제외', reason: '데이터·자동 생성 파일로 추정. 직접 작성한 소스라면 나누어 점검 필요' },
  { id: 'large', label: '512KB 초과 파일', examples: '이전 기준', handling: '제외', reason: '이전 기준(512KB)으로 제외된 파일', legacy: true },
  { id: 'unsupported', label: '소스가 아닌 형식', examples: '이미지, PDF, 실행 파일, 문서', handling: '제외', reason: '텍스트 소스코드가 아님' },
  { id: 'zip', label: 'ZIP에서 읽지 못한 항목', examples: '암호화·ZIP64·해제 실패', handling: '제외', reason: '압축을 풀 수 없음' },
];

/** Categories whose file names are worth showing: something important may be hiding there. */
export const REVIEWABLE: ExcludeCategory[] = ['oversize', 'unsupported'];

const GENERATED = /\.(min|bundle|chunk)\.(js|mjs|cjs)$|\.map$/i;
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'composer.lock', 'gemfile.lock',
  'poetry.lock', 'pipfile.lock', 'uv.lock', 'cargo.lock', 'go.sum', 'gradle.lockfile', 'packages.lock.json', 'pubspec.lock',
]);

export const TEST_POLICY = {
  label: '테스트 코드',
  examples: 'test/, tests/, __tests__/, *.test.*, *.spec.*, *_test.go, FooTest.java',
  reason: '운영에 배포되지 않으며 의도적인 위험 코드가 많아 오탐 위주. 기관 정책에 따라 포함 여부를 선택',
};

const DIR_CATEGORY: Record<string, ExcludeCategory> = {
  node_modules: 'deps', vendor: 'deps', bower_components: 'deps', '.venv': 'deps', venv: 'deps', Pods: 'deps',
  dist: 'build', build: 'build', target: 'build', '.next': 'build', '.nuxt': 'build', coverage: 'build',
  '.cache': 'build', __pycache__: 'build', '.gradle': 'build',
  '.git': 'tools', '.svn': 'tools', '.hg': 'tools', '.idea': 'tools', '.vscode': 'tools',
};

const SOURCE_EXTS = new Set([
  // application code
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'java', 'kt', 'kts', 'groovy', 'scala', 'php', 'rb', 'cs', 'vb', 'fs',
  'c', 'cc', 'cpp', 'h', 'hpp', 'm', 'mm', 'swift', 'rs', 'dart', 'lua', 'pl', 'pm', 'r', 'ex', 'exs', 'erl',
  // server-side views and templates
  'jsp', 'jspx', 'jspf', 'tag', 'asp', 'aspx', 'ascx', 'ashx', 'asmx', 'cshtml', 'vbhtml', 'razor',
  'html', 'htm', 'vue', 'svelte', 'ejs', 'hbs', 'handlebars', 'mustache', 'twig', 'erb', 'haml', 'pug', 'njk', 'ftl', 'vm',
  // scripts, queries, schemas
  'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'sql', 'graphql', 'gql', 'proto',
  // config, build and infrastructure
  'json', 'yaml', 'yml', 'xml', 'toml', 'ini', 'cfg', 'conf', 'config', 'properties', 'env', 'gradle', 'tf', 'tfvars', 'hcl', 'bicep',
  'csproj', 'vbproj', 'sln', 'lock', 'mod', 'sum', 'txt',
]);
const SPECIAL_NAMES = /^((docker|container)file(\..+)?|jenkinsfile|vagrantfile|gemfile|pipfile|makefile|procfile|rakefile|\.env.*|\.npmrc|\.pypirc|\.htaccess)$/i;

/** null = scanned; otherwise the exclusion category. */
export function classifyPath(path: string, size: number): ExcludeCategory | null {
  const parts = path.split('/');
  for (const p of parts.slice(0, -1)) {
    const cat = DIR_CATEGORY[p];
    if (cat) return cat;
  }
  const name = parts[parts.length - 1];
  if (GENERATED.test(name)) return 'generated';
  if (LOCKFILES.has(name.toLowerCase())) return size > MAX_LOCKFILE_BYTES ? 'oversize' : null;
  if (size > MAX_FILE_BYTES) return 'oversize';
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return SPECIAL_NAMES.test(name) || SOURCE_EXTS.has(ext) ? null : 'unsupported';
}

export type ExcludedCounts = Partial<Record<ExcludeCategory, number>>;

export interface ScanScope {
  includeTests: boolean;
  testFiles: number;
  excluded: ExcludedCounts;
  serverSkipped: number;
}

export const totalExcluded = (scope?: Pick<ScanScope, 'excluded' | 'serverSkipped'>) =>
  scope ? Object.values(scope.excluded).reduce((n, v) => n + (v || 0), 0) + scope.serverSkipped : 0;
