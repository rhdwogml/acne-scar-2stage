/**
 * 브라우저용 추론 코드(core.ts)가 Python ScarPipeline.predict() 와 같은 결과를 내는지 확인한다.
 * 브라우저 대신 Node 에서 같은 ONNX 파일과 같은 계산 코드를 돌린다.
 *
 *   python export/verify_onnx.py --image <사진 폴더> --dump <폴더>     # 사진 픽셀과 Python 결과를 저장
 *   cd inference; npm install; cd ..
 *   node inference/node-check.ts <폴더> [fp32]
 *
 * 둘째 인자로 fp32 를 주면 양자화 전 모델(models/vit_cbam_scar.fp32.onnx)로 돌린다.
 * 전처리·후처리가 맞는지 볼 때는 fp32, 실제 배포 모델의 차이를 볼 때는 기본값(INT8)을 쓴다.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as ort from "onnxruntime-node";

import { checkInference } from "../contract/check.ts";
import type { InferenceResult } from "../contract/types.ts";
import { runPipeline } from "./core.ts";
import type { ModelMeta, Runner } from "./core.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2];
const fp32 = process.argv[3] === "fp32";
if (!dir) {
  console.error("사용법: node inference/node-check.ts <verify_onnx.py --dump 폴더> [fp32]");
  process.exit(2);
}

const meta: ModelMeta = JSON.parse(readFileSync(join(root, "models", "meta.json"), "utf8"));
const stage2File = fp32 ? meta.stage2.file.replace(".int8.", ".fp32.") : meta.stage2.file;
const yolo = await ort.InferenceSession.create(join(root, "models", meta.yolo.file));
const stage2 = await ort.InferenceSession.create(join(root, "models", stage2File));
const runner: Runner = {
  async detect(input, width, height) {
    const t = (await yolo.run({ [yolo.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, height, width]) }))[yolo.outputNames[0]];
    return { data: t.data as Float32Array, dims: t.dims };
  },
  async classify(input, n, size) {
    return (await stage2.run({ [stage2.inputNames[0]]: new ort.Tensor("float32", input, [n, 3, size, size]) }))[stage2.outputNames[0]].data as Float32Array;
  },
};

function iou(a: number[], b: number[]) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - w * h);
}

const cases = readdirSync(dir).filter((d) => existsSync(join(dir, d, "python.json"))).sort();
const total = { images: 0, py: 0, js: 0, matched: 0, sameBox: 0, sameClass: 0, maxBoxDiff: 0, maxProbDiff: 0, sumProbDiff: 0, contractErrors: 0, ms: 0 };
for (const c of cases) {
  const py: InferenceResult = JSON.parse(readFileSync(join(dir, c, "python.json"), "utf8"));
  const [width, height] = py.image_size;
  const data = new Uint8Array(readFileSync(join(dir, c, "image.rgba")));
  const js = await runPipeline({ data, width, height }, runner, meta, { conf: py.conf_threshold });
  total.contractErrors += checkInference(js).length;
  total.images++;
  total.py += py.lesions.length;
  total.js += js.lesions.length;
  total.ms += js.timing_ms.total;
  // Python 의 각 흉터에 가장 많이 겹치는 JS 흉터를 짝짓는다
  const used = new Set<number>();
  for (const p of py.lesions) {
    let best = -1;
    let bestIou = 0.5;
    js.lesions.forEach((q, i) => {
      const v = iou(p.box, q.box);
      if (!used.has(i) && v > bestIou) { best = i; bestIou = v; }
    });
    if (best < 0) continue;
    used.add(best);
    const q = js.lesions[best];
    total.matched++;
    const boxDiff = Math.max(...p.box.map((v, i) => Math.abs(v - q.box[i])));
    if (boxDiff === 0) total.sameBox++;
    total.maxBoxDiff = Math.max(total.maxBoxDiff, boxDiff);
    if (p.class === q.class) total.sameClass++;
    const probDiff = Math.max(...Object.keys(p.probs).map((k) => Math.abs((p.probs as any)[k] - (q.probs as any)[k])));
    total.maxProbDiff = Math.max(total.maxProbDiff, probDiff);
    total.sumProbDiff += probDiff;
  }
}

console.log(JSON.stringify({
  stage2_file: stage2File,
  images: total.images,
  lesions_python: total.py,
  lesions_js: total.js,
  matched: total.matched,
  identical_box: total.sameBox,
  max_box_diff_px: total.maxBoxDiff,
  same_class: total.sameClass,
  max_prob_diff: Math.round(total.maxProbDiff * 1e4) / 1e4,
  mean_prob_diff: total.matched ? Math.round((total.sumProbDiff / total.matched) * 1e4) / 1e4 : 0,
  contract_errors: total.contractErrors,
  ms_per_image_node_cpu: Math.round(total.ms / Math.max(1, total.images)),
}, null, 2));
if (total.contractErrors) process.exit(1);
