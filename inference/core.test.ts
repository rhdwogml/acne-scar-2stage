/**
 * 추론 계산 부분 테스트 (모델 파일 없이 돈다)
 *
 *   node --test "inference/*.test.ts"
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { checkInference } from "../contract/check.ts";
import { cropToTensor, decodeDetections, letterbox, roundHalfEven, runPipeline, softmax, toOriginal } from "./core.ts";
import type { ModelMeta, Pixels, Runner } from "./core.ts";

const meta: ModelMeta = {
  stage2_model: "vit_cbam",
  yolo: { file: "y.onnx", size: 640, stride: 32, names: ["Boxcar Scar", "ice pick Scar"], iou: 0.7, max_det: 300, pad_value: 114 },
  stage2: {
    file: "v.onnx", size: 224, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225],
    classes: ["Boxcar Scar", "Hypertrophic Scar", "Normal Skin", "Rolling Scar", "ice pick Scar"],
  },
  labels: { "Boxcar Scar": "Boxcar", "ice pick Scar": "Ice pick", "Rolling Scar": "Rolling", "Hypertrophic Scar": "Hypertrophic/Keloid", "Normal Skin": "Normal" },
  labels_ko: { "Boxcar Scar": "박스카", "ice pick Scar": "아이스픽", "Rolling Scar": "롤링", "Hypertrophic Scar": "비후성·켈로이드성", "Normal Skin": "정상 피부" },
};

function solid(width: number, height: number, rgb: [number, number, number]): Pixels {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  return { data, width, height };
}

/** YOLO 출력 모양([1,4+nc,N])으로 상자들을 넣는다. 상자: [cx,cy,w,h,클래스,점수] */
function yoloOut(boxes: number[][], nc = 2) {
  const n = boxes.length;
  const data = new Float32Array((4 + nc) * n);
  boxes.forEach(([cx, cy, w, h, cls, score], i) => {
    data[i] = cx; data[n + i] = cy; data[2 * n + i] = w; data[3 * n + i] = h;
    data[(4 + cls) * n + i] = score;
  });
  return { data, dims: [1, 4 + nc, n] };
}

test("roundHalfEven 은 Python round 와 같다", () => {
  assert.deepEqual([0.5, 1.5, 2.5, 2.4, 2.6, 3.5].map(roundHalfEven), [0, 2, 2, 2, 3, 4]);
});

test("letterbox: 4:3 사진은 채우지 않고 640x480 이 된다", () => {
  const lb = letterbox(solid(1280, 960, [255, 0, 0]), 640);
  assert.deepEqual([lb.width, lb.height, lb.gain, lb.padX, lb.padY], [640, 480, 0.5, 0, 0]);
  assert.equal(lb.input.length, 3 * 640 * 480);
  assert.equal(lb.input[0], 1);                    // R 채널
  assert.equal(lb.input[640 * 480], 0);            // G 채널
});

test("letterbox: 32의 배수가 되는 만큼만 회색을 채운다", () => {
  // 600x400 → 640x427 로 줄이고 위 10줄, 아래 11줄을 채워 640x448
  const lb = letterbox(solid(600, 400, [255, 0, 0]), 640);
  assert.deepEqual([lb.width, lb.height], [640, 448]);
  assert.ok(Math.abs(lb.input[9 * 640] - 114 / 255) < 1e-6);
  assert.equal(lb.input[10 * 640], 1);
  assert.equal(lb.input[436 * 640 + 639], 1);
  assert.ok(Math.abs(lb.input[437 * 640] - 114 / 255) < 1e-6);
});

test("toOriginal: 모델 입력 좌표를 원본 좌표로 되돌리고 사진 밖은 자른다", () => {
  const lb = letterbox(solid(1280, 960, [0, 0, 0]), 640);
  assert.deepEqual(toOriginal([100, 180, 200, 280], lb, 1280, 960), [200, 360, 400, 560]);
  assert.deepEqual(toOriginal([-10, 0, 700, 640], lb, 1280, 960), [0, 0, 1280, 960]);
});

