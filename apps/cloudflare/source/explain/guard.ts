/**
 * Gemini가 쓴 문장 검사. 하나라도 걸리면 템플릿으로 바꾼다.
 *   1. 비었거나 너무 길다
 *   2. 이번 추천에 없는 시술명이 나온다 (매핑표의 다른 시술 + 매핑표 밖의 흔한 시술명)
 *   3. 추천 결과에 없는 가격이나 퍼센트가 나온다
 */
import type { Recommendation, RecommendedTreatment, TreatmentMapping } from "../contract/types.ts";

export const MAX_CHARS = 1200;

/** 매핑표에 없지만 피부과에서 흔히 쓰는 시술·제품 이름. 나오면 지어낸 것으로 본다 */
export const OUTSIDE_TERMS = [
  "리쥬란", "보톡스", "보툴리눔", "레이저토닝", "토닝", "피코", "더마펜", "MTS", "미세침", "PRP",
  "줄기세포", "엑소좀", "스킨부스터", "물광", "울쎄라", "써마지", "아쿠아필", "IPL", "LDM",
  "레티놀", "트레티노인", "이소트레티노인", "연고", "먹는 약",
];

export type GuardResult = { ok: true } | { ok: false; reason: string };

const lower = (s: string) => s.toLowerCase();

function allTreatments(rec: Recommendation): RecommendedTreatment[] {
  return [...rec.groups.flatMap((g) => g.treatments), ...rec.common.flatMap((c) => c.treatments)];
}

/** 쓸 수 있는 시술 이름: 이번 추천에 든 시술의 표시명, 표준명, 별칭 */
function allowedTerms(rec: Recommendation, mapping: TreatmentMapping): string[] {
  const out = new Set<string>();
  for (const t of allTreatments(rec)) {
    out.add(t.name);
    const def = mapping.treatments[t.treatment];
    out.add(def.name);
    def.aliases.forEach((a) => out.add(a));
  }
  return [...out];
}

/** 원 단위 금액을 모두 찾는다. "115,000원", "115000 원", "11만 5천원", "11.5만원" */
export function findWon(text: string): number[] {
  const out: number[] = [];
  const man = /(\d+(?:\.\d+)?)\s*만\s*(?:(\d+)\s*천\s*)?원/g;
  for (const m of text.matchAll(man)) out.push(Math.round(parseFloat(m[1]) * 10000 + (m[2] ? +m[2] * 1000 : 0)));
  const plain = text.replace(man, " ");
  for (const m of plain.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)\s*원/g)) out.push(+m[1].replace(/,/g, ""));
  return out;
}

export function findPercent(text: string): number[] {
  return [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|퍼센트)/g)].map((m) => parseFloat(m[1]));
}

export function guardText(text: string, rec: Recommendation, mapping: TreatmentMapping): GuardResult {
  const t = text.trim();
  if (t.length === 0) return { ok: false, reason: "빈 응답" };
  if (t.length > MAX_CHARS) return { ok: false, reason: `너무 김 (${t.length}자)` };

  // 2. 시술명: 허용된 이름을 먼저 지우고(긴 것부터), 남은 글에서 다른 시술명을 찾는다.
  //    "PDL + 스테로이드 + 5-FU 병합" 안의 "PDL"처럼 겹치는 이름을 잘못 잡지 않기 위해서다.
  let rest = lower(t);
  for (const a of allowedTerms(rec, mapping).sort((x, y) => y.length - x.length)) rest = rest.split(lower(a)).join(" ");
  const recommended = new Set(allTreatments(rec).map((x) => x.treatment));
  for (const [id, def] of Object.entries(mapping.treatments)) {
    if (recommended.has(id as RecommendedTreatment["treatment"])) continue;
    const hit = [def.name, ...def.aliases].find((a) => rest.includes(lower(a)));
    if (hit) return { ok: false, reason: `추천에 없는 시술명: ${hit}` };
  }
  const out = OUTSIDE_TERMS.find((a) => rest.includes(lower(a)));
  if (out) return { ok: false, reason: `매핑표 밖 시술명: ${out}` };

  // 3. 숫자: 가격은 추천 결과의 평균·범위·이벤트가만, 퍼센트는 기준값(θ)과 유형 확률만
  const prices = new Set<number>();
  for (const x of allTreatments(rec)) {
    const p = x.price;
    if (p.average !== null) prices.add(p.average);
    if (p.promotion_min !== null) prices.add(p.promotion_min);
    p.range?.forEach((v) => prices.add(v));
  }
  const badWon = findWon(t).find((v) => !prices.has(v));
  if (badWon !== undefined) return { ok: false, reason: `추천 결과에 없는 가격: ${badWon}원` };

  const pcts = new Set<number>([Math.round(rec.params.theta * 100)]);
  for (const s of rec.type_stats) pcts.add(Math.round(s.mean_prob * 100));
  for (const g of rec.groups) pcts.add(Math.round(g.mean_prob * 100));
  const badPct = findPercent(t).find((v) => !pcts.has(Math.round(v)));
  if (badPct !== undefined) return { ok: false, reason: `추천 결과에 없는 퍼센트: ${badPct}%` };

  return { ok: true };
}
