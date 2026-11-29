/**
 * 2단계 추론의 계산 부분 (1단계 YOLO11n 탐지 → 상자 크롭 → 2단계 ViT-CBAM 분류)
 *
 * 브라우저 기능(DOM, canvas)과 ONNX Runtime 을 직접 쓰지 않는다. 그래서 브라우저(browser.ts)와
 * Node(node-check.ts)가 같은 코드를 쓰고, Python ScarPipeline.predict() 와 결과를 비교할 수 있다.
 *
 * 전처리는 Python 쪽과 같은 방식으로 직접 계산한다.
 *   1단계: 비율을 유지해 640 안에 맞추고 32의 배수가 되는 만큼만 회색(114)으로 채움 (Ultralytics LetterBox, cv2 선형 보간)
 *   2단계: 상자를 잘라 224x224 로 바꿈 (Pillow BILINEAR, 줄일 때 주변 픽셀을 평균) → ImageNet 평균·표준편차로 정규화
 */
import type { InferenceResult, Lesion, ScarClass } from "../contract/types.ts";

/** RGBA 8비트 픽셀 (canvas 의 ImageData 와 같은 모양) */
export interface Pixels {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** models/meta.json (export/export_onnx.py 가 만든다) */
export interface ModelMeta {
  stage2_model: "vit_cbam" | "resnet50";
  yolo: { file: string; size: number; stride: number; names: string[]; iou: number; max_det: number; pad_value: number };
  stage2: { file: string; size: number; mean: number[]; std: number[]; classes: string[] };
  labels: Record<string, ScarClass>;
  labels_ko: Record<string, string>;
}

/** 모델 실행기. 브라우저는 onnxruntime-web, Node 는 onnxruntime-node 로 만든다. */
export interface Runner {
  /** 입력 [1,3,height,width] → 출력 [1,4+클래스수,후보수] */
  detect(input: Float32Array, width: number, height: number): Promise<{ data: Float32Array; dims: readonly number[] }>;
  /** 입력 [n,3,S,S] → 출력 logits [n,클래스수] */
  classify(input: Float32Array, n: number, size: number): Promise<Float32Array>;
}

/** Python round() 와 같은 반올림 (0.5 는 짝수 쪽으로) */
export function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/* ───────────────────────── 1단계 전처리 ───────────────────────── */

export interface Letterboxed {
  /** [3, height, width] */
  input: Float32Array;
  width: number;
  height: number;
  /** 모델 입력 좌표 → 원본 좌표로 되돌릴 때 쓰는 값: 원본 = (입력 - pad) / gain */
  gain: number;
  padX: number;
  padY: number;
}

/**
 * 긴 변을 size 에 맞춰 줄이고, 가로·세로가 stride 의 배수가 되는 만큼만 회색을 채운다.
 * (Python 의 YOLO.predict 와 같은 방식. 640x640 정사각형으로 가득 채우면 탐지 결과가 Python 과 달라진다.)
 * 예: 1280x960 사진 → 640x480 입력, 600x400 사진 → 640x448 입력(위아래 11픽셀씩 채움)
 */
export function letterbox(px: Pixels, size: number, padValue = 114, stride = 32): Letterboxed {
  const { data, width: W, height: H } = px;
  const r = Math.min(size / H, size / W);
  const nw = roundHalfEven(W * r);
  const nh = roundHalfEven(H * r);
  const dw = ((size - nw) % stride) / 2;
  const dh = ((size - nh) % stride) / 2;
  const left = Math.round(dw - 0.1) + 0; // + 0 은 -0 을 0 으로
  const top = Math.round(dh - 0.1) + 0;
  const inW = nw + left + Math.round(dw + 0.1);
  const inH = nh + top + Math.round(dh + 0.1);
  // 되돌릴 때 쓰는 값은 Ultralytics scale_boxes 와 같은 식으로 구한다
  const gain = Math.min(inH / H, inW / W);
  const padX = Math.round((inW - W * gain) / 2 - 0.1) + 0;
  const padY = Math.round((inH - H * gain) / 2 - 0.1) + 0;
  const area = inW * inH;
  const input = new Float32Array(3 * area).fill(padValue / 255);

  // 가로 방향 보간 위치는 모든 줄이 같으므로 한 번만 계산한다
  const sx = W / nw;
  const sy = H / nh;
  const x0 = new Int32Array(nw);
  const x1 = new Int32Array(nw);
  const fx = new Float32Array(nw);
  for (let x = 0; x < nw; x++) {
    const s = Math.max(0, (x + 0.5) * sx - 0.5);
    const i = Math.min(Math.floor(s), W - 1);
    x0[x] = i * 4;
    x1[x] = Math.min(i + 1, W - 1) * 4;
    fx[x] = s - i;
  }
  for (let y = 0; y < nh; y++) {
    const s = Math.max(0, (y + 0.5) * sy - 0.5);
    const i = Math.min(Math.floor(s), H - 1);
    const fy = s - i;
    const r0 = i * W * 4;
    const r1 = Math.min(i + 1, H - 1) * W * 4;
    const row = (y + top) * inW + left;
    for (let x = 0; x < nw; x++) {
      const a = r0 + x0[x], b = r0 + x1[x], c = r1 + x0[x], d = r1 + x1[x];
      const wx = fx[x];
      for (let ch = 0; ch < 3; ch++) {
        const top = data[a + ch] + (data[b + ch] - data[a + ch]) * wx;
        const bot = data[c + ch] + (data[d + ch] - data[c + ch]) * wx;
        input[ch * area + row + x] = Math.round(top + (bot - top) * fy) / 255;
      }
    }
  }
  return { input, width: inW, height: inH, gain, padX, padY };
}

/* ───────────────────────── 1단계 후처리 ───────────────────────── */

function iou(a: number[], b: number[]): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter);
}

