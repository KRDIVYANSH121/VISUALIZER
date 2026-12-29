import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');

let serverProc: ChildProcess | null = null;
let baseUrl = '';
let serverPort = 0;

function rawHttpGet(rawPath: string, headers: Record<string, string> = {}): Promise<{
  status: number;
  headers: Record<string, string>;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: serverPort });
    let raw = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      const headerLines = [`Host: 127.0.0.1:${serverPort}`, 'Connection: close'];
      for (const [k, v] of Object.entries(headers)) {
        headerLines.push(`${k}: ${v}`);
      }
      socket.write(`GET ${rawPath} HTTP/1.1\r\n${headerLines.join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      raw += chunk;
    });
    socket.on('end', () => {
      const sepIdx = raw.indexOf('\r\n\r\n');
      const head = sepIdx >= 0 ? raw.slice(0, sepIdx) : raw;
      const body = sepIdx >= 0 ? raw.slice(sepIdx + 4) : '';
      const lines = head.split('\r\n');
      const statusMatch = /^HTTP\/\d\.\d\s+(\d+)/.exec(lines[0] ?? '');
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      const parsedHeaders: Record<string, string> = {};
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(':');
        if (colon > 0) {
          parsedHeaders[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim();
        }
      }
      resolve({ status, headers: parsedHeaders, body });
    });
    socket.on('error', reject);
  });
}

function extractNonce(csp: string): string {
  const m = /'nonce-([^']+)'/.exec(csp);
  return m?.[1] ?? '';
}

function assertCompanionHeaders(headers: Headers | Record<string, string>) {
  const get = (name: string) =>
    headers instanceof Headers ? headers.get(name) : headers[name.toLowerCase()];

  expect(get('x-powered-by')).toBeFalsy();
  expect(get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
  expect(get('x-content-type-options')).toBe('nosniff');
  expect(get('x-frame-options')).toBe('DENY');
  expect(get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  expect(get('permissions-policy')).toContain('camera=()');
  expect(get('cross-origin-opener-policy')).toBe('same-origin');
  expect(get('cross-origin-resource-policy')).toBe('same-origin');
  expect(get('x-permitted-cross-domain-policies')).toBe('none');
  expect(get('cross-origin-embedder-policy')).toBeFalsy();
}

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn('node', ['server.js', '--port=0'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: '',
        K_SERVICE: '',
        ENABLE_GEOCODE_PROXY: '',
        NODE_ENV: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc = proc;

    let stdoutBuf = '';
    let stderrBuf = '';
    const timeout = setTimeout(() => {
      reject(new Error(`Server failed to start within 5s. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, 5000);

    proc.stdout?.on('data', (chunk) => {
      stdoutBuf += String(chunk);
      const m = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(stdoutBuf);
      if (m) {
        clearTimeout(timeout);
        serverPort = Number(m[1]);
        baseUrl = `http://127.0.0.1:${serverPort}`;
        resolve();
      }
    });
    proc.stderr?.on('data', (chunk) => {
      stderrBuf += String(chunk);
    });
    proc.once('exit', (code) => {
      clearTimeout(timeout);
      if (!baseUrl) {
        reject(new Error(`Server exited early with code ${code}. stderr=${stderrBuf}`));
      }
    });
  });
});

afterAll(async () => {
  if (!serverProc || serverProc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      serverProc?.kill('SIGKILL');
      resolve();
    }, 3000);
    serverProc?.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    serverProc?.kill('SIGTERM');
  });
});

