# 새 세션이 먼저 읽는 안내 (AI 에이전트용)

LLM(Claude Code, Codex 등)으로 이 저장소에서 작업할 때 처음 읽는 문서입니다. 저장소 전체의 구조와 틀리기 쉬운 점을 한 장에 정리했습니다. 2026-12-02 기준(PR #1·#3·#5 병합 후)이고, 브랜치와 PR 상태는 바뀔 수 있으니 `git fetch` 후 다시 확인하세요.

작업을 시작하기 전에 이 문서 다음으로 [`CONTRIBUTING.md`](CONTRIBUTING.md), [`contract/README.md`](contract/README.md), [`contract/types.ts`](contract/types.ts)를 읽습니다.

## 프로젝트

얼굴 사진에서 여드름 흉터를 찾아 유형별 확률을 내는 2단계 모델과, 그 모델을 브라우저에서 돌려 시술 참고 정보와 지역 가격을 보여 주는 서비스 "패인킬러"입니다. 연구·교육용이고 의료 진단을 대신하지 않습니다.

```
사진 ─▶ 1단계 YOLO11n ─▶ 흉터 상자 잘라 내기 ─▶ 2단계 ViT-B/16 + CBAM ─▶ 유형별 확률 (5개)
        위치 탐지, 긴 변 640                       224×224 분류
                                                        │
                              추천 규칙(θ 0.40, δ 0.15) ─▶ 시술 참고 ─▶ 지역 평균 가격
```

유형: Boxcar, Ice pick, Rolling (이상 패인 흉터), Hypertrophic/Keloid, Normal

## 브랜치마다 내용이 다릅니다

**사이트 코드는 `main`에 없습니다.** `main`에는 Python 파이프라인, 추천 엔진, ONNX 변환·브라우저 추론 코드가 있고, 사이트는 `web/cloudflare-app`에 있습니다.

| 브랜치 | 내용 | 비고 |
|---|---|---|
| `main` | Python 추론(`scar_pipeline/`), 가중치(Git LFS), 추천 엔진, 가격 데이터, 계약 파일, ONNX 변환(`export/`), ONNX 모델(`models/`), 브라우저 추론(`inference/`) | 기본 브랜치 |
| `web/cloudflare-app` | **배포되는 사이트.** `apps/cloudflare/` (Vite + TypeScript + Cloudflare Worker + Capacitor). 피부 검사, 이름표 색 수정, 겹침 정리, 가격 지역 추가가 들어 있음 | 배포 브랜치. 병합해도 자동 배포되지 않고, 담당자가 직접 배포해야 사이트에 반영됨 |
| `model/onnx-export` | `main`에 병합됨(PR #1) | 사이트 문서가 이 브랜치의 커밋 `34d9fa0`을 모델 출처로 적고 있어 지우지 않음 |
| `design/cobalt-release` | 코발트 디자인 원본 | `web/cloudflare-app`에 통합됨 |
| `web/skin-guard` | 피부가 아닌 사진 차단 | `web/cloudflare-app`에 통합됨 |
| `docs/presentation` | 발표 자료 | PR 확인 중 |

사이트를 고치는 PR은 `main`이 아니라 **`web/cloudflare-app`** 을 대상으로 냅니다. PR의 현재 상태는 `gh pr list --state all`로 확인하세요.

## 어디에 무엇이 있나

| 찾는 것 | 브랜치 | 경로 |
|---|---|---|
| Python 추론 (`ScarPipeline.predict`) | `main` | `scar_pipeline/pipeline.py`, `predict.py` |
| 2단계 모델 정의 (ViT-CBAM, ResNet50) | `main` | `scar_pipeline/model.py` |
| 2단계 학습 | `main` | `train_stage2.py` |
| 가중치 | `main` | `weights/yolo11n_scar.pt` (5MB), `weights/vit_cbam_scar.pt` (328MB), Git LFS |
| 데이터 계약 | `main` | `contract/types.ts`, `contract/check.ts`, `contract/mocks/` |
| 추천 규칙, 가격 통계 | `main` | `recommend/engine.ts`, `recommend/price.ts` |
| 시술 매핑표, 가격 | `main` | `contract/data/treatments.json`, `data/prices.json` |
| 쉬운 설명(Gemini) | `main` | `explain/` |
| θ·δ 검증 도구 | `main` | `validate/collect_val.py`, `validate/sweep.ts` |
| ONNX 변환·검증 | `main` | `export/export_onnx.py`, `export/verify_onnx.py`, `export/README.md` |
| ONNX 모델과 전처리 값 | `main` | `models/*.onnx`, `models/meta.json` |
| 전처리·후처리 기준 구현 | `main` | `inference/core.ts` |
| 사이트 화면 | `web/cloudflare-app` | `apps/cloudflare/index.html`, `apps/cloudflare/web/main.ts` |
| 사이트의 추론 연결 | `web/cloudflare-app` | `apps/cloudflare/web/inference.ts` |
| 피부 검사 | `web/cloudflare-app` | `apps/cloudflare/web/skin-guard.ts`, `apps/cloudflare/docs/skin-guard.md` |
| 겹쳐 잡힌 후보 정리 | `web/cloudflare-app` | `apps/cloudflare/web/overlap.ts`, `apps/cloudflare/docs/overlap.md` |
| Worker(API, 모델 전송) | `web/cloudflare-app` | `apps/cloudflare/worker/` |
| 배포 방법 | `web/cloudflare-app` | `apps/cloudflare/DEPLOY.md` |

## 실행과 검사

Python 추론 (`main`):

```powershell
git lfs install; pip install -r requirements.txt
```
```powershell
python predict.py face.jpg --out result.jpg
```

합치기 전 검사 (`main`, Node 22.18 이상, 설치할 것 없음):

```powershell
node contract/check.ts
```
```powershell
node --test "recommend/*.test.ts" "explain/*.test.ts" "validate/*.test.ts" "data/*.test.ts"
```

사이트 (`web/cloudflare-app`):

```powershell
cd apps/cloudflare; npm ci; npm run dev
```

주소는 `http://127.0.0.1:5173`입니다. `localhost`로는 열리지 않습니다. 빌드 검사는 `npm run build`, 테스트는 `node --test web/skin-guard.test.mjs web/overlap.test.mjs`입니다.

가중치 없이 받으려면 `$env:GIT_LFS_SKIP_SMUDGE=1; git clone …`을 씁니다.

## 틀리기 쉬운 사실

**모델과 추론**
- **유형 순서가 단계마다 다릅니다.** 1단계 출력은 Boxcar, ice pick, Rolling, Hypertrophic, Normal 순이고, 2단계 출력은 Boxcar, Hypertrophic, Normal, Rolling, ice pick 순입니다. `models/meta.json`에서 읽으세요.
- 화면과 추천은 1단계가 붙인 유형(`det_class`)이 아니라 2단계가 다시 분류한 유형(`class`)을 씁니다.
- `box`는 640으로 줄인 좌표가 아니라 **원본 사진의 픽셀 좌표**입니다.
- `class` 값의 철자는 정확히 `"Boxcar"`, `"Ice pick"`(p 소문자), `"Rolling"`, `"Hypertrophic/Keloid"`, `"Normal"`입니다.
- 1단계 입력 크기는 가변입니다(긴 변 640, 32의 배수). 640×640으로 고정하면 Python과 탐지 결과가 달라집니다.
- 1단계 ONNX에는 겹침 정리(NMS)가 없고, 2단계 ONNX의 출력은 softmax 전의 logits입니다. 둘 다 바깥 코드(`core.ts`)가 처리합니다.
- `models/vit_cbam_scar.int8.onnx`는 브라우저용 동적 양자화본입니다. 양자화 전 파일(345MB)은 저장소에 없고 `export/export_onnx.py`로 만듭니다.
- **가중치가 있는 2단계 모델은 ViT-CBAM뿐입니다.** README의 ResNet50 점수(0.773)는 비교 실험의 숫자이고 `weights/resnet50_scar.pt`는 없습니다. 서비스는 ViT-CBAM을 씁니다.

**사이트**
- `apps/cloudflare/source/inference/`는 이 저장소의 `inference/`(커밋 `34d9fa0`)를 그대로 가져온 것이고 파일 해시가 `docs/verification.md`에 기록되어 있습니다. **고치지 마세요.** 결과를 거르는 코드(피부 검사, 겹침 정리)는 `apps/cloudflare/web/`에 두고 `web/inference.ts`에서 연결합니다.
- 사진은 기기 밖으로 나가지 않습니다. 서버(`/api/explain`)에는 유형별 확률과 지역만 보냅니다. 이 원칙을 깨는 변경을 하지 마세요.
- 모델 파일은 25MiB 이하 조각으로 나뉘어 `public/models/`에 있고 `manifest.json`이 목록과 해시를 가집니다. 모델을 바꾸면 조각, `manifest.json`, `meta.json`, 그리고 `worker/index.ts`·`wrangler.jsonc`·`vite.config.ts`에 적힌 파일 이름을 함께 맞춰야 합니다.
- `CONTRIBUTING.md`에는 Vercel이라고 적혀 있지만 실제 배포는 Cloudflare Workers입니다. `.onnx`를 Git LFS에 넣지 않는 규칙은 그대로 유효합니다.

**숫자** (README의 성능 표를 인용할 때)
- 0.705는 이 저장소 가중치의 점수이고, 0.723 ± 0.005는 같은 구조를 시드를 바꿔 다시 학습한 평균입니다(그 가중치는 없음).
- "패인 흉터 3종을 하나로 묶었을 때 0.839"는 3개 범주로 **따로 학습한** 모델의 점수입니다.
- 33.4%는 1단계만의 탐지율입니다. 실제 흉터의 약 3분의 1만 탐지된다는 뜻입니다.
- `export/README.md`의 0.631 → 0.633은 양자화 전후가 같은지 보는 숫자이고 모델 성능이 아닙니다.

## 알려진 한계와 열려 있는 문제

- 놓치는 흉터가 많고, Boxcar와 Ice pick이 서로 자주 바뀝니다. 그래서 추천 규칙에 "Boxcar 또는 Ice pick" 묶음(δ)이 있습니다.
- 진행 중인 여드름, 귀, 손가락을 흉터로 잡는 경우가 있습니다. 코드로 막지 못합니다.
- 피부 검사는 색만 봅니다. 살색에 가까운 사진은 통과합니다.
- 가격 자료는 시연용입니다.
- iPhone에서 상자 이름표가 흰 막대로 보이고 후보가 적게 나온다는 보고가 있습니다(2026-11-30). PC에서는 재현되지 않았고 원인은 확인되지 않았습니다.
- 휴대폰에서의 속도와 메모리는 측정하지 않았습니다. PC 브라우저에서 2단계가 흉터 1개당 약 0.45초입니다.

## 규칙 요약 (자세한 내용은 CONTRIBUTING.md)

- `main`에 직접 push하지 않습니다. 브랜치(`영역/작업`)에서 작업하고 PR로 합칩니다.
- 커밋 메시지는 `[영역] 한 줄 설명`. 영역: `model`, `web`, `recommend`, `contract`, `data`, `docs`
- 자기가 맡은 범위만 고칩니다. 담당: 공재희(모델·브라우저 추론), 정희재(추천 엔진·가격·설명 API), 김근호·최현정(화면)
- `contract/`를 바꾸려면 팀에 먼저 알리고 PR을 따로 올립니다.
- **올리지 않는 것**: 얼굴 사진과 시연용 사진, API 키와 `.env`, 병원 홈페이지 캡처, `node_modules/`
- LLM이 만든 코드는 직접 실행해 보고 올립니다. 측정하지 않은 값을 결과처럼 적지 않습니다.
