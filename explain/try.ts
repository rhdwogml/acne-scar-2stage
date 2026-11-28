/**
 * 예시 추천 결과로 실제 Gemini를 불러 본다. 키가 없으면 템플릿 결과가 나온다.
 *
 *   $env:GEMINI_API_KEY="..."; node explain/try.ts mixed_atrophic.cheonan
 *   node explain/try.ts hypertrophic.cheonan --prompt     ← 보내는 글도 같이 출력
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createExplainHandler } from "./explain.ts";
import { buildPrompt } from "./prompt.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "contract");
const read = (p: string) => JSON.parse(readFileSync(join(dir, p), "utf8"));
const name = process.argv[2] ?? "mixed_atrophic.cheonan";
const recommendation = read(`mocks/recommendation.${name}.json`);

if (process.argv.includes("--prompt")) console.log(buildPrompt(recommendation), "\n────────");

const POST = createExplainHandler({ mapping: read("data/treatments.json"), env: process.env });
const res = await POST(new Request("http://local/api/explain", { method: "POST", body: JSON.stringify({ recommendation }) }));
const out = await res.json();
console.log(`[${res.status}] source=${out.source}\n${out.text ?? JSON.stringify(out)}`);
