# 추천 엔진 (recommend)

추론 결과(`InferenceResult`)와 지역을 받아 추천 결과(`Recommendation`)를 돌려주는 규칙 기반 엔진입니다. 제안서 3.2.5의 규칙 ①~⑦과 2.1.6 평균가 규칙을 그대로 구현했습니다. 담당은 정희재입니다.

## 쓰는 법 (화면 코드에서)

```ts
import mapping from "@/data/treatments.json";
import prices from "@/data/prices.json";
import { createRecommender } from "@/lib/recommend/engine";

const recommend = createRecommender(mapping, prices.entries);   // 앱 시작 때 한 번
const rec = recommend(inferenceResult, "천안");                  // 결과 화면
const rec2 = recommend(inferenceResult, "강남");                 // 지역 태그를 누를 때마다 다시 호출
```

- 순수 함수입니다. 같은 입력이면 항상 같은 결과가 나오고, 입력을 바꾸지 않으며, 네트워크도 쓰지 않습니다.
- `recommend(result, region, { theta: 0.5, delta: 0.1 })`처럼 θ·δ를 바꿔 부를 수 있습니다(검증 실험용).

## 파일

| 파일 | 내용 |
|---|---|
| `engine.ts` | 규칙 ①~⑦ (`createRecommender`, `isAmbiguous`) |
| `price.ts` | 지역 평균가 계산 (`priceStat`) |
| `engine.test.ts` | 테스트 22개: 유형별 매핑, 상태 4종, θ·δ 경계, 모호 묶음, 공통 후보, 가격 규칙, 순수성 |
| `make-mocks.ts` | `contract/mocks/recommendation.*.json`을 엔진 출력으로 다시 만듦 |

## 실행

Node 22.18 이상이면 설치할 것이 없습니다.

```
node --test "recommend/*.test.ts"     # 테스트
node recommend/make-mocks.ts          # 규칙을 바꾼 뒤 화면용 예시 파일 갱신
node contract/check.ts                # 예시 파일이 계약을 지키는지 확인
```

## 제안서에 없어서 정한 해석

`engine.ts` 맨 위에도 같은 내용이 있고, 바꾸려면 코드에서 `[해석 N]` 표시가 붙은 곳만 고치면 됩니다.

| | 정한 것 | 이유 |
|---|---|---|
| 해석 1 | 모호 묶음의 확률 = Boxcar 확률 + Ice pick 확률의 평균 | "둘 중 하나일 확률"이라는 뜻이 맞음 (예측 집합 방식) |
| 해석 2 | 유형별 개수 표(`type_stats`)는 모호 흉터도 원래 유형으로 셈 | 모델 출력을 그대로 보여 줌 |
| 해석 3 | 공통 후보는 `treatments.json`의 `common` 목록을 그대로 씀 | 제안서 예시(Rolling·Boxcar의 필러·비박피성 레이저)를 살림. 자동 교집합이면 이 둘이 빠짐 |
| 해석 4 | 모호 묶음의 시술은 평균 확률이 더 높은 유형 것을 먼저 | 더 가능성 높은 쪽을 위에 |
| 해석 5 | 개수가 같으면 확실한 유형을 모호 묶음보다 먼저 | 확실한 결과를 위에 |
| 해석 6 | 이벤트가 최저값(`promotion_min`)은 1회 가격에서만 고름. 패키지·묶음·용량 단위 이벤트가는 뺌 | 평균가와 같은 기준이어야 비교가 됨. 묶음 가격이 "이벤트가 ○○원부터"로 보이면 오해를 줌 |

**θ·δ 검증 때 확인할 것:** 해석 1 때문에 한 유형 확률은 낮아도(Ice pick 0.34, Boxcar 0.33) 합이 0.67이라 추천이 나옵니다. 검증 데이터에서 이런 경우가 너무 많으면 해석 1을 `max(Boxcar, Ice pick)`으로 바꾸는 것을 검토하세요.

## Next.js 저장소가 생기면

- 이 폴더를 `web/lib/recommend/`로, `contract/`를 `web/lib/contract/`로 옮깁니다. `engine.ts`가 `../contract/types.ts`를 불러오므로 둘이 같은 부모 폴더 안에 있어야 합니다.
- `web/tsconfig.json`의 `compilerOptions`에 `"allowImportingTsExtensions": true`를 추가합니다. import 경로에 `.ts`가 붙어 있어서 필요합니다. Next.js는 `noEmit`이 켜져 있어서 이 옵션을 그대로 쓸 수 있습니다.
