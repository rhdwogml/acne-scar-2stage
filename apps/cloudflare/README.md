# 패인킬러 · 코발트 웹사이트

새 로고와 코발트 디자인을 기본 페이지에 적용한 배포용 브랜치입니다.

- 배포 안내: [DEPLOY.md](DEPLOY.md)
- 기본 화면: `index.html`
- 디자인: `web/cobalt-elevated.css`
- 흉터·이용 과정: `web/cobalt-elevated.ts`, `web/cobalt-focus.ts`
- 사진 입력·결과 화면: `web/main.ts`
- 기존 추론 연결: `web/inference.ts`, `source/inference/`
- 쉬운 설명 API: `worker/explain.ts`
- 로고: `assets/brand/painkiller-logo.svg`

## 현재 범위

이용 동의 → 사진 입력 → 분석 결과 → 시술 참고 → 지역 가격의 기존 흐름을 연결했습니다.
사진 분석은 브라우저에서 실행되며, 쉬운 설명 요청 시 분석 요약과 선택 지역만 API로 전송합니다.
현재 가격 자료는 시연용이고 분석 결과는 상담 준비용 참고 정보입니다.
이 브랜치는 저장소의 기존 ONNX 추론과 추천 규칙을 사용합니다. 모델과 원본 `source/inference/`는 변경하지 않았습니다.
`web/skin-guard.ts`의 피부색 검사를 함께 적용해 피부가 충분히 보이지 않는 사진에는 재촬영을 안내합니다. 범위와 한계는 [피부 사진 검사 문서](docs/skin-guard.md)에 있습니다.

화보 확대 효과는 없으며 흉터 설명과 이용 과정의 스크롤 연동은 기본으로 켜집니다.
다른 디자인 시안의 HTML과 로컬 백업·계정 인증 정보는 포함하지 않습니다.

## 개발

Node.js 22 이상에서 이 폴더를 열고 실행하세요.

```powershell
npm.cmd ci
npm.cmd run dev
```

주소는 http://127.0.0.1:5173 입니다. 개발 서버는 로컬 Worker와 연결합니다.

## 추가 기능을 붙일 때

실제 사이트 화면은 `index.html`을 수정하세요. 분석 함수와 데이터 계약은
`web/inference.ts`, `web/service.ts`, `source/contract/`를 먼저 확인하세요.
모델을 교체할 때는 `public/models/manifest.json`과 조각 파일을 함께 맞춰야 합니다.

빌드와 로컬 Worker 패키징은 UI 전체 동작이나 의료적 정확도 검증을 의미하지 않습니다.
배포 전 실제 사진 분석, 실패·재시도·초기화, 모바일, 쉬운 설명, 시술·가격 이동을 확인하세요.

## 자산

Pretendard의 라이선스는 `public/fonts/LICENSE.txt`, 사진 출처는 각
`assets/stock/credits.json`, `public/assets/stock/credits.json`,
`public/images/credits.json`, `public/images/premium/credits.json`에 있습니다.