describe('server.js security headers and nonce CSP', () => {
  test('emits companion headers and distinct per-request nonces on HTML', async () => {
    const r1 = await fetch(`${baseUrl}/`);
    const html1 = await r1.text();
    expect(r1.status).toBe(200);
    assertCompanionHeaders(r1.headers);
    expect(r1.headers.get('cache-control')).toBe('no-store');

    const csp1 = r1.headers.get('content-security-policy') ?? '';
    const nonce1 = extractNonce(csp1);
    expect(nonce1.length).toBeGreaterThanOrEqual(16);
    expect(csp1).toContain("'strict-dynamic'");
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).toContain("object-src 'none'");
    expect(csp1).toContain('worker-src \'self\' blob:');
    expect(csp1).toContain('media-src \'self\' blob:');
    // Plain local HTTP must omit upgrade-insecure-requests
    expect(csp1).not.toContain('upgrade-insecure-requests');

    // Nonce injected into <style>, <script>, and <link rel="stylesheet">
    expect(html1).toContain(`<style nonce="${nonce1}"></style>`);
    expect(html1).toContain(`<script nonce="${nonce1}"`);
    expect(html1).toContain(`<link nonce="${nonce1}"`);

    const r2 = await fetch(`${baseUrl}/`);
    const html2 = await r2.text();
    const nonce2 = extractNonce(r2.headers.get('content-security-policy') ?? '');
    expect(nonce2.length).toBeGreaterThanOrEqual(16);
    expect(nonce2).not.toBe(nonce1);
    expect(html2).toContain(`<script nonce="${nonce2}"`);
  });

  test('includes upgrade-insecure-requests when X-Forwarded-Proto is https', async () => {
    const res = await fetch(`${baseUrl}/`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy') ?? '').toContain('upgrade-insecure-requests');
  });

  test('injects nonce on direct /index.html requests with no-store', async () => {
    const res = await fetch(`${baseUrl}/index.html`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const nonce = extractNonce(res.headers.get('content-security-policy') ?? '');
    expect(nonce.length).toBeGreaterThanOrEqual(16);
    expect(html).toContain(`<style nonce="${nonce}"></style>`);
  });

  test('serves hashed /assets/* with immutable cache-control and companion headers', async () => {
    const assetsDir = path.join(REPO_ROOT, 'dist', 'assets');
    const jsAsset = fs.readdirSync(assetsDir).find((f) => f.endsWith('.js'));
    expect(jsAsset).toBeDefined();

    const res = await fetch(`${baseUrl}/assets/${jsAsset}`);
    expect(res.status).toBe(200);
    assertCompanionHeaders(res.headers);
    const cc = res.headers.get('cache-control') ?? '';
    expect(cc).toContain('immutable');
    expect(cc).toContain('max-age=31536000');
  });
});

describe('server.js traversal, malformed URLs, 404, and API hardening', () => {
  test('/api/health returns safe booleans with no-store', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    assertCompanionHeaders(res.headers);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const data = (await res.json()) as {
      status: string;
      staticMapConfigured: boolean;
      geocodeConfigured: boolean;
    };
    expect(data.status).toBe('ok');
    expect(typeof data.staticMapConfigured).toBe('boolean');
    expect(data.geocodeConfigured).toBe(false);
  });

  test('blocks path traversal, dotfiles, and malformed URLs without leaking stacks', async () => {
    const traversal = await rawHttpGet('/../../../etc/passwd');
    expect([400, 404]).toContain(traversal.status);
    expect(traversal.body).not.toContain('root:');

    const encodedTraversal = await rawHttpGet('/%2e%2e/%2e%2e/etc/passwd');
    expect([400, 404]).toContain(encodedTraversal.status);
    expect(encodedTraversal.body).not.toContain('root:');

    const envFile = await rawHttpGet('/.env');
    expect(envFile.status).toBe(404);
    expect(envFile.body).not.toContain('AIza');

    const malformed = await rawHttpGet('/%c0%af');
    expect([400, 404]).toContain(malformed.status);
    expect(malformed.body).not.toMatch(/URIError|node_modules|\bat\s+\w+/);

    // Case-insensitive /API malformed percent-encoding returns JSON 400
    const upperApiMalformed = await rawHttpGet('/API/%c0%af');
    expect(upperApiMalformed.status).toBe(400);
    expect(upperApiMalformed.headers['content-type'] ?? '').toContain('application/json');
    expect(upperApiMalformed.body).toContain('"Bad request."');

    // Dot-segment paths must return 404 (not 301 dropping frame-ancestors 'none')
    for (const dotPath of ['/foo/..', '/.', '/assets/..']) {
      const res = await rawHttpGet(dotPath);
      expect(res.status).toBe(404);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['content-security-policy'] ?? '').toContain("frame-ancestors 'none'");
    }

    // Case-insensitive missing /ASSETS/* returns 404 text/plain (not SPA HTML)
    const upperAsset = await rawHttpGet('/ASSETS/nonexistent.js');
    expect(upperAsset.status).toBe(404);
    expect(upperAsset.headers['content-type'] ?? '').toContain('text/plain');
  });

  test('never serves un-nonced index.html for encoded or normalized variants', async () => {
    const variants = [
      '//index.html',
      '///index.html',
      '/./index.html',
      '/index%2ehtml',
      '/%69ndex.html',
      '/foo/../index.html',
      '/%2findex.html',
    ];
    for (const p of variants) {
      const res = await rawHttpGet(p);
      if (res.status === 200) {
        expect(res.headers['cache-control']).toBe('no-store');
        const nonce = extractNonce(res.headers['content-security-policy'] ?? '');
        expect(nonce.length).toBeGreaterThanOrEqual(16);
        expect(res.body).toContain(`<style nonce="${nonce}"></style>`);
        expect(res.body).toContain(`<script nonce="${nonce}"`);
      } else {
        expect([400, 404]).toContain(res.status);
        expect(res.body.toLowerCase()).not.toContain('<!doctype html>');
      }
    }
  });

  test('returns JSON 404 for unknown /api/* and disabled /api/geocode', async () => {
    const unknown = await fetch(`${baseUrl}/api/does-not-exist`);
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get('cache-control')).toBe('no-store');
    expect(await unknown.json()).toEqual({ error: 'Not found.' });

    const geocode = await fetch(`${baseUrl}/api/geocode?lat=28.6&lng=77.2`);
    expect(geocode.status).toBe(404);
    expect(geocode.headers.get('cache-control')).toBe('no-store');
    expect(await geocode.json()).toEqual({ error: 'Not found.' });
  });

  test('enforces same-origin guard on /api/static-map', async () => {
    const crossSite = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get('cache-control')).toBe('no-store');

    const badOrigin = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(badOrigin.status).toBe(403);

    const invalidOrigin = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { Origin: 'not-a-valid-origin' },
    });
    expect(invalidOrigin.status).toBe(403);

    const nullOrigin = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { Origin: 'null' },
    });
    expect(nullOrigin.status).toBe(403);

    const wrongSchemeHttps = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { Origin: `https://127.0.0.1:${serverPort}` },
    });
    expect(wrongSchemeHttps.status).toBe(403);

    const wrongSchemeWs = await fetch(`${baseUrl}/api/static-map?lat=28.6&lng=77.2&zoom=10`, {
      headers: { Origin: `ws://127.0.0.1:${serverPort}` },
    });
    expect(wrongSchemeWs.status).toBe(403);

    // Matching local HTTP Origin must pass sameOriginGuard (returning 400 for invalid lat, not 403)
    const sameHttpOrigin = await fetch(`${baseUrl}/api/static-map?lat=999&lng=0&zoom=10`, {
      headers: { Origin: `http://127.0.0.1:${serverPort}` },
    });
    expect(sameHttpOrigin.status).toBe(400);
  });

  test('strictly validates /api/static-map query params', async () => {
    const cases = [
      '/api/static-map?lat=&lng=&zoom=10',
      '/api/static-map?lat=28.6&lat=28.7&lng=77.2&zoom=10',
      '/api/static-map?lat=999&lng=0&zoom=10',
      '/api/static-map?lat=28.6&lng=77.2&zoom=0',
      '/api/static-map?lat=28.6&lng=77.2&zoom=10&maptype=http://169.254.169.254',
      '/api/static-map?lat=28.6&lng=77.2&zoom=10&theme=evil',
      '/api/static-map?lat=28.6&lng=77.2&zoom=10&scale=9',
      '/api/static-map?lat=0x10&lng=0&zoom=10',
      '/api/static-map?lat=0b10&lng=0&zoom=10',
      '/api/static-map?lat=0o10&lng=0&zoom=10',
      '/api/static-map?lat=1e1&lng=0&zoom=10',
      '/api/static-map?lat=28.6&lng=77.2&zoom=10.5',
    ];
    for (const urlPath of cases) {
      const res = await fetch(`${baseUrl}${urlPath}`);
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });

  test('rate-limits /api/static-map with 429 and Retry-After header', async () => {
    let saw429 = false;
    let retryAfter = 0;
    for (let i = 0; i < 40; i++) {
      const res = await fetch(`${baseUrl}/api/static-map?lat=999&lng=0&zoom=10`);
      if (res.status === 429) {
        saw429 = true;
        retryAfter = Number(res.headers.get('retry-after'));
        expect(res.headers.get('cache-control')).toBe('no-store');
        break;
      }
    }
    expect(saw429).toBe(true);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
  });
});
