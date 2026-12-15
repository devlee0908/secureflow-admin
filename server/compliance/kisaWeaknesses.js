/**
 * 행정안전부·KISA「소프트웨어 보안약점 진단가이드(2021.11)」 구현단계 보안약점 49개 (제4장).
 * Item names and CWE ids are transcribed from each item's 참고자료 in the official guide
 * (공공데이터포털 15049185, 행정안전부_소프트웨어 보안약점 진단가이드_20211130.hwpx).
 *
 * EXTRA_CWES are NOT cited by the guide; each is a documented addition so tool output maps cleanly:
 *   - CWE-798 is the parent of the guide's CWE-259/CWE-321 (hard-coded credentials); scanners report 798.
 *   - CWE-502 for 역직렬화: the guide's reference list cites CWE-918 (SSRF) here, which does not match
 *     the item; CWE-502 is the deserialization weakness.
 */
import { KISA_CRITERIA } from './kisaCriteria.js';

export const KISA_GUIDE = '소프트웨어 보안약점 진단가이드(2021)';

const ITEMS = [
  ['입력데이터 검증 및 표현', [
    ['SQL 삽입', ['CWE-89']],
    ['코드삽입', ['CWE-94', 'CWE-95']],
    ['경로 조작 및 자원 삽입', ['CWE-99', 'CWE-22']],
    ['크로스사이트 스크립트', ['CWE-79']],
    ['운영체제 명령어 삽입', ['CWE-78']],
    ['위험한 형식 파일 업로드', ['CWE-434']],
    ['신뢰되지 않는 URL 주소로 자동접속 연결', ['CWE-601']],
    ['부적절한 XML 외부개체 참조', ['CWE-611']],
    ['XML 삽입', ['CWE-652', 'CWE-643']],
    ['LDAP 삽입', ['CWE-90']],
    ['크로스사이트 요청 위조', ['CWE-352']],
    ['서버사이드 요청 위조', ['CWE-918']],
    ['HTTP 응답분할', ['CWE-113']],
    ['정수형 오버플로우', ['CWE-190']],
    ['보안기능 결정에 사용되는 부적절한 입력값', ['CWE-807']],
    ['메모리 버퍼 오버플로우', ['CWE-119']],
    ['포맷 스트링 삽입', ['CWE-134']],
  ]],
  ['보안기능', [
    ['적절한 인증 없는 중요기능 허용', ['CWE-306']],
    ['부적절한 인가', ['CWE-285']],
    ['중요한 자원에 대한 잘못된 권한 설정', ['CWE-732']],
    ['취약한 암호화 알고리즘 사용', ['CWE-327']],
    ['암호화되지 않은 중요정보', ['CWE-312', 'CWE-319']],
    ['하드코드된 중요정보', ['CWE-259', 'CWE-321'], ['CWE-798']],
    ['충분하지 않은 키 길이 사용', ['CWE-326']],
    ['적절하지 않은 난수 값 사용', ['CWE-330']],
    ['취약한 비밀번호 허용', ['CWE-521']],
    ['부적절한 전자서명 확인', ['CWE-347']],
    ['부적절한 인증서 유효성 검증', ['CWE-295']],
    ['사용자 하드디스크에 저장되는 쿠키를 통한 정보 노출', ['CWE-539']],
    ['주석문 안에 포함된 시스템 주요정보', ['CWE-615']],
    ['솔트 없이 일방향 해쉬 함수 사용', ['CWE-759']],
    ['무결성 검사 없는 코드 다운로드', ['CWE-494']],
    ['반복된 인증시도 제한 기능 부재', ['CWE-307']],
  ]],
  ['시간 및 상태', [
    ['경쟁조건: 검사 시점과 사용 시점(TOCTOU)', ['CWE-367']],
    ['종료되지 않는 반복문 또는 재귀 함수', ['CWE-674', 'CWE-835']],
  ]],
  ['에러처리', [
    ['오류 메시지 정보노출', ['CWE-209']],
    ['오류상황 대응 부재', ['CWE-390']],
    ['부적절한 예외 처리', ['CWE-754']],
  ]],
  ['코드오류', [
    ['Null Pointer 역참조', ['CWE-476']],
    ['부적절한 자원 해제', ['CWE-404']],
    ['해제된 자원 사용', ['CWE-416']],
    ['초기화되지 않은 변수 사용', ['CWE-457']],
    ['신뢰할 수 없는 데이터의 역직렬화', [], ['CWE-502']],
  ]],
  ['캡슐화', [
    ['잘못된 세션에 의한 데이터 정보 노출', ['CWE-488', 'CWE-543']],
    ['제거되지 않고 남은 디버그 코드', ['CWE-489']],
    ['Public 메소드부터 반환된 Private 배열', ['CWE-495']],
    ['Private 배열에 Public 데이터 할당', ['CWE-496']],
  ]],
  ['API 오용', [
    ['DNS lookup에 의존한 보안결정', ['CWE-247']],
    ['취약한 API 사용', ['CWE-676', 'CWE-242', 'CWE-246', 'CWE-382']],
  ]],
];

