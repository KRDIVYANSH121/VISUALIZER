import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile?.(path.join(__dirname, '.env'));
} catch (err) {
  if (err?.code !== 'ENOENT') throw err;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.K_SERVICE ? 1 : false);

const ALLOWED_MAP_TYPES = new Set(['roadmap', 'satellite', 'hybrid', 'terrain']);
const ALLOWED_THEMES = new Set(['dark', 'light', 'none']);
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_STATIC_MAP_BYTES = 2 * 1024 * 1024;
const MAX_GEOCODE_BYTES = 512 * 1024;

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_PER_IP = 30;
const RATE_LIMIT_GLOBAL = 120;
const RATE_LIMIT_MAX_ENTRIES = 5_000;

// Curated Google Maps Static API styles for documentary-grade video backdrops
const DARK_MAP_STYLES = [
  'element:geometry|color:0x0f1623',
  'element:labels.text.stroke|color:0x0f1623',
  'element:labels.text.fill|color:0x6e829e',
  'feature:administrative.locality|element:labels.text.fill|color:0x9eb4d1',
  'feature:poi|visibility:off',
  'feature:road|element:geometry|color:0x1b2638',
  'feature:road|element:geometry.stroke|color:0x0f1623',
  'feature:road.highway|element:geometry|color:0x24344d',
  'feature:road.highway|element:labels.text.fill|color:0x7e96b5',
  'feature:transit|visibility:off',
  'feature:water|element:geometry|color:0x09101a',
  'feature:water|element:labels.text.fill|color:0x3f5875',
];

const CLEAN_LIGHT_MAP_STYLES = [
  'feature:poi|visibility:off',
  'feature:transit|visibility:off',
  'feature:road|element:labels.icon|visibility:off',
  'feature:landscape|element:geometry|color:0xf3f5f8',
  'feature:water|element:geometry|color:0xd7e6f5',
  'feature:road.highway|element:geometry|color:0xe2e8f0',
  'feature:road.arterial|element:geometry|color:0xffffff',
  'element:labels.text.fill|color:0x475569',
];

