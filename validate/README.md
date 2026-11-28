# θ·δ 검증

제안서 "서비스 검증 계획 - 임계값 설정"에 맞춰, scar_final 검증 데이터에서 θ(유형 선정 임계값)와 δ(Boxcar·Ice pick 모호 기준)를 바꿔 가며 정밀도와 재현율을 비교합니다. 모델은 다시 학습하지 않습니다.

## 두 단계로 나눈 이유

| 단계 | 파일 | 하는 일 | 걸리는 시간 |
|---|---|---|---|
| 1. 모델 돌리기 | `collect_val.py` (Python) | 검증 사진마다 `ScarPipeline.predict()`를 한 번씩 돌려 `outputs/val_results.jsonl`에 저장 | 사진 수에 따라 몇 분 |
| 2. θ·δ 바꾸기 | `sweep.ts` (Node) | 저장된 결과에 **실제 추천 엔진**(`recommend/engine.ts`)을 θ 11개 × δ 7개 조합으로 돌림 | 몇 초 |

모델은 한 번만 돌리고, 서비스와 같은 엔진 코드로 θ·δ를 시험합니다. 그래서 검증 결과가 실제 화면에 나올 추천과 같습니다.

## 실행

1단계는 `ultralytics`, `torch`가 설치되고 가중치(`weights/`)가 있는 환경에서 실행합니다.

```powershell
python validate/collect_val.py --data C:\path\to\scar_final
```

```powershell
node validate/sweep.ts --csv outputs/sweep.csv
```

- 데이터 폴더는 YOLO 형식입니다: `images/val` + `labels/val` 또는 `valid/images` + `valid/labels`.
- 클래스 이름은 `data.yaml`의 `names`를 쓰고, 없으면 YOLO 가중치의 이름을 씁니다.
- 2단계 모델은 서비스와 같은 `vit_cbam`이 기본입니다. 결과 파일은 `outputs/`에 저장되어 Git에 올라가지 않습니다.

## 무엇을 맞았다고 보나 (사진 단위)

- **정답:** 그 사진의 라벨에 1개 이상 있는 유형 (Normal 제외)
- **예측:** 엔진이 추천한 묶음의 유형. "Boxcar 또는 Ice Pick" 묶음은 두 유형을 모두 예측한 것으로 셉니다. 서비스가 두 유형의 시술을 모두 보여 주기 때문입니다.
- **유형별 정밀도:** 그 유형을 추천한 사진 중 실제로 그 유형이 있는 비율 (엉뚱한 시술을 보여 주지 않는가)
- **유형별 재현율:** 그 유형이 있는 사진 중 그 유형을 추천한 비율 (있는 흉터의 시술을 빠뜨리지 않는가)
- **macro-F1:** 정답 사진이 1장 이상 있는 유형들의 F1 평균
- **패인 정밀·재현:** 세부 유형은 무시하고 "패인 흉터가 있는 사진인가"만 봅니다. Boxcar·Ice pick 혼동의 영향을 뺀 값입니다.

## 출력 보는 법

화면에는 표 두 개가 나옵니다: δ=0.15로 고정하고 θ를 바꾼 표, θ=0.40으로 고정하고 δ를 바꾼 표. 모든 조합은 `--csv`로 저장됩니다.

| 열 | 뜻 |
|---|---|
| 추천 | 추천이 나온 사진 수 (`status: ok`) |
| 보류 | 흉터는 찾았지만 θ를 넘는 유형이 없던 사진 수 (`below_threshold`) |
| 모호 | "Boxcar 또는 Ice Pick" 묶음이 나온 사진 수 |
| 합만 | 그중 Boxcar·Ice pick 확률을 **더해야만** θ를 넘은 사진 수 |

**합만**이 많으면 `recommend/README.md`의 해석 1(모호 묶음 확률 = 두 확률의 합)을 `max(Boxcar, Ice pick)`으로 바꿀지 검토합니다.

마지막 줄의 "macro-F1 최고" 조합은 후보일 뿐입니다. 정밀도와 재현율 중 무엇을 더 중요하게 볼지는 팀이 정합니다. 예를 들어 엉뚱한 시술을 보여 주는 것이 더 나쁘다고 보면 정밀도가 높은 θ를 고릅니다.

## 알아 둘 점

- 1단계(YOLO)가 놓친 흉터는 2단계와 엔진이 볼 수 없습니다. 통합 평가에서 실제 병변의 약 3분의 1만 탐지되었으므로, 재현율은 θ와 상관없이 낮게 나올 수 있습니다.
- 가격은 검증과 관계없어서 빈 가격표로 돌립니다.

## 테스트

```powershell
node --test "validate/*.test.ts"
```

```powershell
python -m unittest validate/test_collect_val.py
```