export interface RawDetection {
  /** 모델 입력 기준 좌표 [x1,y1,x2,y2] */
  box: number[];
  conf: number;
  cls: number;
}

/**
 * YOLO 출력([1,4+nc,N], 값 순서는 cx,cy,w,h,클래스 점수들)에서 상자를 고른다.
 * 점수가 conf 를 넘는 후보만 남기고, 같은 클래스끼리 많이 겹치는(IoU > iouThr) 상자는 점수 높은 것만 남긴다.
 * 돌려주는 상자는 모델 입력 기준 좌표, 점수 높은 순.
 */
export function decodeDetections(
  out: { data: Float32Array; dims: readonly number[] },
  conf: number,
  iouThr: number,
  maxDet: number,
): RawDetection[] {
  const nc = out.dims[1] - 4;
  const n = out.dims[2];
  const d = out.data;
  const cand: RawDetection[] = [];
  for (let i = 0; i < n; i++) {
    let best = 0;
    let cls = 0;
    for (let c = 0; c < nc; c++) {
      const s = d[(4 + c) * n + i];
      if (s > best) { best = s; cls = c; }
    }
    if (best <= conf) continue;
    const cx = d[i], cy = d[n + i], w = d[2 * n + i], h = d[3 * n + i];
    cand.push({ box: [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], conf: best, cls });
  }
  cand.sort((a, b) => b.conf - a.conf);
  const keep: RawDetection[] = [];
  for (const c of cand) {
    if (keep.length >= maxDet) break;
    let ok = true;
    for (const k of keep) {
      if (k.cls === c.cls && iou(k.box, c.box) > iouThr) { ok = false; break; }
    }
    if (ok) keep.push(c);
  }
  return keep;
}

/** 모델 입력 기준 상자를 원본 사진 좌표로 되돌리고 사진 밖으로 나간 부분을 자른다 */
export function toOriginal(box: number[], lb: Letterboxed, W: number, H: number): [number, number, number, number] {
  const cx = (v: number) => Math.min(W, Math.max(0, (v - lb.padX) / lb.gain));
  const cy = (v: number) => Math.min(H, Math.max(0, (v - lb.padY) / lb.gain));
  return [cx(box[0]), cy(box[1]), cx(box[2]), cy(box[3])];
}

/* ───────────────────────── 2단계 전처리 ───────────────────────── */

