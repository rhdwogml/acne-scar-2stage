# 쉬운 설명 API (`POST /api/explain`)

추천 결과(`Recommendation`)를 받아 Gemini로 쉬운 설명 한 문단을 만듭니다. Gemini가 실패하거나 지어낸 내용을 쓰면 템플릿 문장으로 바꿉니다. 응답 모양은 `contract/types.ts`의 `ExplainResponse`입니다.

```
화면 ─{ recommendation }─▶ 모양 검사 ─▶ status가 ok? ─아니오─▶ 템플릿
                                         │ 예
                                         ▼
                                   Gemini 호출 ─실패─▶ 템플릿
                                         │
                                         ▼
                                   문장 검사 ─걸림─▶ 템플릿
                                         │ 통과
                                         ▼
                                  { text, source: "gemini" }
```

## 파일

| 파일 | 내용 |
|---|---|
| `explain.ts` | `createExplainer`(설명 만들기), `createExplainHandler`(HTTP 요청 처리) |
| `prompt.ts` | Gemini에 보내는 지시문과 프롬프트. 추천 결과 텍스트만 넣습니다 |
| `guard.ts` | Gemini 문장 검사 |
| `template.ts` | 템플릿 문장 (실패할 때와 추천이 없는 상태) |
| `gemini.ts` | Gemini REST 호출 (외부 패키지 없음) |
| `try.ts` | 예시 추천 결과로 실제 호출해 보기 |

## 문장 검사 (하나라도 걸리면 템플릿)

1. 비었거나 1200자를 넘습니다.
2. 이번 추천에 없는 시술명이 나옵니다. 매핑표의 다른 시술과, 매핑표 밖의 흔한 시술명(`OUTSIDE_TERMS`: 리쥬란, 피코, PRP 등)을 찾습니다.
3. 추천 결과에 없는 가격(평균, 범위, 이벤트가 외)이나 퍼센트(θ와 유형 확률 외)가 나옵니다.

## 정해 둔 것 (제안서에 없음)

| 항목 | 정한 내용 | 이유 |
|---|---|---|
| 추천이 없는 상태 | `normal_only`, `no_lesion`, `below_threshold`는 Gemini를 부르지 않고 템플릿만 씁니다 | 안내 문장이 정해져 있어 Gemini가 필요 없고, 무료 한도를 아낍니다 |
| 모델 | 기본 `gemini-2.5-flash-lite`, 환경변수 `GEMINI_MODEL`로 바꿀 수 있습니다 | 배포 전에 Google AI Studio에서 지금 쓸 수 있는 Flash-Lite 이름을 확인해 주세요 |
| 시간 제한 | 8초가 지나면 템플릿을 씁니다 | Vercel 무료 함수 시간 안에 끝나도록 |
| 근거 수치 | `evidence`(예: "약 75% 개선")는 Gemini에 보내지 않습니다 | 효과 수치를 과장하거나 바꿔 쓸 위험을 줄입니다. 근거는 화면에 따로 표시합니다 |

## 명령

```powershell
node --test "explain/*.test.ts"
```

```powershell
node explain/try.ts mixed_atrophic.cheonan --prompt
```

실제 Gemini로 시험하려면 같은 터미널에서 `$env:GEMINI_API_KEY`에 키를 넣고 `try.ts`를 실행합니다. 키는 파일에 저장하지 않습니다.

## Next.js로 옮길 때

이 폴더를 `web/lib/explain/`으로 옮기고 `web/app/api/explain/route.ts`를 이렇게 만듭니다.

```ts
import mapping from "@/data/treatments.json";
import { createExplainHandler } from "@/lib/explain/explain.ts";

export const POST = createExplainHandler({ mapping, env: process.env });
```

Vercel 프로젝트 설정의 환경변수에 `GEMINI_API_KEY`를 넣습니다. `NEXT_PUBLIC_`을 붙이지 않습니다. 붙이면 키가 브라우저로 나갑니다.
