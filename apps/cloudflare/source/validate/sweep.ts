/**
 * θ·δ 검증 2단계: collect_val.py가 저장한 결과에 실제 추천 엔진을 θ·δ를 바꿔 가며 돌리고
 * 유형별 정밀도·재현율을 비교한다 (제안서 "서비스 검증 계획 - 임계값 설정").
 *
 *   node validate/sweep.ts                                  ← outputs/val_results.jsonl
 *   node validate/sweep.ts outputs/val_results.jsonl --csv outputs/sweep.csv
 *
 * 무엇을 맞았다고 보나 (사진 단위):
 *   정답 = 그 사진 라벨에 1개 이상 있는 유형 (Normal 제외)
 *   예측 = 엔진이 추천한 묶음의 유형. "Boxcar 또는 Ice Pick" 묶음은 두 유형을 모두 예측한 것으로 센다
 *          (서비스가 두 유형의 시술을 모두 보여 주므로)
 *   유형 t의 정밀도 = t를 추천한 사진 중 실제로 t가 있는 비율
 *   유형 t의 재현율 = t가 있는 사진 중 t를 추천한 비율
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { InferenceResult, Recommend, ScarClass, ScarType, TreatmentMapping } from "../contract/types.ts";
import { checkInference } from "../contract/check.ts";
import { createRecommender, DEFAULT_DELTA, DEFAULT_THETA, isAmbiguous } from "../recommend/engine.ts";

export const TYPES: ScarType[] = ["Boxcar", "Ice pick", "Rolling", "Hypertrophic/Keloid"];
const ATROPHIC = new Set<ScarType>(["Boxcar", "Ice pick", "Rolling"]);

export interface ValRecord {
  image: string;
  gt: Partial<Record<ScarClass, number>>;
  result: InferenceResult;
}

export interface PR {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
}

export interface SweepRow {
  theta: number;
  delta: number;
  per_type: Record<ScarType, PR>;
  /** 정답이 1장 이상 있는 유형들의 F1 평균 */
  macro_f1: number;
  /** "패인 흉터가 있는 사진인가"만 볼 때 (Boxcar·Ice pick 혼동의 영향을 뺀 값) */
  atrophic: PR;
  status: Record<"ok" | "normal_only" | "no_lesion" | "below_threshold", number>;
  /** 모호 묶음이 추천된 사진 수 */
  n_ambiguous_group: number;
  /** 그중 Boxcar·Ice pick 확률을 더해야만 θ를 넘은 사진 수 (README 해석 1) */
  n_sum_only: number;
}

function pr(tp: number, fp: number, fn: number): PR {
  const precision = tp + fp > 0 ? tp / (tp + fp) : null;
  const recall = tp + fn > 0 ? tp / (tp + fn) : null;
  const f1 = precision !== null && recall !== null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : precision === null && recall === null ? null : 0;
  return { tp, fp, fn, precision, recall, f1 };
}

export function evaluate(records: readonly ValRecord[], recommend: Recommend, theta: number, delta: number): SweepRow {
  const c = Object.fromEntries(TYPES.map((t) => [t, { tp: 0, fp: 0, fn: 0 }])) as Record<ScarType, { tp: number; fp: number; fn: number }>;
  const atro = { tp: 0, fp: 0, fn: 0 };
  const status = { ok: 0, normal_only: 0, no_lesion: 0, below_threshold: 0 };
  let nAmb = 0, nSumOnly = 0;

  for (const r of records) {
    const rec = recommend(r.result, "천안", { theta, delta });
    status[rec.status]++;
    const pred = new Set<ScarType>(rec.groups.flatMap((g) => g.types));
    const gt = new Set<ScarType>(TYPES.filter((t) => (r.gt[t] ?? 0) > 0));
    for (const t of TYPES) {
      if (pred.has(t) && gt.has(t)) c[t].tp++;
      else if (pred.has(t)) c[t].fp++;
      else if (gt.has(t)) c[t].fn++;
    }
    const pa = [...pred].some((t) => ATROPHIC.has(t));
    const ga = [...gt].some((t) => ATROPHIC.has(t));
    if (pa && ga) atro.tp++;
    else if (pa) atro.fp++;
    else if (ga) atro.fn++;

    const amb = rec.groups.find((g) => g.ambiguous);
    if (amb) {
      nAmb++;
      // 모호 묶음에 든 흉터들의 max(Boxcar, Ice pick) 평균이 θ 미만이면 "합해서만 넘은" 경우
      const ls = r.result.lesions.filter((l) => isAmbiguous(l, delta));
      const meanMax = ls.reduce((s, l) => s + Math.max(l.probs.Boxcar, l.probs["Ice pick"]), 0) / Math.max(ls.length, 1);
      if (meanMax < theta - 1e-9) nSumOnly++;
    }
  }

  const per_type = Object.fromEntries(TYPES.map((t) => [t, pr(c[t].tp, c[t].fp, c[t].fn)])) as Record<ScarType, PR>;
  const supported = TYPES.filter((t) => c[t].tp + c[t].fn > 0);
  const macro_f1 = supported.length ? supported.reduce((s, t) => s + (per_type[t].f1 ?? 0), 0) / supported.length : 0;
  return { theta, delta, per_type, macro_f1, atrophic: pr(atro.tp, atro.fp, atro.fn), status, n_ambiguous_group: nAmb, n_sum_only: nSumOnly };
}

