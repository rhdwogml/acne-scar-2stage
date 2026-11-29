import manifest from '../public/models/manifest.json';
import { handleExplain } from './explain';
import { withCors } from './cors';

declare const FixedLengthStream: new (length: number) => TransformStream<Uint8Array, Uint8Array>;

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

interface Model {
  size: number;
  sha256: string;
  chunks: Array<{ url: string; size: number }>;
}

const models = new Map<string, Model>([
  ['/models/yolo11n_scar.onnx', manifest.detector],
  ['/models/vit_cbam_scar.int8.onnx', manifest.classifier],
]);

async function streamModel(model: Model, request: Request, env: Env, writable: WritableStream<Uint8Array>) {
  try {
    for (const chunk of model.chunks) {
      const response = await env.ASSETS.fetch(new Request(new URL(chunk.url, request.url), { signal: request.signal }));
      if (!response.ok || !response.body) throw new Error(`Model asset unavailable: ${chunk.url}`);
      await response.body.pipeTo(writable, { preventClose: true, signal: request.signal });
    }
    await writable.close();
  } catch (error) {
    await writable.abort(error).catch(() => {});
  }
}

export default {
  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/api/explain') return handleExplain(request, env);
    const model = models.get(path);
    if (!model) return env.ASSETS.fetch(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const headers = withCors(request, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'ETag': `"sha256-${model.sha256}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    if (request.headers.get('If-None-Match') === headers.get('ETag')) {
      return new Response(null, { status: 304, headers });
    }

    if (request.method === 'HEAD') {
      headers.set('Content-Length', String(model.size));
      return new Response(null, { headers });
    }
    const stream = new FixedLengthStream(model.size);
    context.waitUntil(streamModel(model, request, env, stream.writable));
    return new Response(stream.readable, { headers });
  },
};
