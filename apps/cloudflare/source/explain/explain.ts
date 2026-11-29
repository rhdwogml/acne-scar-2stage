/**
 * POST /api/explain 본체.
 *
 *   explain(rec)        → ExplainResponse   (Gemini → 검사 → 실패하면 템플릿)
 *   handleExplain(req)  → Response          (Next.js route.ts에서 그대로 export)
 *
 * Next.js에서 쓰는 법 (web/app/api/explain/route.ts):
 *   import mapping from "@/data/treatments.json";
 *   import { createExplainHandler } from "@/lib/explain/explain.ts";
 *   export const POST = createExplainHandler({ mapping, env: process.env });
 */
import type { ExplainResponse, Recommendation, TreatmentMapping } from "../contract/types.ts";
import { checkRecommendation } from "../contract/check.ts";
import { callGemini } from "./gemini.ts";
import { guardText } from "./guard.ts";
import { buildPrompt, SYSTEM_INSTRUCTION } from "./prompt.ts";
import { templateText } from "./template.ts";

/** 요청 본문 최대 크기. 추천 결과는 보통 20KB 안쪽이다 */
export const MAX_BODY_BYTES = 64 * 1024;

export type CallModel = (system: string, prompt: string) => Promise<string>;

export interface ExplainerOptions {
  mapping: TreatmentMapping;
  /** 없으면 항상 템플릿 (키가 없을 때, 테스트할 때) */
  callModel?: CallModel;
  /** 템플릿으로 바꾼 이유를 남길 곳. 기본은 console.warn */
  log?: (msg: string) => void;
}

export function createExplainer({ mapping, callModel, log = console.warn }: ExplainerOptions) {
  return async function explain(rec: Recommendation): Promise<ExplainResponse> {
    const fallback = (why: string): ExplainResponse => {
      log(`[explain] 템플릿 사용: ${why}`);
      return { text: templateText(rec), source: "template" };
    };
    // 추천이 없는 상태는 안내 문장이 정해져 있으므로 Gemini를 부르지 않는다 (한도 절약)
    if (rec.status !== "ok") return { text: templateText(rec), source: "template" };
    if (!callModel) return fallback("Gemini 키 없음");

    let text: string;
    try {
      text = await callModel(SYSTEM_INSTRUCTION, buildPrompt(rec));
    } catch (e) {
      return fallback(e instanceof Error ? e.message : String(e));
    }
    const g = guardText(text, rec, mapping);
    if (!g.ok) return fallback(g.reason);
    return { text: text.trim(), source: "gemini" };
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

export interface HandlerOptions {
  mapping: TreatmentMapping;
  env: { GEMINI_API_KEY?: string; GEMINI_MODEL?: string };
  /** 테스트용. 주면 env 대신 이걸 쓴다 */
  callModel?: CallModel;
  log?: (msg: string) => void;
}

export function createExplainHandler({ mapping, env, callModel, log }: HandlerOptions) {
  const key = env.GEMINI_API_KEY;
  const model: CallModel | undefined =
    callModel ?? (key ? (s, p) => callGemini(s, p, { apiKey: key, model: env.GEMINI_MODEL }) : undefined);
  const explain = createExplainer({ mapping, callModel: model, log });

  return async function POST(req: Request): Promise<Response> {
    if (req.method !== "POST") return json({ error: "POST만 받습니다" }, 405);
    const raw = await req.text();
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json({ error: "요청이 너무 큽니다" }, 413);

    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ error: "JSON이 아닙니다" }, 400);
    }
    // recommendation만 꺼내 쓰고 나머지 필드(혹시 사진이 섞여 와도)는 버린다
    const rec = body?.recommendation;
    const errors = checkRecommendation(rec);
    if (errors.length > 0) return json({ error: "recommendation 모양이 계약과 다릅니다", details: errors }, 400);

    return json(await explain(rec as Recommendation));
  };
}
