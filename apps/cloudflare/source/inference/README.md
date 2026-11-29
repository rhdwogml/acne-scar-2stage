# 브라우저 추론

사진을 서버로 보내지 않고 브라우저 안에서 2단계 추론을 돌립니다. 계약(`contract/types.ts`)의 `RunInference`를 구현했고, 출력은 Python `ScarPipeline.predict()`와 같은 `InferenceResult`입니다.

```ts
import { createInference } from "./inference/browser.ts";

const runInference = createInference({ baseUrl: "/models" });
const result = await runInference(file, { onProgress: (p) => console.log(p.stage, p.loaded, p.total) });
```

- `baseUrl`은 저장소의 `models/` 폴더(`meta.json`, `.onnx` 2개)를 정적 파일로 올려 둔 주소입니다. Next.js라면 `web/public/models/`로 옮기고 `/models`를 줍니다.
- 모델은 처음 한 번만 내려받아 Cache Storage에 넣어 둡니다(약 100MB). 사진을 고르기 전에 `runInference.preload()`를 부르면 미리 받습니다.
- `timing_ms.model_download`와 `model_load`는 모델을 처음 올린 호출에서만 값이 있고, 그 뒤로는 0입니다.
- 실행 방식은 WASM(CPU)입니다. 2단계 모델이 INT8 양자화 모델이라 WebGPU로는 돌지 않습니다.
- 여러 스레드를 쓰려면 페이지에 `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp` 헤더가 있어야 합니다. 없으면 한 스레드로 돕니다.

## 파일

| 파일 | 내용 |
|---|---|
| `core.ts` | 전처리, 상자 고르기(NMS), 크롭, 결과 조립. 브라우저 기능을 쓰지 않아 Node에서도 돕니다 |
| `browser.ts` | 모델 내려받기·캐시, onnxruntime-web 실행, 사진을 픽셀로 바꾸기 |
| `core.test.ts` | 계산 부분 테스트 (모델 파일 없이 돎) |
| `node-check.ts` | Python 결과와 비교 |
| `demo/` | 기기별 시간 측정용 페이지 |

## 테스트

```powershell
node --test "inference/*.test.ts"
```

## Python과 같은 결과가 나오는지 (2026-11-29)

시험 사진 20장을 Python 파이프라인과 이 코드(Node, 같은 ONNX 파일)에 넣어 비교했습니다.

| | 양자화 전(FP32) | 배포 모델(INT8) |
|---|---|---|
| 흉터 수 (Python / 이 코드) | 161 / 163 | 161 / 163 |
| 같은 흉터로 짝지어진 수 | 160 | 160 |
| 상자 좌표가 완전히 같은 수 | 133 | 133 |
| 상자 좌표 최대 차이 | 3픽셀 | 3픽셀 |
| 유형이 같은 수 | 159 | 158 |
| 확률 차이 평균 / 최대 | 0.003 / 0.089 | 0.008 / 0.112 |

남은 차이는 사진 크기를 바꿀 때의 반올림 차이(픽셀 값 최대 1)에서 옵니다. 탐지 신뢰도가 임계값 0.25 근처인 상자가 한쪽에만 잡히는 경우가 있습니다.

실제 브라우저(Chromium, WASM)에서도 사진 1장(641×356)으로 확인했습니다. Python이 찾은 흉터 82개가 모두 짝지어졌고 유형도 모두 같았습니다.

다시 확인하려면:

```powershell
python export/verify_onnx.py --image <사진 폴더> --dump <빈 폴더>
cd inference; npm install; cd ..
node inference/node-check.ts <빈 폴더>
```

## 시간 측정

```powershell
cd inference
npm install
npm run demo
```

`http://localhost:4173`에서 사진을 고르면 결과와 `timing_ms`가 나옵니다. 휴대폰은 같은 와이파이에서 `http://<PC IP>:4173`으로 엽니다. 단, 휴대폰 브라우저는 `localhost`가 아닌 `http` 주소에서 여러 스레드와 Cache Storage를 막으므로, 정확한 측정은 HTTPS로 배포한 뒤에 해야 합니다.

지금까지 잰 값은 PC 한 대뿐입니다 (Intel i7-8700, Chromium, 여러 스레드 사용).

| 단계 | 시간 |
|---|---|
| 1단계 탐지 | 0.18초 |
| 2단계 분류 | 흉터 1개당 약 0.45초 (83개에 37초) |

2단계가 느립니다. ViT-B/16은 브라우저 CPU로 돌리기에 무거운 모델이라, 흉터가 많은 사진은 휴대폰에서 수십 초 이상 걸릴 수 있습니다. 휴대폰 측정값은 아직 없습니다.
