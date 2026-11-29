import { SCAR_CLASSES, SCAR_CLASS_KO } from '../source/contract/types';
import type { ClassProbs, ExplainResponse, InferenceResult, Lesion, ScarClass } from '../source/contract/types';
import { mapping, recommend, serviceRegions } from '../web/recommendation';
import { callGemini } from '../source/explain/gemini';
import { guardText } from '../source/explain/guard';
import { buildPrompt, SYSTEM_INSTRUCTION } from '../source/explain/prompt';
import { templateText } from '../source/explain/template';
import { isAllowedOrigin, withCors } from './cors';

export interface ExplainEnv {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

interface Prediction {
  class: ScarClass;
  probs: ClassProbs;
}

export type CallModel = (system: string, prompt: string) => Promise<string>;
export const MAX_BODY_BYTES = 64 * 1024;

function logFallback(category: string, httpStatus?: number) {
  console.warn(JSON.stringify({ event: 'explanation_fallback', category, ...(httpStatus === undefined ? {} : { http_status: httpStatus }) }));
}

const providerStatuses = new Set([
  'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'PERMISSION_DENIED', 'UNAUTHENTICATED',
  'RESOURCE_EXHAUSTED', 'NOT_FOUND', 'UNAVAILABLE', 'INTERNAL', 'DEADLINE_EXCEEDED',
]);
const providerReasons = new Set([
  'API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_SERVICE_BLOCKED',
  'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED',
  'API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED', 'SERVICE_DISABLED',
  'BILLING_DISABLED', 'CONSUMER_INVALID', 'CONSUMER_SUSPENDED',
  'RATE_LIMIT_EXCEEDED', 'QUOTA_EXCEEDED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
  'IAM_PERMISSION_DENIED',
]);

const providerFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!response.ok) {
    let status: string | undefined;
    let reason: string | undefined;
    let precondition: string | undefined;
    try {
      const value: unknown = await response.clone().json();
      if (isRecord(value) && isRecord(value.error)) {
        if (typeof value.error.status === 'string' && providerStatuses.has(value.error.status)) status = value.error.status;
        if (status === 'FAILED_PRECONDITION') {
          const message = typeof value.error.message === 'string' ? value.error.message : '';
          if (/user location is not supported/i.test(message)) precondition = 'unsupported_location';
          else if (/free tier.*not available/i.test(message)) precondition = 'free_tier_unavailable';
          else if (/billing/i.test(message)) precondition = 'billing_required';
          else if (/terms|agreement/i.test(message)) precondition = 'terms_required';
          else if (/verification/i.test(message)) precondition = 'verification_required';
          else precondition = 'unspecified';
        }
        if (Array.isArray(value.error.details)) {
          reason = value.error.details.find((detail) => isRecord(detail) &&
            typeof detail.reason === 'string' && providerReasons.has(detail.reason))?.reason;
        }
      }
    } catch {
      // Only recognized status enums are retained from a provider error response.
    }
    console.warn(JSON.stringify({
      event: 'gemini_provider_error', http_status: response.status,
      ...(status ? { error_status: status } : {}), ...(reason ? { reason } : {}),
      ...(precondition ? { precondition_category: precondition } : {}),
    }));
  }
  return response;
};

function guardCategory(reason: string): string {
  const categories = [
    ['빈 응답', 'empty_output'],
    ['너무 김', 'length_limit'],
    ['추천에 없는 시술명', 'unexpected_treatment'],
    ['매핑표 밖 시술명', 'outside_treatment'],
    ['추천 결과에 없는 가격', 'unprovided_price'],
    ['추천 결과에 없는 퍼센트', 'unprovided_percentage'],
  ];
  return categories.find(([prefix]) => reason.startsWith(prefix))?.[1] ?? 'guard_rejection';
}

function json(request: Request, body: unknown, status = 200, headers: HeadersInit = {}): Response {
  const outputHeaders = withCors(request, headers);
  outputHeaders.set('Cache-Control', 'no-store');
  outputHeaders.set('X-Content-Type-Options', 'nosniff');
  return Response.json(body, { status, headers: outputHeaders });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function validPrediction(value: unknown): value is Prediction {
  if (!isRecord(value) || !hasKeys(value, ['class', 'probs']) || !SCAR_CLASSES.includes(value.class as ScarClass)) return false;
  const probabilities = value.probs;
  if (!isRecord(probabilities) || !hasKeys(probabilities, SCAR_CLASSES)) return false;
  const values = SCAR_CLASSES.map((key) => probabilities[key]);
  if (!values.every((probability): probability is number =>
    typeof probability === 'number' && Number.isFinite(probability) && probability >= 0 && probability <= 1)) return false;
  const sum = values.reduce((total, probability) => total + probability, 0);
  return Math.abs(sum - 1) < 0.01 && probabilities[value.class as ScarClass] === Math.max(...values);
}

async function readBody(request: Request): Promise<{ value?: unknown; status?: number }> {
  if (!request.body) return { status: 400 };
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) return { status: 413 };
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return { value: JSON.parse(text + decoder.decode()) };
      bytes += part.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return { status: 413 };
      }
      text += decoder.decode(part.value, { stream: true });
    }
  } catch {
    return { status: 400 };
  } finally {
    reader.releaseLock();
  }
}

