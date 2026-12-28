# VISUALIZER

An interactive **Google Maps & Canvas JSON Timeline Map Visualizer** that turns your location history JSON files into smooth, cinematic animated videos (**MP4 / WebM**) and high-resolution **PNG snapshots** right in your browser.

## Features

- **Universal JSON Timeline Parser (100% Client-Side for Privacy)**
  - Google Maps On-Device **`Timeline.json`** (`semanticSegments`, `timelinePath`, `visit`, `activity`)
  - Google Takeout **`Records.json`** (`locations` with `latitudeE7` / `longitudeE7`)
  - Google Takeout **Semantic Location History** (`timelineObjects`, `activitySegment`, `placeVisit`)
  - **GeoJSON** (`FeatureCollection`, `Feature`, `LineString`, `MultiPoint`, `Point`)
  - **Generic JSON arrays** (`[{ lat, lng, timestamp, mode, label }]`)
  - Built-in **Synthetic GPS Test Track** for instant preview without uploading personal data
- **Google Maps Integration (Two-Key Architecture)**
  - **Interactive Map Mode** powered by `@vis.gl/react-google-maps` with `AdvancedMarker`, progressive glowing polylines, stop info windows, and camera follow mode
  - **Video Studio Mode** fetches CORS-clean Google Maps Static API backdrops through the bundled `server.js` proxy (preserving Google watermark/attribution) and aligns timeline coordinates with Web Mercator pixel accuracy
  - Supports **Dark Cinema**, **Clean Light**, **Satellite**, **Hybrid**, **Terrain**, and **Minimal Vector Grid (Offline)** backdrops
- **Video Rendering & Export**
  - Aspect presets: `16:9 HD (1280×720)`, `16:9 Full HD (1920×1080)`, `9:16 Vertical (720×1280)`, and `1:1 Square (1080×1080)`
  - Trail modes: **Full Glow**, **Soft Fade**, and **Comet Tail**
  - Optional activity color-coding (Walking, Cycling, Driving, Transit, Flight), visit checkpoint blooms, live telemetry HUD (date, distance, speed, mode), custom title/subtitle, and progress bar
  - Exports directly via browser `MediaRecorder` (`MP4/H.264` where supported, otherwise `WebM VP9/VP8`) plus instant **PNG** frame snapshots

## Quick Start

### 1. Install dependencies

```bash
npm install
# or with Bun
bun install
```

### 2. Configure Google Maps API Keys (Optional — offline grid works without keys)

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Fill in your restricted keys:

- `VITE_GOOGLE_MAPS_API_KEY` — Browser/Client key restricted by HTTP referrer to **Maps JavaScript API**
- `VITE_GOOGLE_MAPS_MAP_ID` — Cloud Map ID or `DEMO_MAP_ID`
- `GOOGLE_MAPS_API_KEY` — Server-only key (never prefix with `VITE_`) restricted by server IP to **Maps Static API** and **Geocoding API**

> Never commit `.env` with real API keys. Restrict your keys in [Google Cloud Console](https://console.cloud.google.com/google/maps-apis/credentials?utm_campaign=gmp_git_agentskills_v1).

### 3. Run in development

Start the backend proxy and Vite dev server in separate terminals:

```bash
npm run server   # http://localhost:3001 (/api/static-map, /api/geocode)
npm run dev      # http://localhost:5173
```

### 4. Production build & run

```bash
npm run build
npm start        # Serves dist/ and /api/* on PORT (default 8080)
```

## Privacy

Uploaded JSON timeline files are parsed **entirely in your browser**. Coordinates are not uploaded to any third-party database. When using Google Maps Static API backdrops, only the computed bounding viewport center and zoom level are requested through the local `/api/static-map` proxy to retrieve the map backdrop image.

## Legal & Terms Notice

- Usage of Google Maps Platform products and services may incur costs against your Google Cloud project billing account.
- Restrict your API keys (HTTP referrers for client keys, IP restrictions for server keys, and designated APIs): https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys
- Use of Google Maps features is subject to the [Google Maps Platform Terms of Service](https://cloud.google.com/maps-platform/terms?utm_campaign=gmp_git_agentskills_v1) and applicable regional terms (including Prohibited Territories).
