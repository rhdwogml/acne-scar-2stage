# 원본 코드와 데이터

이 폴더의 계약·추천·가격 데이터와 Python 모델 코드는 팀 저장소 [rhdwogml/acne-scar-2stage](https://github.com/rhdwogml/acne-scar-2stage)의 main 커밋 `333186eb8c9b56c481037347f3e706c1cfdfdbe5`에서 가져왔습니다. 배포 ONNX 모델과 원본 브라우저 추론 코드의 출처는 `model/onnx-export` 브랜치의 커밋 `34d9fa0fff4c062e8b35a87a78449628bc3fb32a`입니다. 두 커밋 사이에서 계약·추천·가격·Python 모델 코드의 내용은 바뀌지 않았습니다.

- `contract/`는 팀 데이터 계약과 검사기, 원본 테스트용 JSON입니다.
- `recommend/`는 원본 추천 엔진, 평균 가격 계산과 원본 테스트입니다.
- `contract/data/treatments.json`은 원본 시술 매핑표와 문헌 번호입니다.
- `data/prices.json`은 원본 가격 데이터입니다. 브라우저 코드는 `contract/mocks/prices.mock.json`을 사용하지 않습니다.
- `scar_pipeline/`의 `__init__.py`, `model.py`, `pipeline.py`는 모델 구조와 원본 전처리·추론 코드입니다.
- `inference/browser.ts`와 `inference/core.ts`는 `34d9fa0...`의 원본 브라우저 실행·전처리·후처리 코드입니다. 배치 크기는 원본 기본값 8을 사용하며, `web/inference.ts`가 화면 API와 연결합니다.

복사한 원본 추론 코드의 SHA256은 다음과 같습니다.

- `inference/browser.ts`는 `2b0f9d0278cdc8e38935e2f507494b54cf018574ea6bf484d50828c659529095`입니다.
- `inference/core.ts`는 `6e97034a04bc236c9bf9c36d3c6e0df2706b089193492142927a6b4e4fc520f8`입니다.

모델 체크포인트는 동일 커밋의 Git LFS 파일을 내려받아 SHA256을 LFS 객체 ID와 대조했습니다.

- `weights/yolo11n_scar.pt`는 5,468,250바이트이며 SHA256은 `1c57a5159b6fb6ed70920803a018b2fd34aab3b66ca488d777c8a24a649df3c2`입니다.
- `weights/vit_cbam_scar.pt`는 344,247,043바이트이며 SHA256은 `d70bafd576270cefe07635b20263587f7b65a6c15b907f317614738ce2961dad`입니다.

현재 사용하는 ONNX 파일은 원본 저장소의 `model/onnx-export` 브랜치에서 공개한 파일을 그대로 내려받습니다. `scripts/import_upstream_models.py`는 지정 커밋의 파일을 가져와 크기와 SHA256을 확인하고 배포 조각을 생성합니다.

- `models/yolo11n_scar.onnx`는 11,147,780바이트이며 SHA256은 `65a34d8a7ae90884f705d2ef5aa25ea152eaab5082f49120c2852b8cf990bf66`입니다.
- `models/vit_cbam_scar.int8.onnx`는 89,542,886바이트이며 SHA256은 `1cb138f8af694a12cb89ace6dbc5fd4e12053681163447a4f99641d7ba051fe7`입니다.

두 파일의 합은 100,690,666바이트(약 96.0MiB)입니다. 배포할 때 검출 모델 1개와 분류 모델 조각 4개로 나누며, `public/models/manifest.json`에 원본 파일과 각 조각의 크기·SHA256을 기록합니다. Worker는 배포 조각을 이어 원본 ONNX 주소로 제공합니다. 가져오기 스크립트가 원본 파일의 해시를 검증하며, 원본 브라우저 코드는 응답받은 ONNX 파일을 그대로 캐시하고 실행합니다.

원본 `core.ts`는 직사각형 letterbox, 클래스별 NMS, IoU 0.7, 최대 300개 검출, Python 방식 좌표 반올림, 원본 bilinear 크롭 리사이즈와 ImageNet 정규화를 수행합니다. `browser.ts`는 EXIF 방향을 반영한 사진 픽셀을 전달하고 WASM으로 모델을 실행합니다. 단색이나 피부가 없는 입력도 이 원본 흐름에 전달되며, 해당 입력의 오검출도 원본 모델 출력으로 표시됩니다.

원본 브랜치의 `export/verify_result.json`은 같은 학습 가중치로 크롭 364장을 비교한 변환·양자화 검증 기록입니다. INT8 모델의 최고 확률 유형이 PyTorch와 달라진 크롭은 3장이며, 확률 최대 차이는 0.060651입니다. `model-parity.json`의 배치 1 크롭 비교와 기존 `browser_validation`은 이전 자체 브라우저 구현의 검증 기록이며 공개 사진 두 장의 출처를 담고 있습니다. 현재 원본 코드의 배치 8 실행 검증은 별도로 기록합니다.

원본 `data/README.md`는 현재 `data/prices.json`이 `--demo` 옵션으로 생성되었다고 명시합니다. 시술 기전 추정, 묶음 상품 환산, 이벤트 가격을 정가로 함께 넣는 변환이 포함되어 있습니다. 화면은 각 가격 옆에 **저장소 시연용 가격**을 표시하고 해당 행의 출처를 제공합니다. 이 데이터는 실제 평균 시술가로 사용할 수 없습니다.

기준 데이터는 인천 2026-09의 383행, 용인 2026-11의 26행, 강남 2026-11의 128행, 천안 2026-11의 109행입니다. 용인·강남·천안은 팀원의 수집 스크립트 결과(각 병원 공식 홈페이지의 비급여·가격 안내 페이지)를 원본 변환기의 `--demo`로 바꾼 것입니다. 수원·아산 가격은 없습니다. 원본의 최신 월 선택, 병원별 정가 집계, 3곳 미만일 때의 표본 부족, 프로모션 분리 규칙은 그대로 실행합니다.

서비스가 사용하는 원본 코드의 값은 수정하지 않았습니다. 가격 데이터는 `data/prices.json`과 같은 파일이며, 만드는 명령은 `data/README.md`에 있습니다. 화면 연결을 위한 코드는 `web/recommendation.ts`에 있습니다.
