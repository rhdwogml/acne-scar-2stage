/**
 * 규칙 기반 시술 추천 엔진 (제안서 3.2.5, 규칙 ①~⑦)
 *
 *   const recommend = createRecommender(mapping, prices.entries);
 *   const rec = recommend(inferenceResult, "천안");             // θ=0.40, δ=0.15
 *   const rec2 = recommend(inferenceResult, "강남", { theta: 0.5 });
 *
 * 순수 함수: 같은 입력이면 항상 같은 출력이고, 입력을 바꾸지 않는다.
 * 지역 태그를 누를 때마다 다시 불러도 된다(흉터 수백 개도 1ms 안팎).
 *
 * 제안서에 없어서 팀이 정한 해석 (바꾸려면 아래 표시된 곳만 고치면 됨):
 *   [해석 1] 모호 묶음의 mean_prob = 모호 흉터들의 (Boxcar 확률 + Ice pick 확률) 평균
 *   [해석 2] type_stats는 모호 흉터도 원래 class로 센다 (모델 출력 그대로 보여 주기)
 *   [해석 3] 공통 후보는 treatments.json의 common 목록을 그대로 쓴다 (자동 교집합 아님)
 *   [해석 4] 모호 묶음의 시술은 묶음 안에서 평균 확률이 더 높은 유형의 시술을 먼저 놓는다
 *   [해석 5] 개수가 같으면 확실한 유형을 모호 묶음보다 먼저 보여 준다
 *
 * [해석 1]의 결과로, 한 유형 확률은 낮아도(예: Ice pick 0.34, Boxcar 0.33) 둘을 합치면 θ를 넘어
 * "Boxcar 또는 Ice Pick"으로 추천될 수 있다. "둘 중 하나일 확률이 높다"는 뜻이라 의도한 동작이지만,
 * θ·δ 검증 때 이 경우가 너무 많이 나오면 해석 1을 max(Boxcar, Ice pick)로 바꾸는 것을 검토한다.
 */
import type {
  Lesion,
  PriceEntry,
  Recommend,
  Recommendation,
  RecommendationGroup,
  RecommendedTreatment,
  ScarClass,
  ScarType,
  TreatmentId,
  TreatmentMapping,
  TreatmentRank,
  TypeStat,
} from "../contract/types.ts";
import { priceStat } from "./price.ts";

export const DEFAULT_THETA = 0.4;
export const DEFAULT_DELTA = 0.15;

export const DISCLAIMER =
  "이 결과는 AI 모델의 참고용 분석이며 의료 진단이 아닙니다. 정확한 진단과 시술 결정은 피부과 전문의와 상담하세요.";

const TYPE_KO: Record<ScarClass, string> = {
  Boxcar: "박스카",
  "Ice pick": "아이스픽",
  Rolling: "롤링",
  "Hypertrophic/Keloid": "비후성·켈로이드성",
  Normal: "정상 피부",
};

/** 화면 제목에 쓰는 이름 (제안서 표기) */
export const TYPE_LABEL: Record<ScarType, string> = {
  Boxcar: "Boxcar",
  "Ice pick": "Ice Pick",
  Rolling: "Rolling",
  "Hypertrophic/Keloid": "Hypertrophic",
};

const ATROPHIC: readonly ScarType[] = ["Boxcar", "Ice pick", "Rolling"];
const AMBIGUOUS_LABEL = "Boxcar 또는 Ice Pick";
/** 0.55 - 0.40 = 0.15000000000000002 같은 부동소수점 오차 때문에 경계에서 판정이 흔들리지 않게 */
const EPS = 1e-9;

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** 규칙 ③: 한 박스에서 Boxcar와 Ice pick 확률 차이가 δ 미만이면 모호 */
export function isAmbiguous(l: Lesion, delta: number): boolean {
  if (l.class !== "Boxcar" && l.class !== "Ice pick") return false;
  return Math.abs(l.probs.Boxcar - l.probs["Ice pick"]) < delta - EPS;
}