const round2 = (x: number) => Math.round(x * 100) / 100;
export const THETAS = Array.from({ length: 11 }, (_, i) => round2(0.2 + i * 0.05)); // 0.20 ~ 0.70
export const DELTAS = Array.from({ length: 7 }, (_, i) => round2(i * 0.05)); // 0.00 ~ 0.30

export function sweep(records: readonly ValRecord[], recommend: Recommend, thetas = THETAS, deltas = DELTAS): SweepRow[] {
  return deltas.flatMap((d) => thetas.map((t) => evaluate(records, recommend, t, d)));
}

/** macro-F1이 가장 높은 조합. 같으면 기본값(θ 0.40, δ 0.15)에 가까운 쪽 */
export function best(rows: readonly SweepRow[]): SweepRow {
  const dist = (r: SweepRow) => Math.abs(r.theta - DEFAULT_THETA) + Math.abs(r.delta - DEFAULT_DELTA);
  return [...rows].sort((a, b) => b.macro_f1 - a.macro_f1 || dist(a) - dist(b))[0];
}

const SHORT: Record<ScarType, string> = { Boxcar: "B", "Ice pick": "I", Rolling: "R", "Hypertrophic/Keloid": "H" };
const f = (x: number | null) => (x === null ? "  -  " : x.toFixed(3));

export function toCsv(rows: readonly SweepRow[]): string {
  const head = ["theta", "delta", "macro_f1", ...TYPES.flatMap((t) => [`${SHORT[t]}_precision`, `${SHORT[t]}_recall`, `${SHORT[t]}_f1`]),
    "atrophic_precision", "atrophic_recall", "ok", "below_threshold", "normal_only", "no_lesion", "ambiguous_group", "sum_only"];
  const lines = rows.map((r) =>
    [r.theta, r.delta, r.macro_f1.toFixed(4), ...TYPES.flatMap((t) => [r.per_type[t].precision, r.per_type[t].recall, r.per_type[t].f1].map((x) => (x === null ? "" : x.toFixed(4)))),
      r.atrophic.precision?.toFixed(4) ?? "", r.atrophic.recall?.toFixed(4) ?? "",
      r.status.ok, r.status.below_threshold, r.status.normal_only, r.status.no_lesion, r.n_ambiguous_group, r.n_sum_only].join(","),
  );
  return [head.join(","), ...lines].join("\n") + "\n";
}

function table(rows: readonly SweepRow[], key: "theta" | "delta"): string {
  const head = `${key === "theta" ? "  θ  " : "  δ  "} macroF1 | ${TYPES.map((t) => `${SHORT[t]} 정밀 재현`).join(" | ")} | 패인 정밀 재현 | 추천 보류 모호 합만`;
  const body = rows.map((r) =>
    `${r[key].toFixed(2)}  ${r.macro_f1.toFixed(3)}  | ${TYPES.map((t) => `${f(r.per_type[t].precision)} ${f(r.per_type[t].recall)}`).join(" | ")} | ${f(r.atrophic.precision)} ${f(r.atrophic.recall)} | ${String(r.status.ok).padStart(3)} ${String(r.status.below_threshold).padStart(3)} ${String(r.n_ambiguous_group).padStart(3)} ${String(r.n_sum_only).padStart(3)}`,
  );
  return [head, ...body].join("\n");
}

export function report(records: readonly ValRecord[], rows: readonly SweepRow[]): string {
  const support = TYPES.map((t) => `${SHORT[t]}(${t}) ${records.filter((r) => (r.gt[t] ?? 0) > 0).length}장`).join(", ");
  const b = best(rows);
  return [
    `사진 ${records.length}장. 유형별 정답 사진 수: ${support}`,
    "",
    `[δ = ${DEFAULT_DELTA} 고정, θ 바꾸기]`,
    table(rows.filter((r) => r.delta === DEFAULT_DELTA), "theta"),
    "",
    `[θ = ${DEFAULT_THETA} 고정, δ 바꾸기]`,
    table(rows.filter((r) => r.theta === DEFAULT_THETA), "delta"),
    "",
    `macro-F1 최고: θ ${b.theta}, δ ${b.delta} (macro-F1 ${b.macro_f1.toFixed(3)})`,
    "정밀도·재현율 중 무엇을 더 볼지는 팀이 정합니다. 위 값은 후보일 뿐입니다.",
    "열 설명: 추천=status ok 사진 수, 보류=below_threshold, 모호=Boxcar 또는 Ice Pick 묶음이 나온 사진, 합만=그중 두 확률을 더해야만 θ를 넘은 사진",
  ].join("\n");
}

export function readJsonl(path: string): ValRecord[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l, i) => {
      const r = JSON.parse(l) as ValRecord;
      const e = checkInference(r.result);
      if (e.length) throw new Error(`${path} ${i + 1}번째 줄(${r.image}) 추론 결과가 계약과 다릅니다: ${e[0]}`);
      return r;
    });
}

// 직접 실행했을 때만 (테스트에서 import 하면 실행하지 않음)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const csvAt = args.indexOf("--csv");
  const csv = csvAt >= 0 ? args[csvAt + 1] : null;
  const input = args.find((a, i) => !a.startsWith("--") && i !== csvAt + 1) ?? join(root, "outputs", "val_results.jsonl");

  const mapping: TreatmentMapping = JSON.parse(readFileSync(join(root, "contract", "data", "treatments.json"), "utf8"));
  const records = readJsonl(input);
  const rows = sweep(records, createRecommender(mapping, []));
  console.log(report(records, rows));
  if (csv) {
    writeFileSync(csv, toCsv(rows));
    console.log(`\nCSV 저장: ${csv}`);
  }
}
