import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_PROXY_TIMEOUT_MS,
  DEFAULT_PROXY_TIMEOUT_MS,
  MAX_PROXY_BODY_BYTES,
  proxyRequest,
  proxyTimeoutMsForPath,
} from '../../api/proxy';

interface MockResponseCapture {
  res: ServerResponse;
  getStatus: () => number;
  getHeaders: () => Record<string, string | string[]>;
  getBodyText: () => string;
  getBodyBuffer: () => Buffer;
}

function createMockReq(options: {
  method?: string;
  url?: string;
  headers?: Record<string, string>;
  chunks?: Buffer[];
}): IncomingMessage {
  const stream = Readable.from(options.chunks ?? []) as unknown as IncomingMessage;
  stream.method = options.method ?? 'GET';
  stream.url = options.url ?? '/api/v1/dashboard/summary';
  stream.headers = options.headers ?? {};
  (stream as unknown as { socket: { remoteAddress: string } }).socket = {
    remoteAddress: '203.0.113.50',
  };
  return stream;
}

function createMockRes(): MockResponseCapture {
  const headers: Record<string, string | string[]> = {};
  let body: Buffer = Buffer.alloc(0);
  const res = {
    statusCode: 200,
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return this;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) {
        body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      }
      return this;
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => res.statusCode,
    getHeaders: () => headers,
    getBodyText: () => body.toString('utf-8'),
    getBodyBuffer: () => body,
  };
}

