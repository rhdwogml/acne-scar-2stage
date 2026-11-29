/**
 * Gemini REST 호출 (외부 패키지 없이 fetch만 사용).
 * 키는 서버에서만 읽는다. 브라우저 코드에서 이 파일을 import 하지 않는다.
 */
export const DEFAULT_MODEL = "gemini-2.5-flash-lite";
export const DEFAULT_TIMEOUT_MS = 8000;

export interface GeminiOptions {
  apiKey: string;
  /** 환경변수 GEMINI_MODEL로 바꿀 수 있다 */
  model?: string;
  timeoutMs?: number;
  /** 테스트에서 가짜 fetch를 넣기 위한 자리 */
  fetch?: typeof fetch;
}

/** 프롬프트를 보내고 글만 돌려준다. 실패하면 예외를 던진다 (부르는 쪽이 템플릿으로 바꿈). */
export async function callGemini(system: string, prompt: string, o: GeminiOptions): Promise<string> {
  const model = o.model || DEFAULT_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await (o.fetch ?? fetch)(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": o.apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 600 },
    }),
    signal: AbortSignal.timeout(o.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data: any = await res.json();
  const cand = data?.candidates?.[0];
  if (!cand || (cand.finishReason && cand.finishReason !== "STOP")) {
    throw new Error(`Gemini 응답 없음 (${cand?.finishReason ?? data?.promptFeedback?.blockReason ?? "candidates 비어 있음"})`);
  }
  const text = (cand.content?.parts ?? []).map((p: any) => p?.text ?? "").join("").trim();
  if (!text) throw new Error("Gemini 빈 응답");
  return text;
}