/** 한 방향의 보간 계수 (Pillow 의 BILINEAR 크기 변경과 같은 계산) */
function coeffs(inSize: number, outSize: number) {
  const scale = inSize / outSize;
  const fscale = Math.max(scale, 1);
  const support = fscale;
  const start = new Int32Array(outSize);
  const weights: Float32Array[] = [];
  for (let o = 0; o < outSize; o++) {
    const center = (o + 0.5) * scale;
    const lo = Math.max(0, Math.trunc(center - support + 0.5));
    const hi = Math.min(inSize, Math.trunc(center + support + 0.5));
    const w = new Float32Array(hi - lo);
    let sum = 0;
    for (let k = 0; k < w.length; k++) {
      const t = Math.abs((k + lo - center + 0.5) / fscale);
      w[k] = t < 1 ? 1 - t : 0;
      sum += w[k];
    }
    if (sum !== 0) for (let k = 0; k < w.length; k++) w[k] /= sum;
    start[o] = lo;
    weights.push(w);
  }
  return { start, weights };
}

const clamp8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/**
 * 사진에서 상자(정수 좌표)를 잘라 size x size 로 바꾸고 정규화해서 out 의 offset 위치에 [3,size,size] 로 쓴다.
 */
export function cropToTensor(
  px: Pixels, box: readonly number[], size: number, mean: readonly number[], std: readonly number[],
  out: Float32Array, offset: number,
): void {
  const [bx1, by1, bx2, by2] = box;
  const cw = bx2 - bx1;
  const ch = by2 - by1;
  const hx = coeffs(cw, size);
  const vy = coeffs(ch, size);
  // 가로로 먼저 바꾸고(ch 줄 x size 칸), 그다음 세로로 바꾼다. Pillow 처럼 중간 결과도 8비트로 반올림한다.
  const tmp = new Uint8Array(ch * size * 3);
  for (let y = 0; y < ch; y++) {
    const row = ((by1 + y) * px.width + bx1) * 4;
    for (let x = 0; x < size; x++) {
      const w = hx.weights[x];
      const s = hx.start[x];
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < w.length; k++) {
        const p = row + (s + k) * 4;
        r += px.data[p] * w[k]; g += px.data[p + 1] * w[k]; b += px.data[p + 2] * w[k];
      }
      const t = (y * size + x) * 3;
      tmp[t] = clamp8(r); tmp[t + 1] = clamp8(g); tmp[t + 2] = clamp8(b);
    }
  }
  const area = size * size;
  for (let y = 0; y < size; y++) {
    const w = vy.weights[y];
    const s = vy.start[y];
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = 0; k < w.length; k++) {
        const t = ((s + k) * size + x) * 3;
        r += tmp[t] * w[k]; g += tmp[t + 1] * w[k]; b += tmp[t + 2] * w[k];
      }
      const i = offset + y * size + x;
      out[i] = (clamp8(r) / 255 - mean[0]) / std[0];
      out[i + area] = (clamp8(g) / 255 - mean[1]) / std[1];
      out[i + 2 * area] = (clamp8(b) / 255 - mean[2]) / std[2];
    }
  }
}

export function softmax(logits: ArrayLike<number>, from: number, n: number): number[] {
  let mx = -Infinity;
  for (let i = 0; i < n; i++) mx = Math.max(mx, logits[from + i]);
  const e: number[] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) { e.push(Math.exp(logits[from + i] - mx)); sum += e[i]; }
  return e.map((v) => v / sum);
}

/* ───────────────────────── 결과 조립 ───────────────────────── */

const ATROPHIC: readonly ScarClass[] = ["Boxcar", "Ice pick", "Rolling"];

/** 흉터 하나의 결과. probs 는 meta.stage2.classes 순서의 확률 */
export function makeLesion(meta: ModelMeta, box: [number, number, number, number], conf: number, cls: number, probs: number[]): Lesion {
  const names = meta.stage2.classes;
  let top = 0;
  for (let i = 1; i < probs.length; i++) if (probs[i] > probs[top]) top = i;
  const byLabel = {} as Record<ScarClass, number>;
  let atrophic = 0;
  names.forEach((name, i) => {
    const label = meta.labels[name];
    byLabel[label] = round4(probs[i]);
    if (ATROPHIC.includes(label)) atrophic += probs[i];
  });
  const detName = meta.yolo.names[cls];
  return {
    box,
    det_conf: round4(conf),
    det_class: meta.labels[detName] ?? detName,
    class: meta.labels[names[top]],
    class_ko: meta.labels_ko[names[top]],
    prob: round4(probs[top]),
    probs: byLabel,
    atrophic_prob: round4(atrophic),
  };
}