describe('Vercel 1-door Gateway Proxy (/api/proxy)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.BACKEND_ORIGIN = 'https://43-218-136-123.sslip.io/';
    process.env.GATEWAY_SECRET = 'test-gateway-secret-123';
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it('forwards API query, auth headers, and injects X-Gateway-Secret', async () => {
    const fetchMock = vi.fn(async () => {
      const headers = new Headers({ 'content-type': 'application/json' });
      headers.append('set-cookie', 'refresh_token=abc; Path=/api/v1/auth; HttpOnly; Secure');
      headers.append('set-cookie', 'csrf_hint=xyz; Path=/; Secure');
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = createMockReq({
      method: 'GET',
      url: '/api/v1/dashboard/summary?range=30d',
      headers: {
        authorization: 'Bearer jwt-token',
        cookie: 'refresh_token=old',
        'x-telegram-bot-api-secret-token': 'tg-secret',
      },
    });
    const resCapture = createMockRes();

    await proxyRequest(req, resCapture.res);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [targetUrl, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(targetUrl).toBe('https://43-218-136-123.sslip.io/api/v1/dashboard/summary?range=30d');
    const forwardedHeaders = init.headers as Headers;
    expect(forwardedHeaders.get('x-gateway-secret')).toBe('test-gateway-secret-123');
    expect(forwardedHeaders.get('authorization')).toBe('Bearer jwt-token');
    expect(forwardedHeaders.get('cookie')).toBe('refresh_token=old');
    expect(forwardedHeaders.get('x-telegram-bot-api-secret-token')).toBe('tg-secret');

    expect(resCapture.getStatus()).toBe(200);
    expect(resCapture.getBodyText()).toBe('{"ok":true}');
    const setCookies = resCapture.getHeaders()['set-cookie'];
    expect(Array.isArray(setCookies) ? setCookies.length : 0).toBe(2);
  });

  it('rewrites /api/healthz and /healthz to backend /healthz', async () => {
    const fetchMock = vi.fn(async () => new Response('{"status":"healthy"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    for (const urlPath of ['/api/healthz', '/healthz']) {
      const req = createMockReq({ method: 'GET', url: urlPath });
      const resCapture = createMockRes();

      await proxyRequest(req, resCapture.res);
      expect(resCapture.getStatus()).toBe(200);
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://43-218-136-123.sslip.io/healthz');
    expect((fetchMock.mock.calls[1] as unknown as [string])[0]).toBe('https://43-218-136-123.sslip.io/healthz');
  });

  it('forwards raw multipart/binary POST payloads intact', async () => {
    const rawPayload = Buffer.from('binary-\x00-\xff-receipt-bytes', 'latin1');
    let capturedBody: Uint8Array | undefined;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = init?.body as Uint8Array;
      return new Response('{"status":"ok"}', { status: 201 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const req = createMockReq({
      method: 'POST',
      url: '/api/v1/dashboard/ai-receipt',
      headers: { 'content-type': 'multipart/form-data; boundary=----abc' },
      chunks: [rawPayload],
    });
    const resCapture = createMockRes();

    await proxyRequest(req, resCapture.res);

    expect(resCapture.getStatus()).toBe(201);
    expect(Buffer.from(capturedBody ?? [])).toEqual(rawPayload);
  });

  it('rejects payloads exceeding 4.5 MB with 413 without hitting upstream', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const oversizedChunk = Buffer.alloc(MAX_PROXY_BODY_BYTES + 1, 0x41);
    const req = createMockReq({
      method: 'POST',
      url: '/api/v1/dashboard/ai-receipt',
      chunks: [oversizedChunk],
    });
    const resCapture = createMockRes();

    await proxyRequest(req, resCapture.res);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(resCapture.getStatus()).toBe(413);
    expect(resCapture.getBodyText()).toContain('4,5 MB');
  });

  it('rejects path traversal and missing gateway config cleanly', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const badPathReq = createMockReq({ method: 'GET', url: '/api/../etc/passwd' });
    const badPathRes = createMockRes();
    await proxyRequest(badPathReq, badPathRes.res);
    expect(badPathRes.getStatus()).toBe(400);
    expect(JSON.parse(badPathRes.getBodyText())).toEqual({
      detail: 'Alamat permintaan tidak valid.',
    });

    const directProxyReq = createMockReq({ method: 'GET', url: '/api/proxy' });
    const directProxyRes = createMockRes();
    await proxyRequest(directProxyReq, directProxyRes.res);
    expect(directProxyRes.getStatus()).toBe(400);
    expect(JSON.parse(directProxyRes.getBodyText())).toEqual({
      detail: 'Alamat permintaan tidak valid.',
    });

    const badMethodReq = createMockReq({ method: 'TRACE', url: '/api/v1/settings' });
    const badMethodRes = createMockRes();
    await proxyRequest(badMethodReq, badMethodRes.res);
    expect(badMethodRes.getStatus()).toBe(405);
    expect(JSON.parse(badMethodRes.getBodyText())).toEqual({
      detail: 'Metode permintaan tidak didukung.',
    });

    delete process.env.GATEWAY_SECRET;
    const unconfiguredReq = createMockReq({ method: 'GET', url: '/api/v1/settings' });
    const unconfiguredRes = createMockRes();
    await proxyRequest(unconfiguredReq, unconfiguredRes.res);
    expect(unconfiguredRes.getStatus()).toBe(503);
    expect(JSON.parse(unconfiguredRes.getBodyText())).toEqual({
      detail: 'Layanan gateway belum siap. Coba beberapa saat lagi.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns localized 502 error when upstream fetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    const req = createMockReq({ method: 'GET', url: '/api/v1/settings' });
    const resCapture = createMockRes();

    await proxyRequest(req, resCapture.res);
    expect(resCapture.getStatus()).toBe(502);
    expect(JSON.parse(resCapture.getBodyText())).toEqual({
      detail: 'Layanan server sedang tidak dapat dijangkau. Coba beberapa saat lagi.',
    });
  });

  it('uses 95s for AI chat/receipt, 160s for AI voice (150s bridge deadline), 30s standard', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');

    for (const [aiUrl, expectedMs] of [
      ['/api/v1/dashboard/ai-chat', 95_000],
      ['/api/v1/dashboard/ai-receipt?source=web', 95_000],
      ['/api/v1/dashboard/ai-voice', 160_000],
    ] as const) {
      timeoutSpy.mockClear();
      const req = createMockReq({ method: 'POST', url: aiUrl, chunks: [Buffer.from('{}')] });
      const resCapture = createMockRes();
      await proxyRequest(req, resCapture.res);
      expect(resCapture.getStatus()).toBe(200);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), expectedMs);
    }

    timeoutSpy.mockClear();
    const normalReq = createMockReq({ method: 'GET', url: '/api/v1/settings' });
    const normalRes = createMockRes();
    await proxyRequest(normalReq, normalRes.res);
    expect(normalRes.getStatus()).toBe(200);
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
  });

  it('uses redirect: manual and relays 302 Location and Set-Cookie headers for Google OAuth start and callback', async () => {
    const startHeaders = new Headers({
      location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=abc',
    });
    startHeaders.append('set-cookie', 'google_oauth_state=signed; Path=/api/v1/auth/google; HttpOnly; Secure');

    const callbackHeaders = new Headers({
      location: '/login?oauth=google_success',
    });
    callbackHeaders.append('set-cookie', 'refresh_token=rt-google; Path=/api/v1/auth; HttpOnly; Secure');
    callbackHeaders.append('set-cookie', 'google_oauth_state=; Path=/api/v1/auth/google; Max-Age=0');

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: startHeaders }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: callbackHeaders }));
    vi.stubGlobal('fetch', fetchMock);

    const startReq = createMockReq({
      method: 'GET',
      url: '/api/v1/auth/google/start',
    });
    const startRes = createMockRes();
    await proxyRequest(startReq, startRes.res);

    const [startUrl, startInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(startUrl).toBe('https://43-218-136-123.sslip.io/api/v1/auth/google/start');
    expect(startInit.redirect).toBe('manual');
    expect(startRes.getStatus()).toBe(302);
    expect(startRes.getHeaders()['location']).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=abc'
    );
    expect(startRes.getHeaders()['set-cookie']).toEqual([
      'google_oauth_state=signed; Path=/api/v1/auth/google; HttpOnly; Secure',
    ]);

    const callbackReq = createMockReq({
      method: 'GET',
      url: '/api/v1/auth/google/callback?code=auth-code&state=abc',
      headers: { cookie: 'google_oauth_state=signed' },
    });
    const callbackRes = createMockRes();
    await proxyRequest(callbackReq, callbackRes.res);

    const [callbackUrl, callbackInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(callbackUrl).toBe(
      'https://43-218-136-123.sslip.io/api/v1/auth/google/callback?code=auth-code&state=abc'
    );
    expect(callbackInit.redirect).toBe('manual');
    expect((callbackInit.headers as Headers).get('cookie')).toBe('google_oauth_state=signed');
    expect(callbackRes.getStatus()).toBe(302);
    expect(callbackRes.getHeaders()['location']).toBe('/login?oauth=google_success');
    expect(callbackRes.getHeaders()['set-cookie']).toEqual([
      'refresh_token=rt-google; Path=/api/v1/auth; HttpOnly; Secure',
      'google_oauth_state=; Path=/api/v1/auth/google; Max-Age=0',
    ]);
  });
});

