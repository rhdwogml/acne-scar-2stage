/**
 * 쉬운 설명 API 테스트. 실제 Gemini는 부르지 않는다(가짜 모델 사용).
 *
 *   node --test "explain/*.test.ts"
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Recommendation, TreatmentMapping } from "../contract/types.ts";
import { createExplainer, createExplainHandler } from "./explain.ts";
import { callGemini } from "./gemini.ts";
import { findWon, guardText } from "./guard.ts";
import { buildPrompt } from "./prompt.ts";
import { templateText } from "./template.ts";

const here = dirname(fileURLToPath(import.meta.url));
const load = (p: string) => JSON.parse(readFileSync(join(here, "..", "contract", p), "utf8"));
const mapping: TreatmentMapping = load("data/treatments.json");
const rec = (name: string): Recommendation => load(`mocks/recommendation.${name}.json`);
const mixed = rec("mixed_atrophic.cheonan");
const quiet = () => {};

const GOOD =
  "사진에서 패인 흉터가 11개 보였어요. 가장 많은 건 Ice Pick이고, TCA CROSS가 가장 먼저 권장돼요. " +
  "천안 평균가는 1회 115,000원이고 이벤트가는 69,000원부터 있어요. 펀치 절제와 필러도 함께 볼 수 있어요. " +
  "이 결과는 참고용이며 의료 진단이 아니니 피부과 전문의와 상담해 주세요.";

/* ── 템플릿 ── */

test("템플릿: 4가지 상태 모두 문장과 안내 문구가 나온다", () => {
  for (const n of ["mixed_atrophic.cheonan", "hypertrophic.cheonan", "normal_only", "no_lesion", "below_threshold"]) {
    const r = rec(n);
    const t = templateText(r);
    assert.ok(t.length > 20, n);
    assert.ok(t.endsWith(r.disclaimer), `${n}: 안내 문구로 끝나야 함`);
  }
});

test("템플릿: 혼합 예시는 개수, 모호 묶음, 1순위 시술, 평균가, 공통 후보를 담는다", () => {
  const t = templateText(mixed);
  assert.match(t, /흉터가 11개/);
  assert.match(t, /Ice Pick\(4개\)/);
  assert.match(t, /2개는 Boxcar 또는 Ice Pick인지/);
  assert.match(t, /TCA CROSS/);
  assert.match(t, /115,000원\(2026-11 기준\)/);
  assert.match(t, /69,000원부터/);
  assert.match(t, /펀치 절제, 필러, 비박피성 레이저/);
});

test("템플릿: 템플릿 문장도 검사를 통과한다 (지어낸 숫자·시술명 없음)", () => {
  for (const n of ["mixed_atrophic.cheonan", "mixed_atrophic.asan", "hypertrophic.cheonan"]) {
    const r = rec(n);
    assert.deepEqual(guardText(templateText(r), r, mapping), { ok: true }, n);
  }
});

test("템플릿: 가격 없는 시술은 '가격 정보는 아직 없어요'", () => {
  assert.match(templateText(rec("hypertrophic.cheonan")), /가격 정보는 아직 없어요/);
});

/* ── 프롬프트 ── */

test("프롬프트: 시술명과 가격 문장은 들어가고 사진·좌표는 없다", () => {
  const p = buildPrompt(mixed);
  assert.match(p, /TCA CROSS/);
  assert.match(p, /115,000원/);
  assert.doesNotMatch(p, /좌표|base64|lesions|"box"/i);
});

/* ── 검사 ── */

test("검사: 정상 문장은 통과", () => {
  assert.deepEqual(guardText(GOOD, mixed, mapping), { ok: true });
});

test("검사: 이번 추천에 없는 매핑표 시술명은 걸린다", () => {
  const r = guardText(GOOD + " 스테로이드 주사도 좋아요.", mixed, mapping);
  assert.equal(r.ok, false);
});

test("검사: 매핑표 밖 시술명은 걸린다", () => {
  for (const w of ["리쥬란", "피코 토닝", "PRP"]) {
    assert.equal(guardText(`${GOOD} ${w}도 있어요.`, mixed, mapping).ok, false, w);
  }
});

test("검사: 지어낸 가격·퍼센트는 걸린다", () => {
  assert.equal(guardText(GOOD + " 보통 80,000원이에요.", mixed, mapping).ok, false);
  assert.equal(guardText(GOOD + " 8만원 정도예요.", mixed, mapping).ok, false);
  assert.equal(guardText(GOOD + " 효과는 12%예요.", mixed, mapping).ok, false);
  assert.equal(guardText(GOOD + " 기준은 40%예요.", mixed, mapping).ok, true);
});

