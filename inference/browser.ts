/**
 * 브라우저 추론 (계약의 RunInference 구현). 사진은 기기 밖으로 나가지 않는다.
 *
 *   import { createInference } from "./inference/browser.ts";
 *   const runInference = createInference({ baseUrl: "/models" });   // models/ 폴더를 정적 파일로 둔 주소
 *   const result = await runInference(file, { onProgress: (p) => ... });
 *
 * 모델 파일은 처음 한 번만 내려받아 Cache Storage 에 넣어 두고, 다음부터는 거기서 읽는다.
 * 세션(메모리에 올린 모델)은 한 번 만들면 탭이 열려 있는 동안 다시 쓴다.
 *
 * 실행 방식은 WASM(CPU)이다. 2단계 모델은 INT8 양자화 모델이라 WebGPU 로는 돌지 않는다.
 * 여러 스레드를 쓰려면 페이지가 교차 출처 격리(COOP: same-origin, COEP: require-corp) 상태여야 하고,
 * 아니면 ONNX Runtime 이 알아서 한 스레드로 돈다.
 */
import * as ort from "onnxruntime-web";

import type { InferenceOptions, InferenceResult, RunInference } from "../contract/types.ts";
import { runPipeline } from "./core.ts";
import type { ModelMeta, Pixels, Runner } from "./core.ts";

export interface InferenceConfig {
  /** meta.json 과 .onnx 파일이 있는 주소. 예: "/models" */
  baseUrl: string;
  /** 2단계에 한 번에 넣는 크롭 수 (기본 8) */
  batch?: number;
  /** ONNX Runtime 의 .wasm 파일이 있는 주소. 예: "/ort/". 안 주면 번들러가 정한 위치에서 찾는다 */
  wasmPaths?: string;
  /** Cache Storage 이름. 모델을 바꾸면 이름도 바꿔서 옛 파일을 쓰지 않게 한다 */
  cacheName?: string;
}

type Progress = NonNullable<InferenceOptions["onProgress"]>;

interface Loaded {
  meta: ModelMeta;
  runner: Runner;
}

/** 파일 하나를 받는다. 캐시에 있으면 캐시에서 읽고 fromCache=true */
async function fetchCached(url: string, cacheName: string, onChunk: (n: number) => void): Promise<{ buf: ArrayBuffer; fromCache: boolean }> {
  const cache = typeof caches !== "undefined" ? await caches.open(cacheName).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return { buf: await hit.arrayBuffer(), fromCache: true };

  const res = await fetch(url);
  if (!res.ok) throw new Error(`모델 파일을 받지 못했습니다: ${url} (${res.status})`);
  const reader = res.body?.getReader();
  let buf: ArrayBuffer;
  if (!reader) {
    buf = await res.arrayBuffer();
    onChunk(buf.byteLength);
  } else {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      onChunk(value.byteLength);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.byteLength; }
    buf = all.buffer;
  }
  // 저장 공간이 모자라면 캐시에 못 넣을 수 있다. 그래도 이번 추론은 계속한다.
  await cache?.put(url, new Response(buf, { headers: { "Content-Type": "application/octet-stream" } })).catch(() => {});
  return { buf, fromCache: false };
}

async function contentLength(url: string): Promise<number> {
  try {
    const res = await fetch(url, { method: "HEAD" });
    return Number(res.headers.get("content-length")) || 0;
  } catch {
    return 0;
  }
}

function makeRunner(yolo: ort.InferenceSession, stage2: ort.InferenceSession): Runner {
  return {
    async detect(input, width, height) {
      const out = await yolo.run({ [yolo.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, height, width]) });
      const t = out[yolo.outputNames[0]];
      return { data: t.data as Float32Array, dims: t.dims };
    },
    async classify(input, n, size) {
      const out = await stage2.run({ [stage2.inputNames[0]]: new ort.Tensor("float32", input, [n, 3, size, size]) });
      return out[stage2.outputNames[0]].data as Float32Array;
    },
  };
}

