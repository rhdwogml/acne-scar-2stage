/**
 * 추천 엔진 테스트 (제안서 검증 항목 "추천 규칙": 유형별 · 유형 조합별 입력에 대해 매핑표대로 시술이 나오는지)
 *
 *   node --test "recommend/*.test.ts"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ClassProbs, InferenceResult, Lesion, PriceEntry, Recommendation, ScarClass, TreatmentMapping } from "../contract/types.ts";
import { checkRecommendation } from "../contract/check.ts";
import { createRecommender, isAmbiguous } from "./engine.ts";
import { priceStat } from "./price.ts";

const here = dirname(fileURLToPath(import.meta.url));
const load = (p: string) => JSON.parse(readFileSync(join(here, "..", "contract", p), "utf8"));
const mapping: TreatmentMapping = load("data/treatments.json");
const prices: PriceEntry[] = load("mocks/prices.mock.json").entries;
const recommend = createRecommender(mapping, prices);
const mock = (name: string): InferenceResult => load(`mocks/inference.${name}.json`);

/** 테스트용 흉터 하나. main에 준 확률 외 나머지는 남은 확률을 고르게 나눈다 */
function L(main: Partial<ClassProbs>): Lesion {
  const all: ScarClass[] = ["Boxcar", "Ice pick", "Rolling", "Hypertrophic/Keloid", "Normal"];
  const rest = all.filter((c) => !(c in main));
  const left = 1 - Object.values(main).reduce((s, x) => s + (x ?? 0), 0);
  const probs = Object.fromEntries(all.map((c) => [c, c in main ? main[c]! : left / rest.length])) as ClassProbs;
  const top = all.reduce((a, c) => (probs[c] > probs[a] ? c : a), all[0]);
  return {
    box: [10, 10, 30, 30], det_conf: 0.5, det_class: top, class: top, class_ko: "", prob: probs[top], probs,
    atrophic_prob: probs.Boxcar + probs["Ice pick"] + probs.Rolling,
  };
}
const R = (lesions: Lesion[]): InferenceResult => ({
  image_size: [100, 100], conf_threshold: 0.25, stage2_model: "vit_cbam", lesions,
  summary: { n_lesions: lesions.length, counts: {}, n_atrophic: 0, mean_atrophic_prob: 0 },
});
const names = (r: Recommendation, i: number) => r.groups[i].treatments.map((t) => t.name);
const valid = (r: Recommendation) => assert.deepEqual(checkRecommendation(r), [], "계약 모양 위반");

/* ── 유형별 매핑표 (규칙 ⑤) ── */

test("Ice Pick 단독 → TCA CROSS, 펀치 절제, 고주파(RF)", () => {
  const r = recommend(R([L({ "Ice pick": 0.9, Boxcar: 0.05 })]), "천안");
  valid(r);
  assert.equal(r.status, "ok");
  assert.deepEqual(names(r, 0), ["TCA CROSS", "펀치 절제", "고주파(RF)"]);
});

test("Rolling 단독 → 서브시전, 필러, 비박피성 레이저", () => {
  const r = recommend(R([L({ Rolling: 0.8 })]), "천안");
  assert.deepEqual(names(r, 0), ["서브시전", "필러", "비박피성 레이저"]);
});

test("Boxcar 단독 → 레이저 리서페이싱, 펀치 거상·절제(유형별 이름), 화학적 박피(TCA)", () => {
  const r = recommend(R([L({ Boxcar: 0.85, "Ice pick": 0.05 })]), "천안");
  assert.deepEqual(names(r, 0), ["레이저 리서페이싱", "펀치 거상·절제", "화학적 박피(TCA)"]);
});

test("Hypertrophic 단독 → 스테로이드 주사, PDL, 병합", () => {
  const r = recommend(mock("hypertrophic"), "천안");
  valid(r);
  assert.equal(r.groups.length, 1, "확률 낮은 Rolling 1개는 θ 미만이라 빠져야 함");
  assert.deepEqual(names(r, 0), ["병변 내 스테로이드 주사", "혈관 레이저(PDL)", "PDL + 스테로이드 + 5-FU 병합"]);
  assert.equal(r.common.length, 0, "위축성 유형이 없으니 공통 후보 없음");
});

/* ── 상태 (규칙 ②) ── */