describe('proxy upstream timeout selection', () => {
  it('gives chat/receipt 95s, voice 160s (voice bridge wait 150s), others 30s', () => {
    for (const path of ['/api/v1/dashboard/ai-chat', '/api/v1/dashboard/ai-receipt']) {
      expect(proxyTimeoutMsForPath('POST', path)).toBe(95_000);
      expect(proxyTimeoutMsForPath('POST', `${path}?x=1`)).toBe(AI_PROXY_TIMEOUT_MS);
    }
    expect(proxyTimeoutMsForPath('POST', '/api/v1/dashboard/ai-voice')).toBe(160_000);
    expect(proxyTimeoutMsForPath('POST', '/api/v1/dashboard/ai-voice?x=1')).toBe(160_000);
    expect(proxyTimeoutMsForPath('GET', '/api/v1/dashboard/ai-chat/messages')).toBe(
      DEFAULT_PROXY_TIMEOUT_MS,
    );
    expect(proxyTimeoutMsForPath('GET', '/api/v1/dashboard/ai-chat')).toBe(30_000);
    expect(proxyTimeoutMsForPath('POST', '/api/v1/dashboard/transactions')).toBe(30_000);
    expect(proxyTimeoutMsForPath('POST', '/api/v1/dashboard/ai-chat/extra')).toBe(30_000);
  });
});
