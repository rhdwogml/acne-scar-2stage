# 실제 정답 데이터로 추천 임계값 검증

현재 추천 임계값 θ는 0.40, Boxcar·Ice pick 모호 기준 δ는 0.15입니다. `source/validate/`에는 고정 커밋 `34d9fa0`의 원본 수집·평가 코드를 보존했습니다.

정답 이미지와 라벨 경로가 제공되면 다음 순서로 실행합니다. 사진별 흉터 유형과 개수의 정답은 원본 데이터셋의 실제 라벨을 사용하고, 검토 주체와 데이터 분할을 기록합니다. 학습에 쓴 이미지를 검증 점수에 포함하면 성능을 높게 추정할 수 있으므로 별도의 검증·최종 평가 분할을 사용합니다.

## 원본 PyTorch 파이프라인 비교

먼저 원본 저장소를 Git LFS로 받아 실제 체크포인트를 준비합니다. `validate/collect_val.py`는 해당 체크아웃의 모델을 읽습니다.

```powershell
git clone --branch model/onnx-export https://github.com/rhdwogml/acne-scar-2stage.git C:/data/acne-scar-2stage
git -C C:/data/acne-scar-2stage checkout 34d9fa0fff4c062e8b35a87a78449628bc3fb32a
git -C C:/data/acne-scar-2stage lfs pull
python -m pip install -r C:/data/acne-scar-2stage/requirements.txt
python C:/data/acne-scar-2stage/validate/collect_val.py --data C:/data/scar_final --split val --stage2 vit_cbam --out C:/data/val_results.jsonl
node source/validate/sweep.ts C:/data/val_results.jsonl --csv C:/data/threshold-sweep.csv
```

수집기는 `images/val`과 `labels/val`, 또는 `valid/images`와 `valid/labels`의 YOLO 형식을 지원합니다. 클래스 이름은 `data.yaml`에서 읽고, 없으면 실제 YOLO 체크포인트의 이름을 사용합니다.

## 현재 브라우저 모델의 결과 평가

현재 서비스의 INT8·batch 8 결과를 평가할 때는 원본 브라우저 추론 결과를 같은 사진의 실제 정답과 연결해 JSONL로 준비합니다. 각 줄은 `image`, 유형별 실제 개수를 담은 `gt`, 해당 사진의 원본 `InferenceResult`인 `result`를 포함합니다. 위의 동일한 `sweep.ts` 명령으로 평가할 수 있습니다. PyTorch 수집 결과와 INT8 브라우저 결과는 각각 출처를 기록해 비교합니다.

원본 평가기는 사진 단위로 유형의 존재 여부를 비교합니다. 유형별 정밀도·재현율·F1, 패인 흉터 여부, 추천·보류 건수와 모호 묶음 수를 계산합니다. 박스 위치의 정확도나 치료 효과는 이 평가 지표에 포함되지 않습니다.

CSV의 최고 macro-F1 조합은 검토 후보입니다. 검증 분할에서 후보를 정하고, 선택에 사용하지 않은 최종 평가 분할에서 다시 확인한 뒤 변경 여부를 결정합니다. 현재 코드의 θ·δ는 자동으로 변경되지 않습니다. 데이터 경로가 제공되기 전에는 실제 검증 점수나 목표 정확도 달성을 판정할 수 없습니다.