test("흉터 0개 → no_lesion", () => {
  const r = recommend(mock("no_lesion"), "천안");
  valid(r);
  assert.equal(r.status, "no_lesion");
});

test("Normal만 → normal_only, 추천 없음", () => {
  const r = recommend(mock("normal_only"), "천안");
  valid(r);
  assert.equal(r.status, "normal_only");
  assert.equal(r.type_stats[0].type, "Normal");
  assert.equal(r.type_stats[0].selected, false);
});

test("모든 유형이 θ 미만 → below_threshold", () => {
  const r = recommend(mock("below_threshold"), "천안");
  valid(r);
  assert.equal(r.status, "below_threshold");
  assert.equal(r.groups.length, 0);
});

test("Normal이 섞여 있어도 흉터 추천에는 영향 없음", () => {
  const r = recommend(R([L({ Normal: 0.7 }), L({ Rolling: 0.8 })]), "천안");
  assert.equal(r.status, "ok");
  assert.deepEqual(r.groups.map((g) => g.label), ["Rolling"]);
});

/* ── 경계값 (θ, δ) ── */

test("θ: 평균 확률이 정확히 0.40이면 추천, 0.39면 제외", () => {
  assert.equal(recommend(R([L({ Rolling: 0.4, Boxcar: 0.2 })]), "천안").status, "ok");
  assert.equal(recommend(R([L({ Rolling: 0.39, Boxcar: 0.2 })]), "천안").status, "below_threshold");
});

test("δ: 차이가 0.15 미만이면 모호, 정확히 0.15면 모호 아님", () => {
  assert.equal(isAmbiguous(L({ "Ice pick": 0.55, Boxcar: 0.41 }), 0.15), true);
  assert.equal(isAmbiguous(L({ "Ice pick": 0.55, Boxcar: 0.4 }), 0.15), false);
  assert.equal(isAmbiguous(L({ Rolling: 0.5, Boxcar: 0.45, "Ice pick": 0.05 }), 0.15), false, "Rolling으로 분류된 흉터는 모호 대상 아님");
});

test("opts로 θ·δ를 바꿀 수 있다 (검증 실험용)", () => {
  const res = R([L({ Rolling: 0.45, Boxcar: 0.2 })]);
  assert.equal(recommend(res, "천안").status, "ok");
  const r = recommend(res, "천안", { theta: 0.5 });
  assert.equal(r.status, "below_threshold");
  assert.deepEqual(r.params, { theta: 0.5, delta: 0.15 });
});

/* ── 모호 묶음 (규칙 ③) ── */

test("모호 묶음: 두 유형 시술을 모두 내고, 겹치는 펀치 절제는 한 번만", () => {
  const r = recommend(R([L({ "Ice pick": 0.5, Boxcar: 0.42 })]), "천안");
  valid(r);
  const g = r.groups[0];
  assert.equal(g.ambiguous, true);
  assert.equal(g.label, "Boxcar 또는 Ice Pick");
  assert.deepEqual(g.types, ["Ice pick", "Boxcar"], "평균 확률이 높은 Ice pick 먼저");
  assert.equal(g.treatments.length, 5);
  assert.equal(g.treatments.filter((t) => t.treatment === "punch_excision").length, 1);
  assert.equal(g.mean_prob, 0.92, "[해석 1] Boxcar + Ice pick 확률");
  assert.equal(r.n_ambiguous_lesions, 1);
});

test("[해석 1] 한 유형 확률이 θ 미만이어도, 모호하면 두 확률을 합쳐 θ와 비교", () => {
  const r = recommend(R([L({ "Ice pick": 0.34, Boxcar: 0.33 })]), "천안");
  assert.equal(r.status, "ok");
  assert.equal(r.groups[0].label, "Boxcar 또는 Ice Pick");
  assert.equal(r.groups[0].mean_prob, 0.67);
});

/* ── 정렬과 공통 후보 (규칙 ④ ⑥) ── */

test("여러 유형: 개수 많은 순 정렬, 모호 묶음 별도, 공통 후보 2개", () => {
  const r = recommend(mock("mixed_atrophic"), "천안");
  valid(r);
  assert.deepEqual(r.groups.map((g) => `${g.label}:${g.count}`), ["Ice Pick:4", "Boxcar:3", "Rolling:2", "Boxcar 또는 Ice Pick:2"]);
  assert.equal(r.n_ambiguous_lesions, 2);
  assert.deepEqual(r.common.map((c) => c.treatments.map((t) => t.name)), [["펀치 절제"], ["필러", "비박피성 레이저"]]);
  assert.equal(r.type_stats.find((s) => s.type === "Ice pick")!.count, 6, "[해석 2] type_stats는 모호 흉터도 원래 class로");
});