/** 사진을 RGBA 픽셀로 바꾼다. 휴대폰 사진의 회전 정보(EXIF)를 반영해 화면에 보이는 방향과 같게 한다. */
async function toPixels(image: Blob | HTMLImageElement | ImageBitmap): Promise<Pixels> {
  let src: ImageBitmap | HTMLImageElement;
  let w: number;
  let h: number;
  let close: (() => void) | undefined;
  if (image instanceof Blob) {
    const bmp = await createImageBitmap(image, { imageOrientation: "from-image" });
    src = bmp; w = bmp.width; h = bmp.height; close = () => bmp.close();
  } else if (typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement) {
    if (!image.complete) await image.decode();
    src = image; w = image.naturalWidth; h = image.naturalHeight;
  } else {
    src = image as ImageBitmap; w = src.width; h = src.height;
  }
  const canvas = typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!ctx) throw new Error("canvas 를 만들 수 없습니다");
  ctx.drawImage(src, 0, 0);
  const data = ctx.getImageData(0, 0, w, h).data;
  close?.();
  return { data, width: w, height: h };
}

export function createInference(config: InferenceConfig): RunInference & { preload: (onProgress?: Progress) => Promise<void> } {
  const base = config.baseUrl.replace(/\/$/, "");
  const cacheName = config.cacheName ?? "painkiller-models-v1";
  if (config.wasmPaths) ort.env.wasm.wasmPaths = config.wasmPaths;
  let loading: Promise<Loaded> | null = null;
  /** 첫 로드에서 잰 시간. 그 로드를 기다린 호출 한 번에만 실어 보낸다 */
  let firstTiming: { model_download: number; model_load: number } | null = null;

  async function load(onProgress?: Progress): Promise<Loaded> {
    const t0 = performance.now();
    const meta: ModelMeta = await fetch(`${base}/meta.json`).then((r) => {
      if (!r.ok) throw new Error(`meta.json 을 받지 못했습니다 (${r.status})`);
      return r.json();
    });
    const urls = [`${base}/${meta.yolo.file}`, `${base}/${meta.stage2.file}`];
    const sizes = await Promise.all(urls.map(contentLength));
    const total = sizes.reduce((a, b) => a + b, 0) || undefined;
    let loaded = 0;
    const onChunk = (n: number) => { loaded += n; onProgress?.({ stage: "download", loaded, total }); };
    const files = await Promise.all(urls.map((u) => fetchCached(u, cacheName, onChunk)));
    const t1 = performance.now();

    onProgress?.({ stage: "load" });
    const opt: ort.InferenceSession.SessionOptions = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    const yolo = await ort.InferenceSession.create(new Uint8Array(files[0].buf), opt);
    const stage2 = await ort.InferenceSession.create(new Uint8Array(files[1].buf), opt);
    const t2 = performance.now();

    const downloaded = files.some((f) => !f.fromCache);
    firstTiming = { model_download: downloaded ? Math.round(t1 - t0) : 0, model_load: Math.round(t2 - t1) };
    return { meta, runner: makeRunner(yolo, stage2) };
  }

  function ensure(onProgress?: Progress): Promise<Loaded> {
    if (!loading) {
      loading = load(onProgress).catch((e) => {
        loading = null; // 실패하면 다음 호출에서 다시 시도한다
        throw e;
      });
    }
    return loading;
  }

  const run = async (image: Blob | HTMLImageElement | ImageBitmap, opts: InferenceOptions = {}): Promise<InferenceResult> => {
    const { meta, runner } = await ensure(opts.onProgress);
    const first = firstTiming;
    firstTiming = null;
    const px = await toPixels(image);
    const result = await runPipeline(px, runner, meta, {
      conf: opts.conf,
      batch: config.batch,
      onStage: (stage, loaded, total) => opts.onProgress?.({ stage, loaded, total }),
    });
    if (first) {
      result.timing_ms.model_load = first.model_load;
      result.timing_ms.model_download = first.model_download;
      result.timing_ms.total += first.model_download + first.model_load;
    }
    return result;
  };

  return Object.assign(run, {
    /** 사진을 고르기 전에 모델을 미리 받아 둘 때 부른다 */
    preload: async (onProgress?: Progress) => { await ensure(onProgress); },
  });
}
