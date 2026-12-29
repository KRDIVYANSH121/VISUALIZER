# Project: VISUALIZER

## Architecture
- **Frontend (React 19 + TypeScript + Vite 6)**:
  - **Domain & Theme Core (`src/types/timeline.ts`, `src/lib/theme.ts`)**: Shared types and single-source-of-truth dark navy/charcoal + electric cyan/violet/warm amber design tokens, typography stacks (`Space Grotesk`, `JetBrains Mono` 400–700), and semantic mode mappings.
  - **Pure Geo, Parsing & Graph Layer (`src/lib/timelineParser.ts`, `src/lib/mercator.ts`, `src/lib/networkGraph.ts`)**: Hardened client-side parser for 5+ timeline schemas, Web Mercator + Isometric 3D projection helpers, and derived interconnected `NetworkNode[]` / `NetworkEdge[]` topology graph.
  - **Rendering & Export Layer (`src/lib/videoRenderer.ts`, `src/lib/videoExporter.ts`, `src/components/VideoStudioCanvas.tsx`, `src/components/IsometricOfflineCanvas.tsx`)**: CORS-clean Canvas 2D renderer supporting **Isometric 3D** & **Flat 2D** modes, multi-pass neon pathways + animated data-packet pulses, elevated glowing node pillars, depth-of-field tilt-shift haze/vignette, glassmorphic telemetry + active stop popup cards, DPR scaling, `document.fonts.ready` gating, and `MediaRecorder` MP4/WebM + PNG snapshot export. Interactive offline fallback canvas mirrors the same aesthetic when no Maps key is configured or auth fails.
  - **Interactive Google Maps 3D Layer (`src/components/InteractiveGoogleMap.tsx`)**: `@vis.gl/react-google-maps` with `renderingType="VECTOR"` + `DEMO_MAP_ID` default, programmatic `tilt`/`heading` (`3D Isometric Dark` preset alongside `Earth Hybrid`, `Satellite`, `Terrain`), segmented per-mode neon polylines + outer glow halos, network arcs, dark glassmorphic floating location popup card, camera follow mode, and graceful fallback slot.
  - **Floating Glassmorphic Cockpit UI (`src/App.tsx`, `src/main.tsx`, `src/index.css`, `src/components/{ErrorBoundary,DropZoneModal,TopBar,StatsRibbon,ControlsSidebar,PlaybackBar}.tsx`, `src/hooks/{useBackdropImage,usePlaybackLoop}.ts`)**: Modular full-bleed viewport cockpit with floating glassmorphic panels, keep-alive map mount, accessible modal & focus management, `prefers-reduced-motion` support, responsive layouts (desktop, tablet `<= 920px`, mobile `<= 560px`).
- **Backend (Express 5, `server.js`)**:
  - Static host for `dist/` + narrow fixed-origin `/api/static-map` proxy (optional `/api/geocode` disabled unless `ENABLE_GEOCODE_PROXY=true`).
  - Zero-dependency hardening: `x-powered-by` disabled, `trust proxy` (`1` on `K_SERVICE`), strict **per-request nonce CSP** (auto-propagated by `@googlemaps/js-api-loader`), full companion security headers (`HSTS`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `CORP`), bounded in-memory rate limiting, same-origin guard, strict input/output validation, generic error messages, JSON 404 for `/api/*`, terminal error handler, HTTP timeouts, `SIGTERM` graceful shutdown.
- **Data Flow**:
  `JSON Timeline File / Synthetic Demo Track` → `timelineParser.ts` (validated/sanitized) → `ParsedTimeline` → `networkGraph.ts` → `{ nodes, edges }` → simultaneously feeds `InteractiveGoogleMap.tsx` (3D Vector Google Map + glassmorphic popup), `IsometricOfflineCanvas.tsx` (interactive fallback), and `VideoStudioCanvas.tsx` / `videoExporter.ts` (Canvas 2D Isometric 3D + optional `/api/static-map` backdrop).