test("위축성 유형이 1개면 공통 후보 없음", () => {
  const r = recommend(R([L({ Rolling: 0.8 }), L({ "Hypertrophic/Keloid": 0.8 })]), "천안");
  assert.equal(r.groups.length, 2);
  assert.equal(r.common.length, 0);
});

/* ── 가격 (규칙 ⑦, 평균가 규칙) ── */

test("가격: 정가 3곳 이상이면 평균, 프로모션은 평균에서 빼고 따로", () => {
  const p = priceStat(prices, "천안", "tca_cross");
  assert.equal(p.status, "ok");
  assert.equal(p.n_clinics, 4);
  assert.equal(p.average, 115000, "(100000+120000+90000+150000)/4, 69000 프로모션 제외");
  assert.equal(p.promotion_min, 69000);
  assert.deepEqual(p.range, [90000, 150000]);
  assert.equal(p.collected_month, "2026-11");
});

test("가격: 2곳이면 표본 부족 + 범위, 0곳이면 no_data", () => {
  const p = priceStat(prices, "천안", "subcision");
  assert.equal(p.status, "insufficient");
  assert.equal(p.average, null);
  assert.deepEqual(p.range, [150000, 200000]);
  assert.equal(priceStat(prices, "용인", "subcision").status, "no_data");
});

test("가격: 1회가 아닌 패키지 가격은 평균에 넣지 않음", () => {
  assert.equal(priceStat(prices, "천안", "filler").status, "no_data");
});

test("가격: 이벤트가 최저값은 1회 가격에서만 고른다 (패키지·묶음·용량 단위 제외)", () => {
  const e = (price: number, price_unit: string, is_promotion: boolean): PriceEntry => ({
    region: "강남", clinic: `병원${price}`, treatment_raw: "서브시전", treatment: "subcision", price, price_unit,
    is_promotion, collected_month: "2026-11", source: "",
  });
  const p = priceStat([e(150000, "1회", false), e(90000, "1회", true), e(50000, "묶음 상품", true), e(30000, "1cc", true), e(70000, "3회 패키지", true)], "강남", "subcision");
  assert.equal(p.promotion_min, 90000);
  const onlyBundle = priceStat([e(50000, "묶음 상품", true)], "강남", "subcision");
  assert.equal(onlyBundle.promotion_min, null, "1회 이벤트가가 없으면 표시하지 않음");
  assert.equal(onlyBundle.status, "no_data");
});

test("가격: 한 병원의 여러 정가는 1곳으로 세고, 최근 달만 사용", () => {
  const e = (clinic: string, price: number, month = "2026-11"): PriceEntry => ({
    region: "수원", clinic, treatment_raw: "서브시전", treatment: "subcision", price, price_unit: "1회",
    is_promotion: false, collected_month: month, source: "",
  });
  const p = priceStat([e("A", 100000), e("A", 200000), e("B", 150000), e("C", 150000), e("D", 999999, "2026-10")], "수원", "subcision");
  assert.equal(p.n_clinics, 3);
  assert.equal(p.average, 150000);
  assert.equal(p.collected_month, "2026-11");
});

test("지역을 바꾸면 가격만 바뀐다", () => {
  const res = R([L({ "Ice pick": 0.9, Boxcar: 0.05 })]);
  const a = recommend(res, "천안").groups[0].treatments[0].price;
  const b = recommend(res, "아산").groups[0].treatments[0].price;
  assert.equal(a.status, "ok");
  assert.equal(b.status, "insufficient");
  assert.equal(b.region, "아산");
});

/* ── 순수 함수 ── */

test("입력을 바꾸지 않고, 같은 입력이면 같은 출력", () => {
  const res = mock("mixed_atrophic");
  const before = JSON.stringify(res);
  const a = recommend(res, "천안");
  const b = recommend(res, "천안");
  assert.equal(JSON.stringify(res), before);
  assert.deepEqual(a, b);
});
