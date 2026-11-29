# 여드름 흉터 분석

[배포 사이트](https://painkiller-scar-guide.pogoo.workers.dev/)

[rhdwogml/acne-scar-2stage](https://github.com/rhdwogml/acne-scar-2stage)의 코드와 모델을 사용합니다. 계약·추천·가격 데이터는 main의 커밋 `333186eb8c9b56c481037347f3e706c1cfdfdbe5`, 모델과 브라우저 추론 코드는 `model/onnx-export` 브랜치의 커밋 `34d9fa0fff4c062e8b35a87a78449628bc3fb32a`를 기준으로 합니다. 기본 HTML 입력과 표를 사용하며, 원본 `inference/browser.ts`와 `inference/core.ts`를 그대로 실행합니다.

## 실행 및 배포

Node.js 22 이상이 필요합니다. 변환된 모델은 `public/models/`에 포함되어 있습니다.

```powershell
npm.cmd ci
npm.cmd run dev
```

`http://127.0.0.1:5173`에서 접속합니다. 개발 명령은 Vite와 Worker를 함께 실행하며 모델 스트림과 설명 API를 연결합니다. 자세한 설정은 [로컬 개발 문서](docs/development.md)에 있습니다.

화면은 **이용 동의 → 사진 입력 → 분석 결과 → 시술 참고 정보 → 지역 가격** 순서입니다. JPG·PNG·WebP와 카메라 입력, 촬영 가이드, 영역별 박스·다섯 클래스 확률·유형별 개수, 문헌에 근거한 상담 후보를 제공합니다. 검출 없음·Normal만 검출·추천 기준 미달이면 시술과 가격 단계로 진행하지 않습니다. **분석 JSON 저장**은 원본 저장소와 같은 데이터 계약에 실행 시간을 더한 JSON을 저장합니다.

```powershell
npm.cmd run build
npm.cmd run preview
npm.cmd run deploy
```

Cloudflare 계정으로 Wrangler에 로그인하면 기존 `painkiller-scar-guide` Worker의 배포를 갱신합니다. 정적 자산으로 앱과 모델을 제공하고 사용자 브라우저에서 사진을 분석합니다. 앱은 사진을 서버에 전송하지 않습니다.

## 쉬운 설명

**쉬운 설명 보기**를 눌렀을 때만 `/api/explain`으로 유형별 확률과 지역을 보냅니다. 서버는 원본 규칙으로 추천을 다시 계산하고, 그 결과의 시술·가격 텍스트를 Gemini에 전달합니다. 사진·좌표·파일명·사용자가 임의로 입력한 설명은 받지 않습니다. 원본 프롬프트·출력 검사·템플릿을 사용하며, 키 누락·호출 실패·출력 검사 실패 시 기본 설명을 제공합니다. 화면에서 AI 설명과 기본 설명을 구분합니다.

배포 키는 브라우저 환경변수에 넣지 않고 다음 명령으로 Cloudflare secret에 등록합니다. 로컬 개발은 `.dev.vars.example`을 참고합니다.

```powershell
npx.cmd wrangler secret put GEMINI_API_KEY
```

Google AI Studio의 기존 Gemini 키를 Cloudflare의 `GEMINI_API_KEY` 비밀값으로 등록했습니다. 연결 결과는 [검증 요약](docs/verification.md)에 기록했습니다. 서버 진단 로그에는 오류 분류와 HTTP 상태만 남기며 키·사진·확률·프롬프트·생성 응답은 기록하지 않습니다.

배포 API에서 `HTTP 200 / source: gemini`의 실제 생성 응답을 확인했습니다. 일시적인 호출 오류나 출력 검사 실패 시에는 계속 기본 설명을 사용합니다.

Google API가 기본 Worker 실행 위치의 요청을 `FAILED_PRECONDITION / unsupported_location`으로 거절해, `placement.region`을 `gcp:us-east4`로 지정했습니다. Cloudflare가 미국 동부 인근에서 Worker를 실행하도록 배치합니다. 사진 분석은 계속 사용자 기기에서 실행하며, 설명에 필요한 요약만 서버로 보냅니다. [Cloudflare Placement 문서](https://developers.cloudflare.com/workers/configuration/placement/)와 [Google 지원 지역](https://aistudio.google.com/docs/available-regions)을 참고했습니다.

## 모델

원본 저장소의 `model/onnx-export` 브랜치에 공개된 `models/yolo11n_scar.onnx`와 `models/vit_cbam_scar.int8.onnx`를 사용합니다. 같은 YOLO11n·ViT-CBAM 학습 가중치를 ONNX로 변환하고 2단계를 INT8 동적 양자화한 파일입니다. 현재 저장소에는 ResNet50 학습 가중치가 없어 ViT-CBAM을 사용합니다.

브라우저는 `source/inference/browser.ts`의 `createInference()`를 호출합니다. 원본 `core.ts`의 직사각형 letterbox, 클래스별 NMS, IoU 0.7, 최대 300개 검출, Python 방식 좌표 반올림을 적용합니다. 영역별 크롭은 원본의 bilinear 리사이즈와 ImageNet 정규화를 거쳐 224×224 입력이 되며, 원본 기본값인 배치 8로 분류합니다. 실행 방식은 WASM(CPU)입니다. 사진의 EXIF 회전 정보를 반영해 미리보기와 분석의 방향을 맞춥니다.

두 모델의 최초 다운로드는 100,690,666바이트(약 96.0MiB)입니다. Cloudflare의 파일당 제한에 맞춰 검출 모델 1개와 분류 모델 조각 4개를 저장하고, Worker가 이를 원본 ONNX 파일 주소의 스트림 응답으로 제공합니다. 가져오기 스크립트가 원본 파일의 SHA256을 검증하고 각 배포 조각의 해시를 기록합니다. 원본 브라우저 코드는 ONNX 파일 전체를 Cache Storage에 저장하며 사진과 결과는 페이지 메모리에 보관합니다. 취소·초기화는 결과 표시를 취소하며 진행 중인 원본 추론 연산은 반환될 때까지 진행됩니다.

단색이나 피부가 없는 입력도 원본 파이프라인에 그대로 전달됩니다. 이런 입력에서 모델이 후보를 잘못 검출할 수 있으며, 화면에는 원본 모델의 출력이 표시됩니다.

현재 배포 파일은 다음 명령으로 원본 저장소의 지정 커밋에서 다시 가져옵니다. 스크립트는 알려진 크기와 SHA256을 확인한 뒤 모델 조각과 매니페스트를 생성합니다. 이미 내려받은 해당 브랜치가 있으면 `--source-dir C:/path/to/acne-scar-2stage`를 지정할 수 있습니다.

```powershell
python scripts/import_upstream_models.py
```

원본 브라우저 추론 코드는 `source/inference/browser.ts`와 `source/inference/core.ts`, Python 모델 코드는 `source/scar_pipeline/`에서 확인할 수 있습니다. `web/inference.ts`는 화면에서 쓰는 함수와 원본 API를 연결합니다. 이전 FP32 변환 스크립트 `scripts/export_models.py`와 `scripts/requirements-models.txt`는 변환 재현용으로 남아 있습니다.

## 가격 자료

시술 매핑과 가격 계산은 원본 저장소의 엔진을 사용합니다. 원본 가격 파일은 `--demo` 변환 자료로, 시술 기전 추정과 패키지 환산, 행사 가격의 정가 대입이 포함되어 있습니다. 화면은 값마다 **저장소 시연용 가격**을 표시하고 원문과 출처를 제공합니다. 현재 자료가 있는 지역은 용인과 인천입니다.

기존 가격 390건을 그대로 사용합니다. 지역별 최신 수집 월, 병원 세 곳 이상인 정가 평균, 표본 부족 범위, 별도 행사 최저가를 표시합니다. 추가 조사와 자동 수집은 하지 않습니다. 가격 자료는 JSON을 교체하고 재배포해 갱신합니다.

모델은 연구·교육용이며 진단과 시술 결정에는 전문의 상담이 필요합니다.

## 디자인과 앱 준비

화면 동작은 `web/main.ts`, 원본 추론 연결은 `web/inference.ts`, 서비스 주소는 `web/service.ts`에 있습니다. 현재 기본 HTML을 사용하며 추후 화면을 바꿔도 원본 분석·추천 함수를 재사용할 수 있습니다.

Capacitor Android 프로젝트와 HTTPS 모델·설명 API 연결을 준비했습니다. `npm.cmd run android:sync`로 별도 웹 자산을 빌드·동기화합니다. Android 준비와 Java 컴파일을 확인했으며 APK 제작과 배포는 진행하지 않았습니다. 설치 환경과 실기기 확인 항목은 [Android 문서](docs/android.md)에 있습니다.

## 검증

원본 브랜치의 `export/verify_result.json`에는 크롭 364장의 양자화 전후 비교가 기록되어 있습니다. INT8 모델은 PyTorch와 최고 확률 유형이 3장에서 달랐고, 확률의 최대 차이는 0.060651이었습니다. 동일 학습 가중치의 변환·양자화 영향을 비교한 자료입니다.

`source/model-parity.json`의 배치 1 크롭 비교와 기존 `browser_validation` 항목은 이전 자체 브라우저 구현에서 얻은 기록입니다. 공개 사진 두 장의 23개 영역을 비교했으며, 사진 출처도 이 파일에 있습니다. 현재 원본 `browser.ts`·`core.ts`의 기본 배치 8 실행 검증은 별도로 기록합니다.

원본 코드와 모델 파일의 해시 일치, 공개 얼굴 사진 두 장, JPG·PNG·WebP, 흐림·어두움·단색·풍경, 임계값 변경의 11개 입력을 확인했습니다. 검은 단색 이미지를 Boxcar로 분류하는 오탐도 관찰했습니다. 모델과 추론 코드에 별도 입력 품질 차단은 추가하지 않았습니다.

검증 요약은 [docs/verification.md](docs/verification.md)에 있습니다. 저장소 협업 규칙에 따라 사진·캡처·개별 추론 출력과 로컬 상세 검증 결과는 올리지 않습니다. 실제 휴대폰 카메라 촬영은 검증하지 않았습니다.

5단계 화면과 실제 Gemini 설명 생성도 확인했습니다. 추천 θ=0.40, 모호 기준 δ=0.15는 원본 초기값을 유지했습니다. 실제 정답 데이터가 없어 정확도와 임계값 최적화를 완료했다고 판단할 수 없습니다. 원본 평가 도구와 실행 방법은 [임계값 검증 문서](docs/threshold-validation.md)에 있습니다.