## Code Layout
```
/home/antigravity/KRDIVYANSH121/VISUALIZER/
├── .env                         # LOCAL ONLY — NEVER read, print, or commit
├── .env.example                 # Safe env var documentation
├── .gitignore                   # Must ignore .env*, dist/, node_modules/, .agents/
├── .gcloudignore                # Must ignore .git/, .env*, node_modules/, .agents/, *.map, etc.
├── index.html                   # Dark color-scheme, Space Grotesk + JetBrains Mono (400-700)
├── package.json                 # Bun/Node scripts (build, typecheck, start, test:unit, check:server)
├── server.js                    # Hardened Express 5 server + nonce CSP + /api/static-map proxy
├── tsconfig.json                # Strict TS config for src/
├── vite.config.ts               # Vite 6 config (sourcemap: false, dev /api proxy)
├── src/
│   ├── main.tsx                 # Mounts ErrorBoundary -> App
│   ├── App.tsx                  # Orchestrated cockpit shell (decomposed)
│   ├── index.css                # Deep navy/charcoal glassmorphic design system & responsive rules
│   ├── types/
│   │   └── timeline.ts          # Domain, network graph & video export types
│   ├── hooks/
│   │   ├── useBackdropImage.ts  # /api/static-map fetch, eager promise, blob URL cleanup
│   │   └── usePlaybackLoop.ts   # rAF playback loop with reduced-motion handling
│   ├── lib/
│   │   ├── theme.ts             # Shared navy/charcoal/cyan/violet/amber tokens & fonts
│   │   ├── mercator.ts          # Web Mercator + Isometric 3D projection math
│   │   ├── networkGraph.ts      # Interconnected DataNode & DataEdge graph builder
│   │   ├── timelineParser.ts    # Hardened multi-format JSON timeline parser + synthetic track
│   │   ├── videoRenderer.ts     # Batched Isometric 3D & Flat 2D neon Canvas renderer + DoF + HUD
│   │   └── videoExporter.ts     # Fonts-gated MediaRecorder MP4/WebM & PNG export with safe abort
│   └── components/
│       ├── ErrorBoundary.tsx    # React error boundary fallback
│       ├── TopBar.tsx           # Floating glassmorphic header & mode tabs
│       ├── StatsRibbon.tsx      # Floating glassmorphic telemetry ribbon
│       ├── ControlsSidebar.tsx  # Collapsible glassmorphic inspector (all stops, export, style, title, modes)
│       ├── PlaybackBar.tsx      # Floating glassmorphic playback dock with stop ticks & speed
│       ├── DropZoneModal.tsx    # Accessible hardened JSON drop/import modal
│       ├── InteractiveGoogleMap.tsx  # 3D Vector Google Maps + per-mode neon paths + glass popup
│       ├── VideoStudioCanvas.tsx     # DPR-aware Video Studio canvas preview
│       └── IsometricOfflineCanvas.tsx # Interactive offline isometric 3D fallback canvas
└── tests/
    ├── unit/                    # bun test unit suites (mercator, parser, networkGraph, server security)
    └── e2e/                     # Python Playwright + Chrome 158 opaque-box E2E suite (Tiers 1-4)
```