function isHttpsRequest(req) {
  if (process.env.K_SERVICE) return true;
  if (req.secure) return true;
  const xfProto = (req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  return xfProto === 'https';
}

function buildHtmlCsp(nonce, includeUpgradeInsecure) {
  const directives = [
    "default-src 'self'",
    `script-src 'nonce-${nonce}' 'strict-dynamic' https: 'unsafe-eval' blob:`,
    `style-src-elem 'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.googleusercontent.com https://*.ggpht.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    'frame-src https://*.google.com',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ];
  if (includeUpgradeInsecure) {
    directives.push('upgrade-insecure-requests');
  }
  return directives.join('; ');
}

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function parseStrictNumber(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!STRICT_DECIMAL_RE.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function parseOptionalStrictNumber(raw, fallback) {
  if (raw === undefined) return fallback;
  return parseStrictNumber(raw);
}

function createRateLimiter({ windowMs, maxPerIp, maxGlobal, maxEntries }) {
  const ipBuckets = new Map();
  let globalBucket = { count: 0, resetAt: Date.now() + windowMs };

  function pruneExpired(now) {
    for (const [key, bucket] of ipBuckets) {
      if (now >= bucket.resetAt) {
        ipBuckets.delete(key);
      }
    }
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    if (now >= globalBucket.resetAt) {
      globalBucket = { count: 0, resetAt: now + windowMs };
    }

    if (globalBucket.count >= maxGlobal) {
      const retryAfter = Math.max(1, Math.ceil((globalBucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    let bucket = ipBuckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      if (ipBuckets.size >= maxEntries) {
        pruneExpired(now);
      }
      if (ipBuckets.size >= maxEntries) {
        const oldestKey = ipBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          ipBuckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
      ipBuckets.set(ip, bucket);
    }

    if (bucket.count >= maxPerIp) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
    }

    globalBucket.count += 1;
    bucket.count += 1;
    return next();
  };
}

function sameOriginGuard(req, res, next) {
  const secFetchSite = req.get('sec-fetch-site');
  if (typeof secFetchSite === 'string' && secFetchSite.trim().toLowerCase() === 'cross-site') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(403).json({ error: 'Cross-site requests are not allowed.' });
  }

  const origin = req.get('origin');
  if (typeof origin === 'string' && origin.trim() !== '') {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
    if (
      parsed.origin === 'null' ||
      !parsed.host ||
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    ) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({ error: 'Invalid request origin.' });
    }
    const expectedProtocol = isHttpsRequest(req) ? 'https:' : 'http:';
    const reqHost = (req.get('host') || '').trim().toLowerCase();
    if (parsed.protocol !== expectedProtocol || !reqHost || parsed.host.toLowerCase() !== reqHost) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(403).json({ error: 'Request origin mismatch.' });
    }
  }

  return next();
}

async function readResponseWithCap(response, maxBytes) {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      return { ok: false, reason: 'too-large' };
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      return { ok: false, reason: 'too-large' };
    }
    return { ok: true, buffer: buf };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: 'too-large' };
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: 'read-error' };
  }

  return { ok: true, buffer: Buffer.concat(chunks, total) };
}

// Companion HTTP security headers applied to every response (COEP intentionally omitted for Google Maps tiles)
app.use((_req, res, next) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  next();
});

// Reject malformed percent-encoding sequences (e.g. /%c0%af) with a clean 400
app.use((req, res, next) => {
  const rawPath = (req.originalUrl || req.url || '').split('?')[0];
  try {
    decodeURIComponent(rawPath);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    const lowerRawPath = rawPath.toLowerCase();
    if (lowerRawPath === '/api' || lowerRawPath.startsWith('/api/')) {
      return res.status(400).json({ error: 'Bad request.' });
    }
    return res.status(400).type('text/plain').send('Bad request.');
  }
  return next();
});

const proxyRateLimiter = createRateLimiter({
  windowMs: RATE_WINDOW_MS,
  maxPerIp: RATE_LIMIT_PER_IP,
  maxGlobal: RATE_LIMIT_GLOBAL,
  maxEntries: RATE_LIMIT_MAX_ENTRIES,
});

app.get('/api/health', (_req, res) => {
  const serverKeySet = Boolean(process.env.GOOGLE_MAPS_API_KEY);
  const geocodeEnabled = process.env.ENABLE_GEOCODE_PROXY === 'true';
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    status: 'ok',
    staticMapConfigured: serverKeySet,
    geocodeConfigured: serverKeySet && geocodeEnabled,
  });
});

// Narrow, fixed-purpose proxy for Google Maps Static API (used for CORS-clean Canvas video export)
app.get('/api/static-map', sameOriginGuard, proxyRateLimiter, async (req, res) => {
  const lat = parseStrictNumber(req.query.lat);
  const lng = parseStrictNumber(req.query.lng);
  const zoom = parseStrictNumber(req.query.zoom);

  if (lat === null || Math.abs(lat) > 90 || lng === null || Math.abs(lng) > 180) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Valid lat (-90..90) and lng (-180..180) are required.' });
  }
  if (Math.abs(lat) > 85.05) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Static map latitude must be within Web Mercator bounds (-85.05..85.05).' });
  }
  if (zoom === null || !Number.isInteger(zoom) || zoom < 1 || zoom > 21) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Valid integer zoom (1..21) is required.' });
  }

  const widthRaw = parseOptionalStrictNumber(req.query.width, 640);
  const heightRaw = parseOptionalStrictNumber(req.query.height, 360);
  if (widthRaw === null || heightRaw === null) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Invalid width or height parameter.' });
  }
  const width = Math.min(Math.max(Math.round(widthRaw), 100), 640);
  const height = Math.min(Math.max(Math.round(heightRaw), 100), 640);

  let scale = '2';
  if (req.query.scale !== undefined) {
    if (req.query.scale !== '1' && req.query.scale !== '2') {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(400).json({ error: 'Invalid scale parameter (expected 1 or 2).' });
    }
    scale = req.query.scale;
  }

  let maptype = 'roadmap';
  if (req.query.maptype !== undefined) {
    if (typeof req.query.maptype !== 'string' || !ALLOWED_MAP_TYPES.has(req.query.maptype)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(400).json({ error: 'Invalid maptype parameter.' });
    }
    maptype = req.query.maptype;
  }

  let theme = 'dark';
  if (req.query.theme !== undefined) {
    if (typeof req.query.theme !== 'string' || !ALLOWED_THEMES.has(req.query.theme)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(400).json({ error: 'Invalid theme parameter (expected dark, light, or none).' });
    }
    theme = req.query.theme;
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({
      error: 'Server GOOGLE_MAPS_API_KEY is not configured. Using offline studio grid backdrop.',
    });
  }

  const u = new URL('https://maps.googleapis.com/maps/api/staticmap');
  u.searchParams.set('center', `${lat.toFixed(6)},${lng.toFixed(6)}`);
  u.searchParams.set('zoom', String(Math.round(zoom)));
  u.searchParams.set('size', `${width}x${height}`);
  u.searchParams.set('scale', scale);
  u.searchParams.set('format', 'png');
  u.searchParams.set('maptype', maptype);
  u.searchParams.set('key', apiKey);

  if (maptype === 'roadmap') {
    const styles = theme === 'light' ? CLEAN_LIGHT_MAP_STYLES : theme === 'dark' ? DARK_MAP_STYLES : [];
    for (const s of styles) {
      u.searchParams.append('style', s);
    }
  }

  try {
    const upstream = await fetch(u.toString(), {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel?.().catch(() => {});
      res.setHeader('Cache-Control', 'no-store');
      const status = upstream.status === 403 ? 403 : upstream.status === 429 ? 429 : 502;
      return res.status(status).json({
        error: 'Unable to fetch static map backdrop.',
      });
    }

    const rawContentType = upstream.headers.get('content-type') || '';
    const mimeType = rawContentType.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
      await upstream.body?.cancel?.().catch(() => {});
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ error: 'Unexpected response format from static map upstream.' });
    }

    const result = await readResponseWithCap(upstream, MAX_STATIC_MAP_BYTES);
    if (!result.ok) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({
        error:
          result.reason === 'too-large'
            ? 'Static map response exceeded allowed size.'
            : 'Failed to read static map response.',
      });
    }

    res.setHeader('Content-Type', mimeType);
    // Keep cache short & private (never persist map tiles permanently)
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(result.buffer);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'Failed to reach Google Maps Static API.' });
  }
});

// Narrow, fixed-purpose proxy for Geocoding v4 (disabled unless explicitly opted in)
app.get('/api/geocode', (req, res, next) => {
  if (process.env.ENABLE_GEOCODE_PROXY !== 'true') {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'Not found.' });
  }
  return next();
}, sameOriginGuard, proxyRateLimiter, async (req, res) => {
  const latProvided = req.query.lat !== undefined;
  const lngProvided = req.query.lng !== undefined;
  const addressRaw = req.query.address;

  let url;
  if (latProvided || lngProvided) {
    const lat = parseStrictNumber(req.query.lat);
    const lng = parseStrictNumber(req.query.lng);
    if (lat === null || Math.abs(lat) > 90 || lng === null || Math.abs(lng) > 180) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(400).json({ error: 'Valid lat (-90..90) and lng (-180..180) are required.' });
    }
    const u = new URL('https://geocode.googleapis.com/v4/geocode/location');
    u.searchParams.set('location.latitude', String(lat));
    u.searchParams.set('location.longitude', String(lng));
    url = u.toString();
  } else if (typeof addressRaw === 'string' && addressRaw.trim().length > 0 && addressRaw.trim().length <= 300) {
    const u = new URL('https://geocode.googleapis.com/v4/geocode/address');
    u.searchParams.set('address.addressLines', addressRaw.trim());
    url = u.toString();
  } else {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).json({ error: 'Provide either lat & lng or address (1-300 chars).' });
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'Missing GOOGLE_MAPS_API_KEY on server.' });
  }

  res.setHeader('Cache-Control', 'no-store');
  try {
    const resp = await fetch(url, {
      redirect: 'error',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'results.placeId,results.formattedAddress,results.location',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      await resp.body?.cancel?.().catch(() => {});
      const status = resp.status === 403 ? 403 : resp.status === 429 ? 429 : 502;
      return res.status(status).json({ error: 'Geocoding request failed.' });
    }
    const result = await readResponseWithCap(resp, MAX_GEOCODE_BYTES);
    if (!result.ok) {
      return res.status(502).json({
        error:
          result.reason === 'too-large'
            ? 'Geocoding response exceeded allowed size.'
            : 'Failed to read geocoding response.',
      });
    }
    let data;
    try {
      data = JSON.parse(result.buffer.toString('utf8'));
    } catch {
      return res.status(502).json({ error: 'Invalid response from geocoding upstream.' });
    }
    return res.status(200).json(data);
  } catch {
    return res.status(502).json({ error: 'Failed to reach Google Geocoding API.' });
  }
});

// Terminal JSON 404 for unmatched /api/* routes
app.use('/api', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).json({ error: 'Not found.' });
});

// Built Vite SPA & cached nonce-injecting HTML template
const distDir = path.join(__dirname, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');
let cachedIndexHtml = null;
let cachedIndexMtimeMs = -1;

function loadIndexHtmlTemplate() {
  const stat = fs.statSync(indexHtmlPath);
  if (cachedIndexHtml === null || stat.mtimeMs !== cachedIndexMtimeMs) {
    cachedIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
    cachedIndexMtimeMs = stat.mtimeMs;
  }
  return cachedIndexHtml;
}

function injectNonceIntoHtml(html, nonce) {
  let out = html.replace(/<head([^>]*)>/i, `<head$1>\n    <style nonce="${nonce}"></style>`);
  out = out.replace(/<script\b(?![^>]*(?<![\w-])nonce=)([^>]*)>/gi, `<script nonce="${nonce}"$1>`);
  out = out.replace(
    /<link\b(?=[^>]*\brel=["']stylesheet["'])(?![^>]*(?<![\w-])nonce=)([^>]*)>/gi,
    `<link nonce="${nonce}"$1>`
  );
  return out;
}

function sendHtml(req, res) {
  let template;
  try {
    template = loadIndexHtmlTemplate();
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).type('text/plain').send('Service temporarily unavailable.');
  }

  const nonce = crypto.randomBytes(16).toString('base64');
  const html = injectNonceIntoHtml(template, nonce);
  res.setHeader('Content-Security-Policy', buildHtmlCsp(nonce, isHttpsRequest(req)));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (req.method === 'HEAD') {
    return res.status(200).end();
  }
  return res.status(200).send(html);
}

// Block dotfiles, traversal segments, and intercept normalized / or /index.html BEFORE express.static
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const rawPath = (req.originalUrl || req.url || '').split('?')[0];
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(400).type('text/plain').send('Bad request.');
  }

  if (
    /\/\.[^/]/.test(req.path) ||
    req.path === '/.' ||
    req.path.includes('..') ||
    decodedPath.includes('..') ||
    /\\/.test(decodedPath) ||
    /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(rawPath) ||
    /\/(?:\.|%2e)/i.test(rawPath)
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).type('text/plain').send('Not found.');
  }

  const collapsed = decodedPath.replace(/\/{2,}/g, '/');
  const normalized = path.posix.normalize(collapsed);
  const lowerNormalized =
    normalized.length > 1 ? normalized.replace(/\/+$/, '').toLowerCase() : normalized.toLowerCase();

  if (lowerNormalized === '/' || lowerNormalized === '/index.html') {
    return sendHtml(req, res);
  }
  if (lowerNormalized.endsWith('.html')) {
    if (lowerNormalized.startsWith('/assets/')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Not found.');
    }
    return sendHtml(req, res);
  }
  return next();
});

// Immutable hashed assets
app.use(
  '/assets',
  express.static(path.join(distDir, 'assets'), {
    maxAge: '1y',
    immutable: true,
    dotfiles: 'ignore',
    index: false,
    redirect: false,
  })
);

// Remaining non-HTML static files in dist/ without serving un-nonced index.html
app.use(
  express.static(distDir, {
    dotfiles: 'ignore',
    index: false,
    redirect: false,
  })
);

// SPA fallback with case-insensitive missing-asset protection
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if ((req.path || '').toLowerCase().startsWith('/assets/')) return next();
  return sendHtml(req, res);
});

// Terminal 404 for unhandled non-API paths
app.use((_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(404).type('text/plain').send('Not found.');
});

// Terminal error handler — never expose stack traces, paths, or raw error messages
app.use((err, req, res, next) => {
  const isBadRequest =
    err instanceof URIError ||
    err?.status === 400 ||
    err?.statusCode === 400 ||
    err?.type === 'entity.parse.failed';
  const status = isBadRequest ? 400 : 500;
  const message = isBadRequest ? 'Bad request.' : 'Internal server error.';
  if (res.headersSent) return next(err);
  res.setHeader('Cache-Control', 'no-store');
  const lowerReqPath = (req.path || '').toLowerCase();
  if (lowerReqPath === '/api' || lowerReqPath.startsWith('/api/')) {
    return res.status(status).json({ error: message });
  }
  return res.status(status).type('text/plain').send(message);
});

const portArg = process.argv.find((a) => a.startsWith('--port='))?.split('=')[1];
const rawPort = process.env.PORT !== undefined && process.env.PORT !== '' ? process.env.PORT : portArg;
const parsedPort = rawPort !== undefined && rawPort !== '' ? Number(rawPort) : 8080;
const port = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

const server = app.listen(port, host, () => {
  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : port;
  console.log(`VISUALIZER server listening on http://${host}:${actualPort}`);
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 20_000;

function shutdown() {
  server.close(() => {
    process.exit(0);
  });
  server.closeIdleConnections?.();
  setTimeout(() => {
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