/**
 * Items no bundled engine has a rule for (no Semgrep rule in /opt/semgrep-rules, built-in rule,
 * Gitleaks or Trivy check emits their CWE). Measured 2026-12 by grepping rule CWE tags.
 * ponytail: static list; re-measure when the Semgrep rule set changes.
 */
const NO_AUTO_RULE = new Set([
  '1-6', '1-15', '2-2', '2-12', '2-13', '2-14', '2-15', '2-16', '3-1', '3-2',
  '4-2', '4-3', '5-2', '5-3', '5-4', '6-1', '6-3', '6-4', '7-1',
]);

export const KISA_WEAKNESSES = ITEMS.flatMap(([category, items], ci) =>
  items.map(([name, cwes, extra = []], i) => ({
    id: `${ci + 1}-${i + 1}`,
    code: `CR${ci + 1}-${i + 1}`,
    category,
    name,
    cwes,
    extraCwes: extra,
    autoDetect: !NO_AUTO_RULE.has(`${ci + 1}-${i + 1}`),
  })),
);

/** 설계단계 보안요구항목 20개 (SR). Design reviews only: never auto-judged, always filled in by a person. */
const DESIGN_ITEMS = [
  ['입력데이터 검증 및 표현', [
    'DBMS 조회 및 결과 검증', 'XML 조회 및 결과 검증', '디렉토리 서비스 조회 및 결과 검증',
    '시스템 자원 접근 및 명령어 수행 입력값 검증', '웹 서비스 요청 및 결과 검증',
    '웹 기반 중요 기능 수행 요청 유효성 검증', 'HTTP 프로토콜 유효성 검증', '허용된 범위내 메모리 접근',
    '보안기능 입력값 검증', '업로드·다운로드 파일 검증',
  ]],
  ['보안기능', [
    '인증 대상 및 방식', '인증 수행 제한', '비밀번호 관리', '중요자원 접근통제',
    '암호키 관리', '암호연산', '중요정보 저장', '중요정보 전송',
  ]],
  ['에러처리', ['예외처리']],
  ['세션통제', ['세션통제']],
];

export const KISA_DESIGN_ITEMS = DESIGN_ITEMS.flatMap(([category, names], ci) =>
  names.map((name, i) => ({ code: `SR${ci + 1}-${i + 1}`, category, name })),
);

const withCriteria = (row) => {
  const [description, y, n, na] = KISA_CRITERIA[row.code];
  return { ...row, description, criteria: { Y: y, N: n, 'N/A': na } };
};

/** Every checklist row: 설계단계 SR 20 then 구현단계 CR 49, each with its 설명 and Y/N/N/A 진단기준. */
export const KISA_CHECKLIST = [
  ...KISA_DESIGN_ITEMS.map((d) => ({ ...d, stage: '설계' })),
  ...KISA_WEAKNESSES.map((w) => ({ code: w.code, id: w.id, category: w.category, name: w.name, stage: '구현', autoDetect: w.autoDetect })),
].map(withCriteria);
export const KISA_VERDICTS = ['Y', 'N', 'N/A'];

const BY_CWE = new Map();
for (const w of KISA_WEAKNESSES) {
  for (const c of [...w.cwes, ...w.extraCwes]) if (!BY_CWE.has(c)) BY_CWE.set(c, w);
}

/** Normalize "CWE-78: OS Command..." / "cwe-78" / 78 to "CWE-78"; null if absent. */
export function normalizeCwe(value) {
  const m = String(value ?? '').match(/CWE[-_ ]?(\d+)/i) || String(value ?? '').match(/^(\d+)$/);
  return m ? `CWE-${m[1]}` : null;
}

/** KISA item for a CWE id, or null when the guide has no matching implementation-stage item. */
export function kisaForCwe(cwe) {
  const c = normalizeCwe(cwe);
  return c ? BY_CWE.get(c) || null : null;
}

/** Attach { cwe, kisa } to a finding, reading the CWE from finding.cwe or "(CWE-nn)" in its title. */
export function withKisa(finding) {
  const cwe = normalizeCwe(finding.cwe) || normalizeCwe(finding.title);
  const w = cwe ? BY_CWE.get(cwe) : null;
  return {
    ...finding,
    cwe: cwe || finding.cwe,
    kisa: w ? { id: w.id, category: w.category, name: w.name } : null,
  };
}
