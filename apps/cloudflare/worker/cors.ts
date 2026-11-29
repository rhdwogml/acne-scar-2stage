export const nativeOrigin = 'https://localhost';

export function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get('Origin');
  return !origin || origin === new URL(request.url).origin || origin === nativeOrigin;
}

export function withCors(request: Request, headers: HeadersInit = {}): Headers {
  const result = new Headers(headers);
  if (request.headers.get('Origin') === nativeOrigin) {
    result.set('Access-Control-Allow-Origin', nativeOrigin);
    result.set('Vary', 'Origin');
  }
  return result;
}
