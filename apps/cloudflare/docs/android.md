# Android 패키징 준비

Capacitor 8.6.3 프로젝트는 `android/`에 있으며 앱 ID는 `dev.pogoo.painkiller`입니다. 앱의 웹 코드는 `dist-android/`에 별도로 빌드합니다.

## 준비와 동기화

Node.js 22 이상, JDK 21, Android SDK 36과 Android Studio 2025.2.1 이상을 준비합니다.

```powershell
npm.cmd ci
npm.cmd run android:sync
npm.cmd run android:open
```

서비스 원점의 기본값은 현재 Cloudflare 배포입니다. 다른 배포를 사용하면 빌드 전에 설정합니다.

```powershell
$env:VITE_SERVICE_ORIGIN = 'https://your-service.example'
npm.cmd run android:sync
```

`android:prepare`는 웹 코드와 WASM 런타임만 묶습니다. 모델 파일은 기기에서 Cloudflare의 원본 ONNX 스트림을 내려받고 캐시하므로 앱 자산에 중복으로 포함하지 않습니다. 원본 `source/inference/browser.ts`, `core.ts`, 모델 파일과 batch 8 설정을 사용합니다.

## 원점과 사진 처리

앱의 로컬 원점은 `https://localhost`입니다. WASM은 로컬 `/runtime/`에서 불러오며, 모델 메타데이터와 ONNX 및 설명 API는 `VITE_SERVICE_ORIGIN`의 HTTPS 주소를 사용합니다. Cloudflare의 해당 응답은 `https://localhost`를 허용하도록 구성합니다. 일반 웹 실행은 동일 원점을 사용합니다.

사진은 WebView 안에서 분석합니다. 네트워크로 보내는 설명 요청에는 유형별 확률과 지역 텍스트를 사용합니다. Android 사진 입력에는 카메라를 여는 `image/*` 입력과 기존 JPG·PNG·WebP 검증을 함께 사용합니다.

Capacitor의 카메라 입력은 앱 전용 Pictures 폴더에 `JPEG_*.jpg` 임시 파일을 만들 수 있습니다. 앱이 시작하거나 Activity를 종료할 때 이 파일만 정리합니다. 사진 선택기의 원본 파일은 삭제 대상에 포함하지 않습니다. 촬영 도중의 일시 정지와 복귀에서는 파일을 정리하지 않습니다.

ONNX Runtime은 WASM CPU로 실행됩니다. 교차 출처 격리를 지원하지 않는 WebView에서는 원본 런타임의 단일 스레드 경로를 사용합니다. 앱은 WebView 91 이상을 요구하며, 실기기에서 현재 Android System WebView를 사용해 추론 시간과 메모리를 확인해야 합니다.

[Capacitor 환경 구성](https://capacitorjs.com/docs/getting-started/environment-setup) · [Capacitor 설정](https://capacitorjs.com/docs/config)
