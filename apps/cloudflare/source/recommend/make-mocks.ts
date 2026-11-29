/**
 * contract/mocks/recommendation.*.json 을 실제 엔진 출력으로 다시 만든다.
 * 엔진 규칙을 바꾼 뒤 실행하면 화면 팀의 예시 파일도 같이 맞춰진다.
 *
 *   node recommend/make-mocks.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRecommender } from "./engine.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "contract");
const read = (p: string) => JSON.parse(readFileSync(join(dir, p), "utf8"));
const recommend = createRecommender(read("data/treatments.json"), read("mocks/prices.mock.json").entries);

const jobs: [string, string, "천안" | "아산"][] = [
  ["mixed_atrophic", "recommendation.mixed_atrophic.cheonan.json", "천안"],
  ["mixed_atrophic", "recommendation.mixed_atrophic.asan.json", "아산"],
  ["hypertrophic", "recommendation.hypertrophic.cheonan.json", "천안"],
  ["normal_only", "recommendation.normal_only.json", "천안"],
  ["no_lesion", "recommendation.no_lesion.json", "천안"],
  ["below_threshold", "recommendation.below_threshold.json", "천안"],
];
for (const [inp, out, region] of jobs) {
  const rec = recommend(read(`mocks/inference.${inp}.json`), region);
  writeFileSync(join(dir, "mocks", out), JSON.stringify(rec, null, 2) + "\n");
  console.log(`${out}  status=${rec.status} groups=${rec.groups.map((g) => g.label).join(", ") || "-"}`);
}