function recommendationInput(predictions: Prediction[]): InferenceResult {
  // The recommender consumes class/probability fields. Coordinates stay server-local placeholders.
  const lesions: Lesion[] = predictions.map((prediction) => ({
    ...prediction,
    box: [0, 0, 1, 1],
    det_conf: 1,
    det_class: prediction.class,
    class_ko: SCAR_CLASS_KO[prediction.class],
    prob: prediction.probs[prediction.class],
    atrophic_prob: prediction.probs.Boxcar + prediction.probs['Ice pick'] + prediction.probs.Rolling,
  }));
  const counts: Partial<Record<ScarClass, number>> = {};
  for (const lesion of lesions) counts[lesion.class] = (counts[lesion.class] ?? 0) + 1;
  const atrophic = lesions.filter((lesion) => ['Boxcar', 'Ice pick', 'Rolling'].includes(lesion.class));
  return {
    image_size: [1, 1],
    conf_threshold: 0.25,
    stage2_model: 'vit_cbam',
    lesions,
    summary: {
      n_lesions: lesions.length,
      counts,
      n_atrophic: atrophic.length,
      mean_atrophic_prob: atrophic.length ? atrophic.reduce((sum, lesion) => sum + lesion.atrophic_prob, 0) / atrophic.length : 0,
    },
  };
}

export async function handleExplain(request: Request, env: ExplainEnv, model?: CallModel): Promise<Response> {
  if (!isAllowedOrigin(request)) return json(request, { error: '허용되지 않은 요청 출처입니다.' }, 403);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: withCors(request, {
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '3600',
      'Cache-Control': 'no-store',
    }) });
  }
  if (request.method !== 'POST') return json(request, { error: 'POST만 받습니다.' }, 405, { Allow: 'POST, OPTIONS' });
  if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return json(request, { error: 'JSON 요청이 필요합니다.' }, 415);
  }
  const parsed = await readBody(request);
  if (parsed.status) return json(request, { error: parsed.status === 413 ? '요청이 너무 큽니다.' : 'JSON 요청을 읽을 수 없습니다.' }, parsed.status);
  const input = parsed.value;
  if (!isRecord(input) || !hasKeys(input, ['region', 'predictions']) ||
      !serviceRegions.includes(input.region as typeof serviceRegions[number]) || !Array.isArray(input.predictions) ||
      input.predictions.length > 300 || !input.predictions.every(validPrediction)) {
    return json(request, { error: '지역과 최대 300개의 흉터 유형별 확률만 보낼 수 있습니다.' }, 400);
  }

  const recommendation = recommend(recommendationInput(input.predictions), input.region as typeof serviceRegions[number]);
  const fallback: ExplainResponse = { text: templateText(recommendation), source: 'template' };
  const callModel = model ?? (env.GEMINI_API_KEY
    ? (system: string, prompt: string) => callGemini(system, prompt, { apiKey: env.GEMINI_API_KEY!, model: env.GEMINI_MODEL, fetch: providerFetch })
    : undefined);
  if (recommendation.status !== 'ok') return json(request, fallback);
  if (!callModel) {
    logFallback('missing_key');
    return json(request, fallback);
  }
  try {
    const text = await callModel(SYSTEM_INSTRUCTION, buildPrompt(recommendation));
    const guard = guardText(text, recommendation, mapping);
    if (guard.ok) {
      return json(request, { text: text.trim(), source: 'gemini' } satisfies ExplainResponse);
    }
    logFallback(guardCategory(guard.reason));
  } catch (error) {
    const status = error instanceof Error ? /^Gemini HTTP ([1-5]\d{2})$/.exec(error.message)?.[1] : undefined;
    if (status) logFallback('provider_http', Number(status));
    else logFallback(error instanceof Error && error.name === 'TimeoutError' ? 'provider_timeout' : 'provider_failure');
  }
  return json(request, fallback);
}