export function summarize(lesions: Lesion[]): InferenceResult["summary"] {
  const counts: Partial<Record<ScarClass, number>> = {};
  for (const x of lesions) counts[x.class] = (counts[x.class] ?? 0) + 1;
  const atrophic = lesions.filter((x) => ATROPHIC.includes(x.class));
  const mean = atrophic.length ? atrophic.reduce((s, x) => s + x.atrophic_prob, 0) / atrophic.length : 0;
  return { n_lesions: lesions.length, counts, n_atrophic: atrophic.length, mean_atrophic_prob: round4(mean) };
}

/* ───────────────────────── 전체 흐름 ───────────────────────── */

export interface PipelineOptions {
  conf?: number;
  /** 2단계에 한 번에 넣는 크롭 수. 휴대폰 메모리를 생각해 작게 잡는다 */
  batch?: number;
  onStage?: (stage: "detect" | "classify", loaded?: number, total?: number) => void;
  now?: () => number;
}

export type TimedResult = InferenceResult & { timing_ms: NonNullable<InferenceResult["timing_ms"]> };

/** timing_ms 중 model_download, model_load 는 호출한 쪽(browser.ts)이 채운다 */
export async function runPipeline(px: Pixels, runner: Runner, meta: ModelMeta, opts: PipelineOptions = {}): Promise<TimedResult> {
  const conf = opts.conf ?? 0.25;
  const batch = opts.batch ?? 8;
  const now = opts.now ?? (() => performance.now());
  const { width: W, height: H } = px;

  const t0 = now();
  opts.onStage?.("detect");
  const lb = letterbox(px, meta.yolo.size, meta.yolo.pad_value, meta.yolo.stride);
  const raw = await runner.detect(lb.input, lb.width, lb.height);
  const dets = decodeDetections(raw, conf, meta.yolo.iou, meta.yolo.max_det);
  const t1 = now();

  // Python 과 같은 순서: 정수로 반올림 → 사진 안으로 자름 → 너비·높이가 1픽셀 미만이면 버림
  const kept: { box: [number, number, number, number]; conf: number; cls: number }[] = [];
  for (const d of dets) {
    const b = toOriginal(d.box, lb, W, H);
    const box: [number, number, number, number] = [
      Math.max(0, roundHalfEven(b[0])), Math.max(0, roundHalfEven(b[1])),
      Math.min(W, roundHalfEven(b[2])), Math.min(H, roundHalfEven(b[3])),
    ];
    if (box[2] - box[0] < 1 || box[3] - box[1] < 1) continue;
    kept.push({ box, conf: d.conf, cls: d.cls });
  }

  const S = meta.stage2.size;
  const nc = meta.stage2.classes.length;
  const lesions: Lesion[] = [];
  for (let i = 0; i < kept.length; i += batch) {
    opts.onStage?.("classify", i, kept.length);
    const part = kept.slice(i, i + batch);
    const input = new Float32Array(part.length * 3 * S * S);
    part.forEach((k, j) => cropToTensor(px, k.box, S, meta.stage2.mean, meta.stage2.std, input, j * 3 * S * S));
    const logits = await runner.classify(input, part.length, S);
    part.forEach((k, j) => lesions.push(makeLesion(meta, k.box, k.conf, k.cls, softmax(logits, j * nc, nc))));
  }
  if (kept.length) opts.onStage?.("classify", kept.length, kept.length);
  const t2 = now();

  return {
    image_size: [W, H],
    conf_threshold: conf,
    stage2_model: meta.stage2_model,
    lesions,
    summary: summarize(lesions),
    timing_ms: { model_load: 0, detect: Math.round(t1 - t0), classify: Math.round(t2 - t1), total: Math.round(t2 - t0) },
  };
}
