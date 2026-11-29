import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { callGemini } from '../source/explain/gemini.ts';

const directory = await mkdtemp(join(tmpdir(), 'painkiller-explain-test-'));
const bundle = join(directory, 'explain.mjs');
await build({ entryPoints: [fileURLToPath(new URL('./explain.ts', import.meta.url))], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { handleExplain, MAX_BODY_BYTES } = await import(pathToFileURL(bundle));
const fixture = JSON.parse(await readFile(new URL('../source/contract/mocks/inference.mixed_atrophic.json', import.meta.url), 'utf8'));
const predictions = fixture.lesions.map(({ class: type, probs }) => ({ class: type, probs }));
const body = { region: '천안', predictions };
after(() => rm(directory, { recursive: true, force: true }));

function request(value = body, options = {}) {
  return new Request('https://guide.test/api/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...options.headers },
    body: JSON.stringify(value),
  });
}

test('valid metadata uses the repository prompt and guard for Gemini success', async () => {
  const text = '아이스픽 형태에는 TCA CROSS 시술을 상담해 볼 수 있어요. 이 결과는 의료 진단이 아니며 피부과 전문의와 상담하세요.';
  let calls = 0;
  const response = await handleExplain(request(), {}, async (system, prompt) => {
    calls++;
    assert.match(system, /새로운 시술/);
    assert.match(prompt, /TCA CROSS/);
    assert.doesNotMatch(prompt, /base64|"box"|"probs"|"lesions"/);
    return text;
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { text, source: 'gemini' });
});

test('missing key, quota errors, and invented treatment or numbers use the repository template', async () => {
  const fallback = await (await handleExplain(request(), {})).json();
  assert.equal(fallback.source, 'template');
  for (const model of [
    async () => { throw new Error('Gemini HTTP 429'); },
    async () => '보톡스와 리쥬란이 좋아요.',
    async () => '모든 시술의 평균 가격은 123456789원이에요.',
    async () => '개선 확률이 99%예요.',
  ]) {
    assert.deepEqual(await (await handleExplain(request(), {}, model)).json(), fallback);
  }
});

test('the repository Gemini request aborts when its time bound expires', async () => {
  const keepAlive = setTimeout(() => {}, 200);
  try {
    await assert.rejects(callGemini('system', 'prompt', {
      apiKey: 'test-key',
      timeoutMs: 5,
      fetch: async (_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      }),
    }), { name: 'TimeoutError' });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('fallback diagnostics contain only category and HTTP status', async () => {
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (line) => logs.push(JSON.parse(line));
  try {
    await handleExplain(request(), {}, async () => { throw new Error('Gemini HTTP 403'); });
    await handleExplain(request(), {}, async () => { throw new Error('private response never-log-this'); });
    await handleExplain(request(), {}, async () => '리쥬란 never-log-this');
    assert.deepEqual(logs, [
      { event: 'explanation_fallback', category: 'provider_http', http_status: 403 },
      { event: 'explanation_fallback', category: 'provider_failure' },
      { event: 'explanation_fallback', category: 'outside_treatment' },
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /never-log-this|private response|리쥬란/);
  } finally {
    console.warn = originalWarn;
  }
});

test('provider error diagnostics retain only allowlisted enums', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (line) => logs.push(JSON.parse(line));
  globalThis.fetch = async () => Response.json({ error: {
    status: 'PERMISSION_DENIED', message: 'never-log-private-response',
    details: [{ reason: 'API_KEY_SERVICE_BLOCKED', metadata: { key: 'never-log-private-key' } }],
  } }, { status: 403 });
  try {
    const response = await handleExplain(request(), { GEMINI_API_KEY: 'test-placeholder' });
    assert.equal((await response.json()).source, 'template');
    assert.deepEqual(logs, [
      { event: 'gemini_provider_error', http_status: 403, error_status: 'PERMISSION_DENIED', reason: 'API_KEY_SERVICE_BLOCKED' },
      { event: 'explanation_fallback', category: 'provider_http', http_status: 403 },
    ]);
    assert.doesNotMatch(JSON.stringify(logs), /never-log-private|test-placeholder/);
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('provider preconditions are classified without logging the message', async () => {
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const logs = [];
  console.warn = (line) => logs.push(JSON.parse(line));
  try {
    for (const [message, category] of [
      ['User location is not supported', 'unsupported_location'],
      ['Free tier is not available in your country. Enable billing.', 'free_tier_unavailable'],
      ['Billing must be enabled', 'billing_required'],
      ['Accept the terms agreement', 'terms_required'],
      ['Complete verification', 'verification_required'],
      ['Other private detail', 'unspecified'],
    ]) {
      globalThis.fetch = async () => Response.json({ error: { status: 'FAILED_PRECONDITION', message } }, { status: 400 });
      await handleExplain(request(), { GEMINI_API_KEY: 'test-placeholder' });
      const diagnostic = logs.filter((log) => log.event === 'gemini_provider_error').at(-1);
      assert.deepEqual(diagnostic, { event: 'gemini_provider_error', http_status: 400, error_status: 'FAILED_PRECONDITION', precondition_category: category });
      assert.doesNotMatch(JSON.stringify(diagnostic), /Other private detail|test-placeholder|User location is not supported/);
    }
  } finally {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('empty or normal predictions use a template without calling Gemini', async () => {
  const cases = [[], [{ class: 'Normal', probs: { Boxcar: 0, 'Ice pick': 0, Rolling: 0, 'Hypertrophic/Keloid': 0, Normal: 1 } }]];
  for (const value of cases) {
    let calls = 0;
    const response = await handleExplain(request({ region: '천안', predictions: value }), {}, async () => { calls++; throw new Error('must not call'); });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).source, 'template');
    assert.equal(calls, 0);
  }
});

test('rejects images, coordinates, arbitrary text, invalid classes, probabilities, and excess predictions', async () => {
  const invalid = [
    { ...body, image: 'data:image/png;base64,AAAA' },
    { ...body, recommendation: { name: 'invented procedure' } },
    { ...body, region: 'unknown' },
    { ...body, predictions: [{ ...predictions[0], box: [1, 2, 3, 4] }] },
    { ...body, predictions: [{ ...predictions[0], class: 'unknown' }] },
    { ...body, predictions: [{ ...predictions[0], probs: { ...predictions[0].probs, Normal: 2 } }] },
    { ...body, predictions: Array.from({ length: 301 }, () => predictions[0]) },
  ];
  for (const input of invalid) {
    const response = await handleExplain(request(input), {}, async () => { throw new Error('must not call'); });
    assert.equal(response.status, 400);
  }
});

test('rejects oversized bodies including bodies without Content-Length', async () => {
  const response = await handleExplain(new Request('https://guide.test/api/explain', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: ' '.repeat(MAX_BODY_BYTES + 1),
  }), {});
  assert.equal(response.status, 413);
});

test('method, content type, same-origin policy and exact native CORS are enforced', async () => {
  assert.equal((await handleExplain(new Request('https://guide.test/api/explain'), {})).status, 405);
  assert.equal((await handleExplain(request(body, { headers: { 'Content-Type': 'text/plain' } }), {})).status, 415);
  const denied = await handleExplain(request(body, { headers: { Origin: 'https://untrusted.test' } }), {});
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  const native = await handleExplain(request(body, { headers: { Origin: 'https://localhost' } }), {});
  assert.equal(native.status, 200);
  assert.equal(native.headers.get('Access-Control-Allow-Origin'), 'https://localhost');
  const preflight = await handleExplain(new Request('https://guide.test/api/explain', { method: 'OPTIONS', headers: { Origin: 'https://localhost' } }), {});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
});