test("decodeDetections: 임계값 아래는 버리고, 같은 클래스에서 겹치는 상자는 하나만 남긴다", () => {
  const out = yoloOut([
    [100, 100, 40, 40, 0, 0.9],
    [102, 101, 40, 40, 0, 0.8],   // 첫 상자와 거의 겹침 → 버림
    [102, 101, 40, 40, 1, 0.7],   // 겹치지만 클래스가 다름 → 남김
    [300, 300, 20, 20, 0, 0.2],   // 임계값 아래 → 버림
    [400, 400, 20, 20, 1, 0.6],
  ]);
  const dets = decodeDetections(out, 0.25, 0.7, 300);
  assert.deepEqual(dets.map((d) => [d.cls, Math.round(d.conf * 10) / 10]), [[0, 0.9], [1, 0.7], [1, 0.6]]);
  assert.deepEqual(dets[0].box, [80, 80, 120, 120]);
  assert.equal(decodeDetections(out, 0.25, 0.7, 2).length, 2);
});

test("cropToTensor: 단색 크롭은 크기를 바꿔도 같은 색이고 정규화가 적용된다", () => {
  const out = new Float32Array(3 * 224 * 224);
  cropToTensor(solid(100, 80, [255, 128, 0]), [10, 10, 40, 70], 224, meta.stage2.mean, meta.stage2.std, out, 0);
  const area = 224 * 224;
  for (const i of [0, 1234, area - 1]) {
    assert.ok(Math.abs(out[i] - (1 - 0.485) / 0.229) < 1e-5);
    assert.ok(Math.abs(out[area + i] - (128 / 255 - 0.456) / 0.224) < 1e-5);
    assert.ok(Math.abs(out[2 * area + i] - (0 - 0.406) / 0.225) < 1e-5);
  }
});

test("cropToTensor: 큰 크롭을 줄일 때 주변 픽셀을 평균한다", () => {
  // 448x448 체크무늬(흰·검 1픽셀 교대)를 224 로 줄이면 전체가 회색이 된다
  const px = solid(448, 448, [0, 0, 0]);
  for (let y = 0; y < 448; y++) for (let x = 0; x < 448; x++) if ((x + y) % 2 === 0) px.data.set([255, 255, 255], (y * 448 + x) * 4);
  const out = new Float32Array(3 * 224 * 224);
  cropToTensor(px, [0, 0, 448, 448], 224, [0, 0, 0], [1, 1, 1], out, 0);
  for (const i of [224 * 100 + 100, 224 * 50 + 7]) assert.ok(Math.abs(out[i] - 0.5) < 0.01, String(out[i]));
});

test("softmax 의 합은 1", () => {
  const p = softmax([1, 2, 3, 4, 5, 100], 0, 5);
  assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(p[4] > p[3]);
});

test("runPipeline: 출력이 계약(InferenceResult)을 지킨다", async () => {
  const runner: Runner = {
    detect: async () => yoloOut([[100, 180, 40, 40, 1, 0.9], [300, 300, 30, 30, 0, 0.5]]),
    // 첫 크롭은 ice pick, 둘째는 Normal 이 가장 크게
    classify: async (_input, n) => Float32Array.from([0, 0, 0, 0, 3, 0, 0, 3, 0, 0].slice(0, n * 5)),
  };
  let t = 0;
  const result = await runPipeline(solid(1280, 960, [200, 150, 120]), runner, meta, { now: () => (t += 10) });
  assert.deepEqual(checkInference(result), []);
  assert.deepEqual(result.image_size, [1280, 960]);
  assert.deepEqual(result.lesions[0].box, [160, 320, 240, 400]);      // 입력 좌표 [80,160,120,200] → 원본(2배)
  assert.equal(result.lesions[0].class, "Ice pick");
  assert.equal(result.lesions[0].det_class, "Ice pick");
  assert.equal(result.lesions[1].class, "Normal");
  assert.equal(result.lesions[1].det_class, "Boxcar");
  assert.deepEqual(Object.keys(result.lesions[0].probs).sort(), ["Boxcar", "Hypertrophic/Keloid", "Ice pick", "Normal", "Rolling"]);
  assert.deepEqual(result.summary, { n_lesions: 2, counts: { "Ice pick": 1, Normal: 1 }, n_atrophic: 1, mean_atrophic_prob: result.lesions[0].atrophic_prob });
  assert.deepEqual(result.timing_ms, { model_load: 0, detect: 10, classify: 10, total: 20 });
});

test("runPipeline: 탐지가 없으면 빈 결과", async () => {
  const runner: Runner = {
    detect: async () => yoloOut([[100, 100, 40, 40, 0, 0.1]]),
    classify: async () => { throw new Error("부르면 안 된다"); },
  };
  const result = await runPipeline(solid(640, 640, [0, 0, 0]), runner, meta);
  assert.deepEqual(checkInference(result), []);
  assert.equal(result.summary.n_lesions, 0);
  assert.equal(result.summary.mean_atrophic_prob, 0);
});
