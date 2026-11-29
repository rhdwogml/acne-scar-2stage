# ONNX 변환과 양자화

`weights/`의 PyTorch 가중치를 브라우저에서 돌릴 수 있는 ONNX 파일로 바꿉니다. 결과는 `models/`에 있습니다.

| 파일 | 크기 | 내용 |
|---|---|---|
| `models/yolo11n_scar.onnx` | 11MB | 1단계 탐지. 입력 `[1,3,높이,너비]` (32의 배수, 긴 변 640) |
| `models/vit_cbam_scar.int8.onnx` | 90MB | 2단계 분류, INT8 동적 양자화. 입력 `[N,3,224,224]` |
| `models/meta.json` | | 클래스 이름·순서와 전처리 값 |

양자화 전 파일(`vit_cbam_scar.fp32.onnx`, 345MB)은 GitHub의 파일 크기 제한(100MB) 때문에 올리지 않았습니다. 아래 명령으로 다시 만들 수 있습니다. `.onnx`는 Git LFS에 넣지 않습니다(Vercel이 받지 못함).

## 다시 만들기

```powershell
pip install -r export/requirements.txt
python export/export_onnx.py
```

## 검증 (2026-11-29)

```powershell
python export/verify_onnx.py --data <분류 테스트 폴더> --image <사진>
```

**2단계 ViT-CBAM** — 크롭 364장(Boxcar 13, Hypertrophic 50, Normal 5, Rolling 94, Ice pick 202)을 세 모델에 똑같이 넣었습니다.

| | PyTorch | ONNX (FP32) | ONNX (INT8) |
|---|---|---|---|
| 파일 크기 | 344MB | 345MB | 90MB |
| 정확도 | 0.596 | 0.596 | 0.596 |
| macro-F1 | 0.631 | 0.631 | 0.633 |
| PyTorch와 확률 차이 (평균 / 최대) | | 0.000 / 0.000002 | 0.003 / 0.061 |
| PyTorch와 예측이 달라진 장수 | | 0 | 3 |

- ONNX 변환은 결과를 바꾸지 않습니다.
- 양자화하면 크기가 약 1/4이 되고, 364장 중 3장의 예측이 바뀌었습니다. macro-F1은 사실상 같습니다.
- 여기 쓴 364장은 README의 성능 표(크롭 610장)와 다른 데이터라서 수치 자체는 그 표와 다릅니다. 이 표는 변환 전후가 같은지만 봅니다.

**1단계 YOLO11n** — 같은 입력을 PyTorch 모델과 ONNX 모델에 넣은 원시 출력의 차이는 상자 0.002픽셀, 점수 0.000001 이하입니다.

수치 원본은 [`verify_result.json`](verify_result.json)에 있습니다.

## 정한 것

- **YOLO 입력 크기를 고정하지 않았습니다.** Python의 `YOLO.predict`는 사진 비율에 맞춰 여백을 최소로 넣습니다. 640×640으로 고정하면 여백이 달라져 탐지 결과가 Python과 달라집니다(시험 사진 20장에서 흉터 수 161개 대 171개).
- **양자화는 행렬곱(MatMul, Gemm)만 했습니다.** ViT는 가중치 대부분이 행렬곱에 있어서 이것만으로 크기가 1/4이 됩니다.
- **2단계 모델은 ViT-CBAM입니다.** `weights/resnet50_scar.pt`가 생기면 `export_onnx.py`의 `stage2`를 바꿔 같은 방법으로 변환할 수 있습니다. ResNet50은 양자화하면 약 25MB라서 내려받기와 추론이 훨씬 가볍습니다.
