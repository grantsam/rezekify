import type { IncomingMessage, ServerResponse } from 'node:http';

export const config = {
  api: {
    bodyParser: false,
  },
};

export const MAX_PROXY_BODY_BYTES = 4_500_000;
export const DEFAULT_PROXY_TIMEOUT_MS = 30_000;
// Muse bridge visitor requests are held server-side up to
// BRIDGE_WAIT_SECONDS (85s) for chat/receipt and
// BRIDGE_VOICE_WAIT_SECONDS (150s) for voice, so AI endpoints need a
// longer upstream timeout than the default; the Vercel function
// maxDuration must exceed the voice timeout (see vercel.json
// "functions"). Caveat: the Vercel plan may clamp maxDuration below
// the configured value, which would cut long voice requests at the
// platform layer even though the backend deadline is 150s.
export const AI_PROXY_TIMEOUT_MS = 95_000;
export const AI_VOICE_PROXY_TIMEOUT_MS = 160_000;
const AI_ENDPOINT_PATHS = new Set([
  '/api/v1/dashboard/ai-chat',
  '/api/v1/dashboard/ai-receipt',
]);
const AI_VOICE_ENDPOINT_PATH = '/api/v1/dashboard/ai-voice';

export function proxyTimeoutMsForPath(method: string, targetPath: string): number {
  const pathname = targetPath.split('?')[0];
  if (method.toUpperCase() !== 'POST') {
    return DEFAULT_PROXY_TIMEOUT_MS;
  }
  if (pathname === AI_VOICE_ENDPOINT_PATH) {
    return AI_VOICE_PROXY_TIMEOUT_MS;
  }
  if (AI_ENDPOINT_PATHS.has(pathname)) {
    return AI_PROXY_TIMEOUT_MS;
  }
  return DEFAULT_PROXY_TIMEOUT_MS;
}
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);
const FORWARDED_REQUEST_HEADERS = [
  'authorization',
  'cookie',
  'content-type',
  'accept',
  'accept-language',
  'user-agent',
  'origin',
  'referer',
  'x-telegram-bot-api-secret-token',
] as const;
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie',
]);

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload exceeds gateway limit');
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: Record<string, string>): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf-8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}

function normalizeBackendOrigin(rawOrigin: string | undefined): string | null {
  const trimmed = rawOrigin?.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function resolveTargetPath(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, 'http://gateway.local');
  } catch {
    return null;
  }

  const { pathname, search } = parsed;
  if (pathname.split('/').some((segment) => segment === '..' || segment === '.')) {
    return null;
  }

  if (pathname === '/healthz' || pathname === '/api/healthz') {
    return `/healthz${search}`;
  }
  if (!pathname.startsWith('/api/') || pathname === '/api/proxy') {
    return null;
  }
  return `${pathname}${search}`;
}

function pickHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

async function readBoundedBody(req: IncomingMessage): Promise<Buffer> {
  const rawLength = pickHeader(req, 'content-length');
  if (rawLength !== undefined) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_PROXY_BODY_BYTES) {
      throw new PayloadTooLargeError();
    }
  }

  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_PROXY_BODY_BYTES) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks);
}

function buildUpstreamHeaders(req: IncomingMessage, gatewaySecret: string): Headers {
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = pickHeader(req, name);
    if (value !== undefined) {
      headers.set(name, value);
    }
  }

  const forwardedFor = pickHeader(req, 'x-forwarded-for') ?? req.socket?.remoteAddress;
  if (forwardedFor) {
    headers.set('x-forwarded-for', forwardedFor);
  }
  headers.set('x-forwarded-proto', pickHeader(req, 'x-forwarded-proto') ?? 'https');
  headers.set('x-gateway-secret', gatewaySecret);
  // Avoid double-decompression mismatches when relaying upstream buffers to the client.
  headers.set('accept-encoding', 'identity');
  return headers;
}

function applyUpstreamHeaders(res: ServerResponse, upstream: Response): void {
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase())) {
      res.setHeader(key, value);
    }
  });

  const headersWithSetCookie = upstream.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof headersWithSetCookie.getSetCookie === 'function'
      ? headersWithSetCookie.getSetCookie()
      : [];
  if (setCookies.length > 0) {
    res.setHeader('set-cookie', setCookies);
  } else {
    const singleCookie = upstream.headers.get('set-cookie');
    if (singleCookie) {
      res.setHeader('set-cookie', singleCookie);
    }
  }
}

export async function proxyRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const backendOrigin = normalizeBackendOrigin(process.env.BACKEND_ORIGIN);
  const gatewaySecret = process.env.GATEWAY_SECRET?.trim() ?? '';
  if (!backendOrigin || !gatewaySecret) {
    sendJson(res, 503, { detail: 'Layanan gateway belum siap. Coba beberapa saat lagi.' });
    return;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    sendJson(res, 405, { detail: 'Metode permintaan tidak didukung.' });
    return;
  }

  const targetPath = resolveTargetPath(req.url);
  if (!targetPath) {
    sendJson(res, 400, { detail: 'Alamat permintaan tidak valid.' });
    return;
  }

  let bodyBuffer: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      const read = await readBoundedBody(req);
      if (read.length > 0) {
        bodyBuffer = read;
      }
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, {
          detail: 'Ukuran file melebihi batas maksimal 4,5 MB. Kompres gambar atau gunakan file yang lebih kecil.',
        });
        return;
      }
      sendJson(res, 400, { detail: 'Gagal membaca data permintaan. Coba kirim ulang.' });
      return;
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    proxyTimeoutMsForPath(method, targetPath),
  );

  try {
    const upstream = await fetch(`${backendOrigin}${targetPath}`, {
      method,
      headers: buildUpstreamHeaders(req, gatewaySecret),
      body: bodyBuffer ? new Uint8Array(bodyBuffer) : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });

    res.statusCode = upstream.status;
    applyUpstreamHeaders(res, upstream);
    const responseBytes = Buffer.from(await upstream.arrayBuffer());
    res.end(responseBytes);
  } catch {
    sendJson(res, 502, { detail: 'Layanan server sedang tidak dapat dijangkau. Coba beberapa saat lagi.' });
  } finally {
    clearTimeout(timeout);
  }
}

export default proxyRequest;