## Feature Inventory
Every Survey feature from Explorers 1, 2, and 3 is assigned to a milestone (none unassigned).

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | Repo & Cloud Run Ignore Hygiene | Add `.agents/` to `.gitignore` and `.gcloudignore`; add `node_modules/` to `.gcloudignore` (keep `dist/` uploadable for current pre-built deploy) | M1 | E1 HYG-02/03, E3 SEC-07 |
| F2 | HTTP Security Headers & Nonce CSP | Zero-dep `server.js` middleware: HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `CORP`, per-request nonce CSP compatible with Google Maps JS API, fonts, `blob:` images/video/workers | M1 | E1 HYG-04, E3 F-SEC-01 |
| F3 | Express 5 Server Hardening | Disable `x-powered-by`, `trust proxy: 1` on `K_SERVICE`, remove unused `express.json()`, HTTP timeouts, `SIGTERM` graceful shutdown, `/api/*` JSON 404, terminal 4-arg error handler, `Cache-Control` split (`no-store` HTML/health, `immutable` `/assets/*`), accurate startup host log | M1 | E1 ARCH-03, E3 F-SEC-02 |
| F4 | Rate Limiting, Same-Origin Guard & Proxy Validation | Bounded `Map` rate limiter (`30/min` IP, `120/min` global) on `/api/static-map`, `Sec-Fetch-Site`/Origin check, disable unused `/api/geocode` unless `ENABLE_GEOCODE_PROXY=true`, non-empty numeric check, `theme` allowlist, PNG/JPEG/WEBP allowlist, 2 MB byte cap, generic upstream errors | M1 | E1 ARCH-06/07, E3 F-SEC-03/04 |
| F5 | Client Upload & Parser Security/Edge Cases | Hardened `timelineParser.ts` (raw iteration caps, label/address length caps + control/bidi stripping, `haversineKm` clamp, timestamp bounds, `Object.hasOwn`, GeoJSON `MultiLineString`, string coords, Unicode minus/NSEW, clearer accuracy error, clean `semanticType`, `placeId`) + 25 MB file size & ext/MIME guard on drop | M1 (parser), M4 (file guard) | E2 §2.5, E3 F-SEC-05 |
| F6 | Shared Theme Tokens & Font Setup | `src/lib/theme.ts` (deep navy, charcoal, electric cyan, violet, warm amber, WCAG AA text tokens), `index.html` (`color-scheme: dark`, `JetBrains Mono` weight `700`), `tabular-nums` font styling | M1 | E2 §2.2/3/7 |
| F7 | Isometric 3D Math & Network Graph Engine | Extend `src/lib/mercator.ts` with isometric 3D projection helpers + depth sort; create `src/lib/networkGraph.ts` (`buildNetworkGraph` → `NetworkNode[]`, `NetworkEdge[]`); extend `VideoExportConfig` in `src/types/timeline.ts` | M1 | E2 §3/7 |
| F8 | Unit Test Scripts & Baseline Suites | `package.json` `test:unit` (`bun test`) & `check:server` (`node --check server.js`); unit tests for `mercator`, `timelineParser`, `networkGraph`, and `server.js` security headers/validators | M1 | E1 HYG-06, E2 §8 |
| F9 | Isometric 3D Canvas Renderer & Neon Pathways | Upgrade `videoRenderer.ts`: batched trail strokes by mode color, Isometric 3D & Flat 2D modes, procedural isometric city/grid/contour/radar backdrop (or tilted Google Static backdrop), raised 3D glowing node pillars, curved quadratic Bezier arcs, multi-pass `lighter` bloom + animated energy pulses | M2 | E2 §3/4 #3-5 |
| F10 | Depth of Field & Glassmorphic Video HUD Cards | Atmospheric horizon haze, tilt-shift focus falloff/vignette focused on active beacon, glassmorphic telemetry card + speed sparkline + node-link counter + active stop popup card (works when `visits.length > 16`, label truncation, attribution margin) | M2 | E2 §3/4 #6,8,11 |
| F11 | Font-Gated DPR Video/PNG Export & Abort Cleanup | `document.fonts.ready` gate, DPR-aware `VideoStudioCanvas.tsx`, `durationSeconds` clamp `[2,60]`, `recorder.state !== 'inactive'` check, cancel end-hold timeout on abort, crisp PNG export | M2 | E2 §2.3 #10,12, E3 §4 |
| F12 | Interactive Offline Isometric 3D Fallback Canvas | `IsometricOfflineCanvas.tsx`: interactive pan/zoom/tilt, glowing nodes/arcs/moving beacon, hover/click dark glassmorphic stop popup card when Maps key is absent or `gm_authFailure` fires | M2 | E2 §2.3 #8, §4 #13 |
| F13 | Interactive Google Maps 3D Vector Upgrade | `InteractiveGoogleMap.tsx`: `renderingType="VECTOR"` with `DEMO_MAP_ID`, `tilt`/`heading` (`3D Isometric Dark` preset + 2D/3D toggle while keeping Earth Hybrid/Satellite/Terrain), per-mode segmented neon polylines + outer glow halos, incremental path updates (no 4,500-pt per-frame realloc), network arcs overlay | M3 | E2 §2.1/2.3 #3-4, §4 #3,10 |
| F14 | Dark Glassmorphic Map Pop-up & Sync Fix | Replace white `<InfoWindow>` with dark glassmorphic floating popup card (React JSX, sanitized, showing index, label, address, time, duration, coords, node degree); fix `manualVisit` blocking sidebar selection and scrub sync; accept `renderFallback` slot | M3 | E2 §2.3 #2, §4 #6,11 |
| F15 | App Decomposition, ErrorBoundary & Bug Fixes | Split `App.tsx` into `TopBar`, `StatsRibbon`, `ControlsSidebar`, `PlaybackBar`, `useBackdropImage`, `usePlaybackLoop`; add `ErrorBoundary` in `main.tsx`; fix export-from-default-view eager backdrop fetch; keep `<InteractiveGoogleMap>` mounted across view toggles; blob URL unmount revoke; show all stops (fix `.slice(0,12)` truncation); clarify playback stop/loop control | M4 | E1 HYG-07, E2 §2.3 #1,7,9,11-13 |
| F16 | Floating Glassmorphic Cockpit UI & Responsive CSS | `index.css` overhaul: deep navy/charcoal surfaces, cyan/violet/amber highlights, frosted glass panels (`backdrop-filter`), specular rim borders, coordinate reticle, speed sparkline, projection/arcs/DoF/popup controls, fix `<= 920px` collapsed-sidebar 290px void & stats/map-type overlap, add `<= 560px` phone breakpoint | M4 | E2 §2.3 #16, §4 #6-8 |
| F17 | Accessibility & Reduced Motion | `:focus-visible` on all controls, `prefers-reduced-motion: reduce` (pause autoplay & pulsing), `DropZoneModal` Escape/backdrop-close/focus-trap/`aria-describedby`, `aria-pressed`/`aria-current`/`aria-live="polite"`, WCAG AA contrast | M4 | E2 §2.4, §4 #14 |
| F18 | Opaque-Box E2E Test Suite (Tiers 1–4) | Python Playwright + Chrome 158 + HTTP security probe suite verifying all features, boundaries, security headers/CSP/rate-limit/404/error leaks, cross-feature combos, real-world scenarios, and desktop/tablet/mobile screenshots | E2E Track → Final | E1 §5, E2 §8, E3 §6 |
| F19 | External GCP Key Hygiene (User Action / No Auto-Mutation) | Report exact `SEC-02` finding (tighten Client Key HTTP referrer from `https://*.run.app/*` to exact origin) and `SEC-13` (Server Key `--allowed-ips` untouched pending user confirmation); do NOT modify GCP API key restrictions without user approval | Final Report | E3 F-SEC-06, ORIGINAL_REQUEST.md |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Hygiene, Server Security, Theme, Graph & Unit Tests | F1–F8 (`server.js`, ignores, `theme.ts`, `timeline.ts`, `mercator.ts`, `networkGraph.ts`, `timelineParser.ts`, `index.html`, `package.json`, `tests/unit/*`) | none | IN_PROGRESS (c96874f934fe5ea75705a96916017e33) |
| M2 | Isometric 3D Canvas Renderer, Export & Offline Fallback | F9–F12 (`videoRenderer.ts`, `videoExporter.ts`, `VideoStudioCanvas.tsx`, `IsometricOfflineCanvas.tsx`) | M1 | PLANNED |
| M3 | Google Maps 3D Vector & Glassmorphic Popup | F13–F14 (`InteractiveGoogleMap.tsx`) | M1 | PLANNED |
| M4 | Floating Glassmorphic Cockpit UI, Decomposition & A11y | F5 (file guard), F15–F17 (`App.tsx`, `main.tsx`, `index.css`, `ErrorBoundary.tsx`, `DropZoneModal.tsx`, `TopBar.tsx`, `StatsRibbon.tsx`, `ControlsSidebar.tsx`, `PlaybackBar.tsx`, `src/hooks/*`) | M1, M2, M3 | PLANNED |
| E2E | E2E Testing Track (Opaque-Box Tiers 1–4) | F18 (`TEST_INFRA.md`, `tests/e2e/*`, `TEST_READY.md`) | none (runs in parallel with M1–M4) | IN_PROGRESS (257c5874add17bfa901c2bfbe3bfee03) |
| FINAL | Final Milestone: Tiers 1–4 Pass + Tier 5 Hardening + Audit | Pass 100% E2E Tiers 1–4, Tier 5 adversarial hardening, whole-project Forensic Audit, F19 report | M4, E2E | PLANNED |

