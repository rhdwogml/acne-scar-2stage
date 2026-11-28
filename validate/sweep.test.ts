/**
 * θ·δ 검증 스크립트 테스트 (가짜 검증 결과 사용)
 *
 *   node --test "validate/*.test.ts"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ClassProbs, InferenceResult, Lesion, ScarClass, TreatmentMapping } from "../contract/types.ts";
import { createRecommender } from "../recommend/engine.ts";
import { best, evaluate, readJsonl, report, sweep, toCsv, THETAS, DELTAS, type ValRecord } from "./sweep.ts";

const here = dirname(fileURLToPath(import.meta.url));
const mapping: TreatmentMapping = JSON.parse(readFileSync(join(here, "..", "contract", "data", "treatments.json"), "utf8"));
const recommend = createRecommender(mapping, []);
const ALL: ScarClass[] = ["Boxcar", "Ice pick", "Rolling", "Hypertrophic/Keloid", "Normal"];

function lesion(p: Partial<ClassProbs>): Lesion {
  const rest = ALL.filter((c) => !(c in p));
  const left = 1 - Object.values(p).reduce((s, x) => s + (x ?? 0), 0);
  const probs = Object.fromEntries(ALL.map((c) => [c, c in p ? p[c]! : left / rest.length])) as ClassProbs;
  const top = ALL.reduce((a, c) => (probs[c] > probs[a] ? c : a), ALL[0]);
  return {
    box: [10, 10, 50, 50], det_conf: 0.8, det_class: top, class: top, class_ko: top, prob: probs[top], probs,
    atrophic_prob: probs.Boxcar + probs["Ice pick"] + probs.Rolling,
  };
}

function result(lesions: Lesion[]): InferenceResult {
  const counts: Partial<Record<ScarClass, number>> = {};
  lesions.forEach((l) => (counts[l.class] = (counts[l.class] ?? 0) + 1));
  const atro = lesions.filter((l) => l.class !== "Normal" && l.class !== "Hypertrophic/Keloid");
  return {
    image_size: [100, 100], conf_threshold: 0.25, stage2_model: "vit_cbam", lesions,
    summary: { n_lesions: lesions.length, counts, n_atrophic: atro.length, mean_atrophic_prob: atro.length ? atro.reduce((s, l) => s + l.atrophic_prob, 0) / atro.length : 0 },
  };
}

const rec = (image: string, gt: ValRecord["gt"], ls: Lesion[]): ValRecord => ({ image, gt, result: result(ls) });

// 4장: Rolling 정답(확률 0.6), Rolling 정답(0.35), Hypertrophic 정답인데 Rolling 0.5로 예측, 흉터 없음
const RECS: ValRecord[] = [
  rec("a.jpg", { Rolling: 1 }, [lesion({ Rolling: 0.6 })]),
  rec("b.jpg", { Rolling: 1 }, [lesion({ Rolling: 0.35 })]),
  rec("c.jpg", { "Hypertrophic/Keloid": 1 }, [lesion({ Rolling: 0.5 })]),
  rec("d.jpg", {}, []),
];

test("정밀도·재현율: θ 0.40이면 Rolling 정밀 1/2, 재현 1/2", () => {
  const r = evaluate(RECS, recommend, 0.4, 0.15);
  assert.deepEqual([r.per_type.Rolling.tp, r.per_type.Rolling.fp, r.per_type.Rolling.fn], [1, 1, 1]);
  assert.equal(r.per_type.Rolling.precision, 0.5);
  assert.equal(r.per_type.Rolling.recall, 0.5);
  assert.equal(r.per_type["Hypertrophic/Keloid"].recall, 0);
  assert.equal(r.per_type.Boxcar.precision, null, "정답도 예측도 없으면 null");
  assert.deepEqual(r.status, { ok: 2, normal_only: 0, no_lesion: 1, below_threshold: 1 });
});

test("θ를 낮추면 재현율이 오르고, 높이면 내려간다", () => {
  assert.equal(evaluate(RECS, recommend, 0.3, 0.15).per_type.Rolling.recall, 1);
  assert.equal(evaluate(RECS, recommend, 0.55, 0.15).per_type.Rolling.recall, 0.5);
  assert.equal(evaluate(RECS, recommend, 0.65, 0.15).per_type.Rolling.recall, 0);
});

test("macro-F1은 정답이 있는 유형만 평균한다 (Boxcar·Ice pick 제외)", () => {
  const r = evaluate(RECS, recommend, 0.4, 0.15);
  const expect = ((r.per_type.Rolling.f1 ?? 0) + (r.per_type["Hypertrophic/Keloid"].f1 ?? 0)) / 2;
  assert.equal(r.macro_f1, expect);
});

test("모호 묶음은 Boxcar와 Ice pick을 모두 예측한 것으로 센다", () => {
  const amb = [rec("e.jpg", { Boxcar: 1 }, [lesion({ Boxcar: 0.45, "Ice pick": 0.4 })])];
  const r = evaluate(amb, recommend, 0.4, 0.15);
  assert.equal(r.per_type.Boxcar.tp, 1);
  assert.equal(r.per_type["Ice pick"].fp, 1);
  assert.equal(r.n_ambiguous_group, 1);
  assert.equal(r.n_sum_only, 0, "Boxcar 0.45 혼자서도 θ를 넘음");
  assert.equal(r.atrophic.precision, 1, "패인 흉터 여부로는 맞음");
});

test("두 확률을 더해야만 θ를 넘은 경우를 센다 (해석 1 확인용)", () => {
  const amb = [rec("f.jpg", { "Ice pick": 1 }, [lesion({ "Ice pick": 0.34, Boxcar: 0.33 })])];
  const r = evaluate(amb, recommend, 0.4, 0.15);
  assert.equal(r.status.ok, 1);
  assert.equal(r.n_sum_only, 1);
  assert.equal(evaluate(amb, recommend, 0.4, 0).n_ambiguous_group, 0, "δ 0이면 묶지 않음");
});

test("격자: θ 11개 × δ 7개, 최고 조합 고르기", () => {
  const rows = sweep(RECS, recommend);
  assert.equal(rows.length, THETAS.length * DELTAS.length);
  assert.equal(THETAS[0], 0.2);
  assert.equal(THETAS.at(-1), 0.7);
  assert.equal(DELTAS.at(-1), 0.3);
  const b = best(rows);
  assert.ok(rows.every((r) => r.macro_f1 <= b.macro_f1));
});

test("CSV와 보고서", () => {
  const rows = sweep(RECS, recommend);
  const csv = toCsv(rows).trim().split("\n");
  assert.equal(csv.length, rows.length + 1);
  assert.equal(csv[0].split(",").length, csv[1].split(",").length);
  const txt = report(RECS, rows);
  assert.match(txt, /사진 4장/);
  assert.match(txt, /macro-F1 최고/);
});

test("JSONL 읽기: 계약과 다른 추론 결과는 몇 번째 줄인지 알려 준다", () => {
  const dir = mkdtempSync(join(tmpdir(), "sweep-"));
  const good = join(dir, "good.jsonl");
  writeFileSync(good, RECS.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(readJsonl(good).length, 4);
  const bad = join(dir, "bad.jsonl");
  writeFileSync(bad, JSON.stringify(RECS[0]) + "\n" + JSON.stringify({ image: "x.jpg", gt: {}, result: { lesions: "no" } }) + "\n");
  assert.throws(() => readJsonl(bad), /2번째 줄\(x\.jpg\)/);
});
