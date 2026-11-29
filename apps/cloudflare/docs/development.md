# 로컬 개발

```powershell
npm.cmd ci
npm.cmd run dev
```

처음 웹을 빌드한 뒤 Worker를 `http://127.0.0.1:8787`, Vite를 `http://127.0.0.1:5173`에서 시작합니다. 브라우저는 Vite 주소로 접속합니다. Ctrl+C로 두 서버를 함께 종료합니다.

Vite는 화면 코드와 모델 메타데이터를 제공하고, 두 원본 ONNX 주소와 `/api`를 Worker에 전달합니다. 모델은 Worker가 검증된 조각을 합친 원본 바이트로 응답합니다.

터미널을 나누어 실행할 때는 다음 명령을 각각 사용합니다.

```powershell
npm.cmd run dev:worker
```

```powershell
npm.cmd run dev:frontend
```

설명 API의 개발용 키는 `.dev.vars.example`을 참고해 `.dev.vars`에 설정합니다. 키가 없거나 생성 호출이 실패하면 원본 템플릿 설명을 사용합니다. 가격·시술 매핑을 바꾼 경우 Worker가 읽는 정적 자료를 갱신하도록 `npm.cmd run build` 후 Worker를 다시 시작합니다.