## Interface Contracts

### `src/lib/theme.ts` ↔ CSS / Canvas / Maps
```ts
export const THEME = {
  bg: {
    abyss: '#050811',
    navy: '#070d1c',
    charcoal: '#0e131f',
    elevated: '#141c2e',
    glass: 'rgba(13, 18, 32, 0.72)',
    glassStrong: 'rgba(9, 13, 24, 0.86)',
  },
  text: {
    primary: '#f1f5f9',
    secondary: '#cbd5e1',
    muted: '#94a3b8', // WCAG AA >= 4.5:1 on abyss/navy/charcoal
  },
  accent: {
    cyan: '#22d3ee',
    cyanSoft: '#38bdf8',
    violet: '#8b5cf6',
    violetSoft: '#a78bfa',
    amber: '#f59e0b',
    amberSoft: '#fbbf24',
    rose: '#f43f5e',
    emerald: '#10b981',
  },
  border: {
    subtle: 'rgba(148, 163, 184, 0.16)',
    glass: 'rgba(186, 230, 253, 0.22)',
    glowCyan: 'rgba(34, 211, 238, 0.45)',
    glowViolet: 'rgba(139, 92, 246, 0.42)',
    glowAmber: 'rgba(245, 158, 11, 0.42)',
  },
  fonts: {
    sans: '"Space Grotesk", system-ui, -apple-system, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
  },
} as const;
```

