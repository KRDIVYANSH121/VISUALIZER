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
app.use(express.json({ limit: '10kb' }));

const ALLOWED_MAP_TYPES = new Set(['roadmap', 'satellite', 'hybrid', 'terrain']);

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

app.get('/api/health', (_req, res) => {
  const serverKeySet = Boolean(process.env.GOOGLE_MAPS_API_KEY);
  res.json({
    status: 'ok',
    staticMapConfigured: serverKeySet,
    geocodeConfigured: serverKeySet,
  });
});

// Narrow, fixed-purpose proxy for Google Maps Static API (used for CORS-clean Canvas video export)
app.get('/api/static-map', async (req, res) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      error: 'Server GOOGLE_MAPS_API_KEY is not configured. Using offline studio grid backdrop.',
    });
  }

  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const zoom = Number(req.query.zoom);
  const width = Math.min(Math.max(Math.round(Number(req.query.width) || 640), 100), 640);
  const height = Math.min(Math.max(Math.round(Number(req.query.height) || 360), 100), 640);
  const scale = req.query.scale === '1' ? '1' : '2';
  const maptype = ALLOWED_MAP_TYPES.has(String(req.query.maptype)) ? String(req.query.maptype) : 'roadmap';
  const theme = String(req.query.theme || 'dark');

  if (!Number.isFinite(lat) || Math.abs(lat) > 85.05 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
    return res.status(400).json({ error: 'Valid lat (-85..85) and lng (-180..180) are required.' });
  }
  if (!Number.isFinite(zoom) || zoom < 1 || zoom > 20) {
    return res.status(400).json({ error: 'Valid zoom (1..20) is required.' });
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
      signal: AbortSignal.timeout(12000),
    });
    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '');
      const status = upstream.status === 403 ? 403 : upstream.status === 429 ? 429 : 502;
      return res.status(status).json({
        error: `Google Maps Static API returned HTTP ${upstream.status}${text ? `: ${text.slice(0, 180)}` : ''}`,
      });
    }
    const contentType = upstream.headers.get('content-type') || 'image/png';
    if (!contentType.startsWith('image/')) {
      return res.status(502).json({ error: 'Unexpected non-image response from Maps Static API.' });
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    // Keep cache short & private (never persist map tiles permanently)
    res.setHeader('Cache-Control', 'private, max-age=3600');
    return res.status(200).send(buf);
  } catch {
    return res.status(502).json({ error: 'Failed to reach Google Maps Static API.' });
  }
});

// Narrow, fixed-purpose proxy for Geocoding v4 (optional stop labeling)
app.get('/api/geocode', async (req, res) => {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'Missing GOOGLE_MAPS_API_KEY on server.' });
  }

  const latRaw = req.query.lat;
  const lngRaw = req.query.lng;
  const address = typeof req.query.address === 'string' ? req.query.address.trim() : '';

  let url;
  if (latRaw !== undefined && lngRaw !== undefined) {
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'Valid lat and lng required.' });
    }
    const u = new URL('https://geocode.googleapis.com/v4/geocode/location');
    u.searchParams.set('location.latitude', String(lat));
    u.searchParams.set('location.longitude', String(lng));
    url = u.toString();
  } else if (address && address.length <= 300) {
    const u = new URL('https://geocode.googleapis.com/v4/geocode/address');
    u.searchParams.set('address.addressLines', address);
    url = u.toString();
  } else {
    return res.status(400).json({ error: 'Provide either lat & lng or address (1-300 chars).' });
  }

  try {
    const resp = await fetch(url, {
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'results.placeId,results.formattedAddress,results.location',
      },
      signal: AbortSignal.timeout(8000),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return res.status(resp.status).json({ error: data?.error?.message ?? 'Geocoding API error.' });
    }
    return res.status(200).json(data);
  } catch {
    return res.status(502).json({ error: 'Failed to reach Google Geocoding API.' });
  }
});

// Serve built Vite app
const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distDir, 'index.html'), (err) => {
    if (err) next();
  });
});

const portArg = process.argv.find((a) => a.startsWith('--port='))?.split('=')[1];
const port = Number(process.env.PORT || portArg) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
app.listen(port, host, () => {
  console.log(`VISUALIZER server listening on http://localhost:${port}`);
});
