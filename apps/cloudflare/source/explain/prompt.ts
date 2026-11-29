/**
 * Gemini에 보낼 글. 추천 결과의 텍스트 정보만 넣는다.
 * 사진, 박스 좌표, 개별 흉터 확률은 넣지 않는다 (Recommendation에도 없다).
 */
import type { Recommendation } from "../contract/types.ts";
import { priceSentence } from "./template.ts";

export const SYSTEM_INSTRUCTION = [
  "당신은 여드름 흉터 분석 앱의 결과를 일반인에게 쉽게 풀어 주는 도우미입니다.",
  "규칙:",
  "- 아래 [분석 결과]에 있는 내용만 씁니다. 새로운 시술, 약, 제품, 효과, 숫자를 만들지 않습니다.",
  "- 시술 이름은 [분석 결과]에 적힌 이름 그대로 씁니다.",
  "- 가격은 [분석 결과]에 적힌 문장의 숫자만 씁니다. 가격이 없다고 적혀 있으면 없다고 씁니다.",
  "- 진단을 단정하지 않습니다. '~로 보여요', '~가 권장돼요'처럼 씁니다.",
  "- 해요체로 4~6문장, 한 문단으로 씁니다. 목록, 제목, 마크다운을 쓰지 않습니다.",
  "- 마지막 문장은 참고용 분석이며 의료 진단이 아니니 피부과 전문의와 상담하라는 안내로 끝냅니다.",
].join("\n");

export function buildPrompt(rec: Recommendation): string {
  const L: string[] = ["[분석 결과]", `지역: ${rec.region}`];
  for (const g of rec.groups) {
    L.push("");
    L.push(`유형 묶음: ${g.label} / 흉터 ${g.count}개${g.ambiguous ? " / Boxcar와 Ice Pick 중 어느 쪽인지 확실하지 않음" : ""}`);
    for (const t of g.treatments) {
      L.push(`- ${t.rank}순위 ${t.name}: ${t.summary}`);
      L.push(`  가격: ${priceSentence(t.name, t.price)}`);
    }
  }
  if (rec.common.length > 0) {
    L.push("");
    for (const c of rec.common) {
      L.push(`여러 유형 공통 후보 (${c.types.join(", ")}): ${c.treatments.map((t) => t.name).join(", ")}`);
    }
  }
  L.push("");
  L.push("위 결과를 사용자가 이해하기 쉽게 한 문단으로 설명해 주세요.");
  return L.join("\n");
}
