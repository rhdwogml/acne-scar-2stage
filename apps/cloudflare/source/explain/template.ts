/**
 * 템플릿 설명문: Gemini 호출이 실패하거나 검사에 걸렸을 때 쓰는 고정 문장.
 * Recommendation에 있는 값만 쓰고, 새 숫자나 시술명을 만들지 않는다.
 */
import type { PriceStat, Recommendation, ScarType } from "../contract/types.ts";

/** 유형 모양을 쉬운 말로 (제안서의 유형 정의 범위 안에서만) */
export const TYPE_DESC: Record<ScarType, string> = {
  "Ice pick": "좁고 깊게 파인",
  Boxcar: "가장자리가 각지게 파인",
  Rolling: "완만하게 물결치듯 파인",
  "Hypertrophic/Keloid": "피부 위로 솟은",
};

export const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

/** 가격 한 문장. status별 화면 규칙과 같은 기준을 따른다 */
export function priceSentence(name: string, p: PriceStat): string {
  if (p.status === "ok" && p.average !== null) {
    const promo = p.promotion_min !== null ? ` 이벤트가는 ${won(p.promotion_min)}부터 있어요.` : "";
    return `${name}의 ${p.region} 지역 평균가는 1회 ${won(p.average)}(${p.collected_month} 기준)이에요.${promo}`;
  }
  if (p.status === "insufficient" && p.range) {
    const r = p.range[0] === p.range[1] ? won(p.range[0]) : `${won(p.range[0])}~${won(p.range[1])}`;
    return `${p.region}에서는 ${name} 가격을 공개한 병원이 적어 평균 대신 범위만 보여 드려요(1회 ${r}).`;
  }
  return `${name}의 ${p.region} 지역 가격 정보는 아직 없어요.`;
}

export function templateText(rec: Recommendation): string {
  const tail = rec.disclaimer;
  switch (rec.status) {
    case "no_lesion":
      return `사진에서 흉터를 찾지 못했어요. 흉터가 없다는 뜻은 아니니, 밝은 곳에서 흉터 부위를 가까이 다시 찍어 보세요. ${tail}`;
    case "normal_only":
      return `사진에서 찾은 부위가 모두 정상 피부로 보여서 시술 추천은 생략했어요. ${tail}`;
    case "below_threshold": {
      const n = rec.type_stats.reduce((s, t) => s + t.count, 0);
      const pct = Math.round(rec.params.theta * 100);
      return `흉터 ${n}개를 찾았지만, 어떤 유형인지 판단할 만큼 확률이 높지 않아(기준 ${pct}%) 추천을 보류했어요. 다른 각도나 밝은 조명에서 다시 찍어 보세요. ${tail}`;
    }
  }

  const s: string[] = [];
  const total = rec.groups.reduce((a, g) => a + g.count, 0);
  s.push(`사진에서 흉터가 ${total}개 보였어요.`);

  const plain = rec.groups.filter((g) => !g.ambiguous);
  if (plain.length > 0) {
    const [first, ...rest] = plain;
    const desc = TYPE_DESC[first.types[0]];
    let line = `가장 많은 건 ${desc} ${first.label}(${first.count}개)`;
    if (rest.length > 0) line += `이고, ${rest.map((g) => `${g.label}(${g.count}개)`).join("와 ")}도 있어요.`;
    else line += "예요.";
    s.push(line);
  }
  const amb = rec.groups.find((g) => g.ambiguous);
  if (amb) s.push(`${amb.count}개는 ${amb.label}인지 확실하지 않아 두 유형의 시술을 함께 보여 드려요.`);

  const top = rec.groups[0]?.treatments[0];
  if (top) {
    s.push(`${rec.groups[0].label}에는 ${top.name} 시술이 가장 먼저 권장돼요.`);
    s.push(priceSentence(top.name, top.price));
  }
  if (rec.common.length > 0) {
    const names = [...new Set(rec.common.flatMap((c) => c.treatments.map((t) => t.name)))];
    s.push(`여러 유형에 함께 쓸 수 있는 시술로 ${names.join(", ")}도 있어요.`);
  }
  s.push(tail);
  return s.join(" ");
}
