# 팀원 배포 안내

## 1. 이 브랜치 받기

```powershell
git clone --branch web/cloudflare-app --single-branch https://github.com/rhdwogml/acne-scar-2stage.git
cd acne-scar-2stage/apps/cloudflare
npm.cmd ci
```

Node.js 22 이상이 필요합니다. macOS/Linux에서는 `npm.cmd` 대신 `npm`을 사용하세요.
분석 모델 조각, 글꼴, 로고, 사진은 저장소에 포함되어 있습니다.

## 2. 업로드 없이 배포 준비

```powershell
npm.cmd run prepare:deploy
```

화면 빌드와 Worker 패키징만 수행합니다. 실제 사이트를 변경하지 않습니다.
기본 페이지는 코발트이며 다른 시안의 HTML은 빌드하지 않습니다.

## 3. Cloudflare 로그인

```powershell
npm.cmd exec -- wrangler login
```

**기존 사이트를 갱신하려면 해당 Cloudflare 계정의 Workers 배포 권한이 있어야 합니다.**
Cloudflare 계정이 있다는 것만으로 다른 계정의 사이트를 변경할 수는 없습니다.
계정이 여러 개면 `wrangler.jsonc`에 의도한 `account_id`를 명시하고 배포하세요.
현재 Worker 이름은 `painkiller-scar-guide`입니다.
기존 사이트 주소는 https://painkiller-scar-guide.pogoo.workers.dev/ 입니다.
다른 계정에 새 사이트를 만들 경우에는 Worker 이름과 계정을 먼저 정하고,
배포 명령이 출력하는 새 주소를 사용하세요. 기존 주소는 그대로 사용할 수 없습니다.

## 4. 실제 배포

```powershell
npm.cmd run deploy
```

이 명령은 최신 코드를 빌드하고 실제 사이트를 갱신합니다.
배포가 끝나면 출력된 주소에서 새 로고와 코발트 화면을 확인하세요.

## 쉬운 설명과 비밀값

기존 계정의 Worker를 갱신하면 기존 비밀값은 유지됩니다.
새 계정에 배포하고 AI 설명을 사용할 때만 해당 관리자가 다음 명령으로 설정하세요.

```powershell
npm.cmd exec -- wrangler secret put GEMINI_API_KEY
```

키는 명령의 안내에 따라 직접 입력하세요. 소스나 GitHub에 적지 마세요.
키가 없으면 기존 기본 설명을 제공합니다. 모델 이름은 `wrangler.jsonc`에 있습니다.

## 기능 추가 후 확인

- 실제 사진 선택·분석·후보 영역 선택과 결과 표시
- 잘못된 파일, 분석 실패·취소·재시도, 사진·결과 초기화
- 모바일 화면과 흉터·이용 과정 전환
- 쉬운 설명의 AI/기본 응답 구분
- 시술 참고와 시연용 가격 이동

현재 배포 기준은 `web/cloudflare-app`입니다. 코발트 화면과 배포 준비(`design/cobalt-release`), 피부 사진 검사(`web/skin-guard`)의 변경을 통합했습니다.
원본 모델·추론 코드는 유지하며, 실제 정확도와 피부 사진 검사의 한계는 별도 검증이 필요합니다.