export function createRecommender(mapping: TreatmentMapping, prices: readonly PriceEntry[]): Recommend {
  const treatmentOf = (type: ScarType, rank: TreatmentRank, region: Parameters<Recommend>[1]): RecommendedTreatment => {
    const def = mapping.treatments[rank.treatment];
    return {
      treatment: rank.treatment,
      name: rank.label ?? def.name,
      summary: def.summary,
      for_type: type,
      rank: rank.rank,
      evidence: rank.evidence,
      refs: [...rank.refs],
      price: priceStat(prices, region, rank.treatment),
    };
  };

  /** 여러 유형의 시술 목록을 순서대로 합치되, 같은 시술은 처음 나온 것만 남긴다 */
  const treatmentsFor = (types: ScarType[], region: Parameters<Recommend>[1]): RecommendedTreatment[] => {
    const seen = new Set<TreatmentId>();
    const out: RecommendedTreatment[] = [];
    for (const t of types) {
      for (const rank of mapping.by_type[t].slice(0, 3)) {     // 규칙 ⑤: 유형별 최대 3개
        if (seen.has(rank.treatment)) continue;
        seen.add(rank.treatment);
        out.push(treatmentOf(t, rank, region));
      }
    }
    return out;
  };

  return function recommend(result, region, opts = {}) {
    const theta = opts.theta ?? DEFAULT_THETA;
    const delta = opts.delta ?? DEFAULT_DELTA;
    const lesions = result.lesions;

    const base = (status: Recommendation["status"], type_stats: TypeStat[], n_ambiguous_lesions = 0): Recommendation => ({
      status,
      params: { theta, delta },
      region,
      type_stats,
      groups: [],
      common: [],
      n_ambiguous_lesions,
      disclaimer: DISCLAIMER,
    });

    // ① 유형 집계 [해석 2]
    const byClass = new Map<ScarClass, number[]>();
    for (const l of lesions) {
      const list = byClass.get(l.class) ?? [];
      list.push(l.prob);
      byClass.set(l.class, list);
    }
    const type_stats: TypeStat[] = [...byClass.entries()]
      .map(([type, ps]) => {
        const m = mean(ps);
        return { type, type_ko: TYPE_KO[type], count: ps.length, mean_prob: r4(m), selected: type !== "Normal" && m >= theta - EPS };
      })
      .sort((a, b) => b.count - a.count || b.mean_prob - a.mean_prob);

    if (lesions.length === 0) return base("no_lesion", type_stats);
    if (lesions.every((l) => l.class === "Normal")) return base("normal_only", type_stats);   // ② Normal만 → 추천 생략

    // ③ 모호 흉터 분리
    const ambiguous = lesions.filter((l) => isAmbiguous(l, delta));
    const plain = lesions.filter((l) => l.class !== "Normal" && !isAmbiguous(l, delta));

    // ② 추천 대상 선정: 묶음별 평균 확률 ≥ θ
    const groups: RecommendationGroup[] = [];
    const plainBy = new Map<ScarType, number[]>();
    for (const l of plain) {
      const t = l.class as ScarType;
      const list = plainBy.get(t) ?? [];
      list.push(l.prob);
      plainBy.set(t, list);
    }
    for (const [t, ps] of plainBy) {
      const m = mean(ps);
      if (m < theta - EPS) continue;
      groups.push({ types: [t], label: TYPE_LABEL[t], ambiguous: false, count: ps.length, mean_prob: r4(m), treatments: treatmentsFor([t], region) });
    }
    if (ambiguous.length) {
      const m = mean(ambiguous.map((l) => l.probs.Boxcar + l.probs["Ice pick"]));   // [해석 1]
      if (m >= theta - EPS) {
        const pb = mean(ambiguous.map((l) => l.probs.Boxcar));
        const pi = mean(ambiguous.map((l) => l.probs["Ice pick"]));
        const order: ScarType[] = pb >= pi ? ["Boxcar", "Ice pick"] : ["Ice pick", "Boxcar"];   // [해석 4]
        groups.push({ types: order, label: AMBIGUOUS_LABEL, ambiguous: true, count: ambiguous.length, mean_prob: r4(m), treatments: treatmentsFor(order, region) });
      }
    }
    if (groups.length === 0) return base("below_threshold", type_stats, ambiguous.length);

    // ④ 유형 정렬: 개수 많은 순. 같으면 확실한 유형을 모호 묶음보다 먼저, 그다음 평균 확률 높은 순 [해석 5]
    groups.sort((a, b) => b.count - a.count || Number(a.ambiguous) - Number(b.ambiguous) || b.mean_prob - a.mean_prob);

    // ⑥ 복합 흉터 공통 후보 [해석 3]
    const present = new Set(groups.flatMap((g) => g.types));
    const atrophicPresent = ATROPHIC.filter((t) => present.has(t));
    const common: Recommendation["common"] = [];
    if (atrophicPresent.length >= 2) {
      for (const c of mapping.common) {
        if (!c.types.every((t) => present.has(t))) continue;
        const ts: RecommendedTreatment[] = [];
        for (const id of c.treatments) {
          const owner = c.types.find((t) => mapping.by_type[t].some((r) => r.treatment === id));
          if (!owner) continue;   // 매핑표 어느 유형에도 없는 시술은 근거가 없으므로 내지 않는다
          ts.push(treatmentOf(owner, mapping.by_type[owner].find((r) => r.treatment === id)!, region));
        }
        if (ts.length) common.push({ types: [...c.types], treatments: ts });
      }
    }

    // ⑦ 가격 연결은 treatmentOf 안에서 priceStat으로 붙였다
    return { ...base("ok", type_stats, ambiguous.length), groups, common };
  };
}
