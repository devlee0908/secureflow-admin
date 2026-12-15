# OSV 취약점 DB 반입 폴더 (폐쇄망용)

이 폴더는 컨테이너의 `/var/lib/secureflow/osv-db`에 읽기 전용으로 연결됩니다.
DB가 여기 있으면 이미지에 내장된 DB보다 **우선** 사용되고, 비어 있으면 이미지 내장 DB(빌드한 날 기준)를 씁니다.
어느 쪽이든 의존성 점검은 인터넷 없이 실행됩니다.

## 갱신 절차
1. 인터넷 PC에서 생태계별 DB를 받습니다.

   ```
   for eco in npm PyPI Maven Go crates.io RubyGems Packagist NuGet Pub; do
     mkdir -p "osv-scalibr/$eco"
     curl -fsSL -o "osv-scalibr/$eco/all.zip" "https://osv-vulnerabilities.storage.googleapis.com/$eco/all.zip"
   done
   date -u +%F > DB_DATE
   ```

2. 받은 `osv-scalibr/` 폴더와 `DB_DATE` 파일을 승인된 매체로 반입해 이 폴더에 덮어씁니다.
3. 컨테이너 재시작은 필요 없습니다. 다음 점검부터 새 DB가 쓰입니다.

최종 구조:

```
osv-db/
  DB_DATE              ← 받은 날짜 (YYYY-MM-DD). 화면·보고서의 「DB 기준일」
  osv-scalibr/npm/all.zip
  osv-scalibr/PyPI/all.zip
  ...
```

기준일로부터 30일이 지나면 점검 화면과 보고서에 갱신 경고가 표시됩니다.