test("검사: 겹치는 이름을 잘못 잡지 않는다 (PDL + 스테로이드 + 5-FU 병합 안의 PDL)", () => {
  const h = rec("hypertrophic.cheonan");
  const t = "솟은 흉터에는 병변 내 스테로이드 주사, 혈관 레이저(PDL), PDL + 스테로이드 + 5-FU 병합이 권장돼요. 의료 진단이 아니니 전문의와 상담하세요.";
  assert.deepEqual(guardText(t, h, mapping), { ok: true });
});

test("검사: 빈 글과 너무 긴 글", () => {
  assert.equal(guardText("  ", mixed, mapping).ok, false);
  assert.equal(guardText("가".repeat(1300), mixed, mapping).ok, false);
});

test("금액 찾기: 여러 표기", () => {
  assert.deepEqual(findWon("115,000원, 69000 원, 11만 5천원, 11.5만원").sort(), [115000, 115000, 115000, 69000].sort());
});

/* ── explain() ── */

test("explain: Gemini가 정상이면 source gemini", async () => {
  const explain = createExplainer({ mapping, callModel: async () => GOOD, log: quiet });
  assert.deepEqual(await explain(mixed), { text: GOOD, source: "gemini" });
});

test("explain: 호출 실패 → 템플릿", async () => {
  const explain = createExplainer({ mapping, callModel: async () => { throw new Error("429"); }, log: quiet });
  assert.deepEqual(await explain(mixed), { text: templateText(mixed), source: "template" });
});

test("explain: 검사에 걸리면 → 템플릿, 이유를 로그에 남긴다", async () => {
  const logs: string[] = [];
  const explain = createExplainer({ mapping, callModel: async () => GOOD + " 리쥬란도 있어요.", log: (m) => logs.push(m) });
  assert.equal((await explain(mixed)).source, "template");
  assert.match(logs[0], /리쥬란/);
});

test("explain: 키가 없으면 템플릿", async () => {
  const explain = createExplainer({ mapping, log: quiet });
  assert.equal((await explain(mixed)).source, "template");
});

test("explain: 추천이 없는 상태는 Gemini를 부르지 않는다", async () => {
  let called = 0;
  const explain = createExplainer({ mapping, callModel: async () => (called++, GOOD), log: quiet });
  for (const n of ["normal_only", "no_lesion", "below_threshold"]) assert.equal((await explain(rec(n))).source, "template");
  assert.equal(called, 0);
});

/* ── HTTP 핸들러 ── */

const post = (body: string) => new Request("http://x/api/explain", { method: "POST", body });

test("핸들러: 정상 요청 → 200, ExplainResponse", async () => {
  const POST = createExplainHandler({ mapping, env: {}, callModel: async () => GOOD, log: quiet });
  const res = await POST(post(JSON.stringify({ recommendation: mixed })));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { text: GOOD, source: "gemini" });
});

test("핸들러: 다른 필드(사진 등)는 모델에 전달되지 않는다", async () => {
  let seen = "";
  const POST = createExplainHandler({ mapping, env: {}, callModel: async (s, p) => ((seen = s + p), GOOD), log: quiet });
  await POST(post(JSON.stringify({ recommendation: mixed, image: "data:image/jpeg;base64,SECRET" })));
  assert.doesNotMatch(seen, /SECRET/);
});

test("핸들러: 잘못된 요청은 400·405·413", async () => {
  const POST = createExplainHandler({ mapping, env: {}, log: quiet });
  assert.equal((await POST(post("not json"))).status, 400);
  assert.equal((await POST(post(JSON.stringify({ recommendation: { status: "ok" } })))).status, 400);
  assert.equal((await POST(new Request("http://x/api/explain", { method: "GET" }))).status, 405);
  assert.equal((await POST(post("x".repeat(70 * 1024)))).status, 413);
});

/* ── Gemini 호출 (가짜 fetch) ── */

test("Gemini: 요청 모양과 응답 파싱", async () => {
  let url = "", init: RequestInit = {};
  const fake = (async (u: string, i: RequestInit) => {
    url = u; init = i;
    return new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: " 안녕 " }] } }] }));
  }) as unknown as typeof fetch;
  const text = await callGemini("sys", "hi", { apiKey: "test-key", model: "m1", fetch: fake });
  assert.equal(text, "안녕");
  assert.match(url, /models\/m1:generateContent$/);
  assert.equal((init.headers as Record<string, string>)["x-goog-api-key"], "test-key");
  assert.doesNotMatch(url, /test-key/, "키는 URL에 넣지 않는다");
});

test("Gemini: HTTP 오류·차단·잘림은 예외", async () => {
  const reply = (status: number, body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  await assert.rejects(callGemini("s", "p", { apiKey: "k", fetch: reply(429, {}) }));
  await assert.rejects(callGemini("s", "p", { apiKey: "k", fetch: reply(200, { promptFeedback: { blockReason: "SAFETY" } }) }));
  await assert.rejects(callGemini("s", "p", { apiKey: "k", fetch: reply(200, { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "잘" }] } }] }) }));
});