### `src/types/timeline.ts` ↔ `src/lib/networkGraph.ts` ↔ Renderers
```ts
export type NetworkNodeKind = 'origin' | 'hub' | 'stop' | 'destination';

export interface NetworkNode {
  id: string;
  index: number;
  lat: number;
  lng: number;
  label: string;
  address?: string;
  startTime: number;
  endTime: number;
  durationMinutes: number;
  elevation: number; // 0.15..1.0 scaled by dwell time / degree
  degree: number;
  accentColor: string;
  kind: NetworkNodeKind;
}

export interface NetworkEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'chronological' | 'proximity' | 'return';
  weight: number; // 0..1
  color: string;
  arcHeight: number; // 0..1 for 3D Bezier curve
}

export interface NetworkGraph {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
}

export function buildNetworkGraph(timeline: ParsedTimeline): NetworkGraph;
```

### `src/lib/mercator.ts` — Isometric 3D Extension
```ts
export interface IsometricConfig {
  tiltDeg?: number;      // default 52
  rotationDeg?: number;  // default -28
  scaleX?: number;       // default 1
  scaleY?: number;       // default 0.56
  elevationPx?: number;  // max Z pillar height in px
}

export interface Point3D {
  x: number;
  y: number;
  depth: number;
}

export function projectIsometric(
  flatX: number,
  flatY: number,
  z: number,
  centerX: number,
  centerY: number,
  config?: IsometricConfig
): Point3D;
```

### `VideoExportConfig` Extensions (additive, backward-compatible defaults)
```ts
export type ViewProjection = 'isometric-3d' | 'flat-2d';
// Added to VideoExportConfig:
// viewProjection?: ViewProjection; // default 'isometric-3d'
// showNetworkArcs?: boolean;       // default true
// showDepthOfField?: boolean;      // default true
// showStopPopups?: boolean;        // default true
```

### `InteractiveGoogleMap.tsx` Props Contract (decoupled fallback)
- Keep all existing props backward compatible.
- Add optional props:
  - `networkGraph?: NetworkGraph;`
  - `viewProjection?: ViewProjection;`
  - `onViewProjectionChange?: (mode: ViewProjection) => void;`
  - `renderFallback?: (reason: 'missing-key' | 'auth-failure') => React.ReactNode;`
- Live map types: `'hybrid' | 'satellite' | 'roadmap' | 'terrain'` (`'roadmap'` paired with `renderingType="VECTOR"` + `colorScheme="DARK"` + `tilt: 52` + `heading: -24` serves as **3D Isometric Dark**).

### `IsometricOfflineCanvas.tsx` Props Contract
- Inputs: `timeline`, `networkGraph`, `progress`, `distanceUnit`, `activeVisitId`, `autoPopup`, `trailStyle`, `showNetworkArcs`, `showDepthOfField`, `onSelectVisit`, `statusReason?: 'missing-key' | 'auth-failure' | 'offline'`.

### `server.js` Security & API Contract
- `GET /api/health` → `200`, `Cache-Control: no-store`, `{ status: 'ok', staticMapConfigured: boolean, geocodeConfigured: boolean }`
- `GET /api/static-map` → `200 image/{png,jpeg,webp}` (≤2 MB) or `400/403/429/502/503` generic JSON error (never echoes upstream text).
- `GET /api/geocode` → `404` JSON unless `process.env.ENABLE_GEOCODE_PROXY === 'true'`.
- `GET /api/*` unmatched → `404 { error: 'Not found.' }` JSON.
- `GET /*` HTML → `200`, `Cache-Control: no-store`, fresh per-request base64 nonce in `Content-Security-Policy` AND `<script nonce>`, `<link nonce>`, leading `<style nonce></style>`.
