/**
 * 시간 측정용 데모 페이지. 사진을 고르면 기기 안에서 추론하고 결과와 timing_ms 를 보여 준다.
 * 실행: cd inference; npm run demo  →  http://localhost:4173
 */
import { createInference } from "../browser.ts";
import type { InferenceResult } from "../../contract/types.ts";

const runInference = createInference({ baseUrl: "/models", wasmPaths: "/dist/" });
// 개발자 도구에서 직접 불러 볼 수 있게 한다
(window as any).runInference = runInference;

const $ = (id: string) => document.getElementById(id)!;
const status = $("status");
const canvas = $("view") as HTMLCanvasElement;
const COLORS: Record<string, string> = { Boxcar: "#e6194b", "Ice pick": "#4363d8", Rolling: "#3cb44b", "Hypertrophic/Keloid": "#f58231", Normal: "#808080" };

async function draw(file: Blob, result: InferenceResult) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bmp, 0, 0);
  ctx.lineWidth = Math.max(2, bmp.width / 400);
  ctx.font = `${Math.max(12, bmp.width / 60)}px sans-serif`;
  for (const x of result.lesions) {
    ctx.strokeStyle = ctx.fillStyle = COLORS[x.class] ?? "#000";
    ctx.strokeRect(x.box[0], x.box[1], x.box[2] - x.box[0], x.box[3] - x.box[1]);
    ctx.fillText(`${x.class} ${Math.round(x.prob * 100)}%`, x.box[0], Math.max(12, x.box[1] - 4));
  }
}

($("file") as HTMLInputElement).addEventListener("change", async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    const result = await runInference(file, {
      onProgress: (p) => {
        const pct = p.total ? ` ${Math.round(((p.loaded ?? 0) / p.total) * 100)}%` : "";
        status.textContent = { download: "모델 내려받는 중", load: "모델 준비 중", detect: "흉터 찾는 중", classify: "유형 분류 중" }[p.stage] + pct;
      },
    });
    status.textContent = `흉터 ${result.summary.n_lesions}개`;
    $("timing").textContent = JSON.stringify({ ...result.timing_ms, n_lesions: result.summary.n_lesions, image_size: result.image_size, threads: navigator.hardwareConcurrency, isolated: crossOriginIsolated, ua: navigator.userAgent }, null, 2);
    $("result").textContent = JSON.stringify(result, null, 2);
    await draw(file, result);
  } catch (err) {
    status.textContent = "오류: " + (err as Error).message;
  }
});
