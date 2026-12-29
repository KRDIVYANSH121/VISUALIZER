# VISUALIZER — E2E Test Infrastructure (`TEST_INFRA.md`)

**Scope**: Opaque-box, requirement-driven end-to-end verification suite covering every user-facing feature and security requirement in `PROJECT.md` (**F1–F18**; **F19** is excluded because it is an external GCP Console user action with no automated mutation allowed).

---

## 1. Execution & Safety Architecture

- **Canonical runner**: `python3 tests/e2e/run_e2e.py --tier <1|2|3|4|all> [--smoke] [--artifacts-dir <path>] [--keep-artifacts] [--json-report <path>]`
- **Zero-install runtime**:
  - Python `playwright` (`1.65.2`, `sync_api`)
  - Preinstalled `/usr/bin/google-chrome` (`158.0.8127.36`) launched headless via `executable_path` (no browser download)
  - Python stdlib `http.client` / `urllib.request` / `subprocess` / `socket` / `tempfile` / `unittest`
- **Local ephemeral server lifecycle (NEVER hits live Cloud Run)**:
  - Finds an unused ephemeral port on `127.0.0.1`.
  - Spawns `NODE_ENV=production node server.js --port=<ephemeral>` serving the local `dist/` directory.
  - Passes a clean minimal environment (`PATH`, `HOME`, `NODE_ENV=production`) with **no** `GOOGLE_MAPS_API_KEY` and **no** `ENABLE_GEOCODE_PROXY`, ensuring zero upstream billing calls, deterministic `staticMapConfigured: false` & `geocodeConfigured: false`, and testing the disabled `/api/geocode` default.
  - For any test needing to exercise `server.js` proxy validation against an upstream mock or rate-limiting behavior, tests hit the local ephemeral server directly — never Google APIs or Cloud Run.
  - Guarantees teardown (`terminate()` → `wait(timeout)` → `kill()` fallback) in `finally` / `tearDownClass` / `atexit` so zero orphaned `node` or `chrome` processes remain.
- **Deterministic external network isolation**:
  - Playwright installs `page.route(...)` interceptors that block/abort external requests to Google Maps JS / tile / static / fonts hosts (or fulfill fonts with empty `200` CSS where needed to avoid flakiness), **never** calling live Google Maps APIs.
  - Wait: tests verify that *same-origin* assets (`index.html`, `/assets/*.js`, `/assets/*.css`, `/api/*`) load with **zero** CSP violations and zero uncaught `pageerror` exceptions.
  - For the missing-key / auth-failure offline fallback test, external Maps JS loading is either absent or aborted/triggered with `window.gm_authFailure?.()`, confirming the interactive Isometric 3D Offline Canvas takes over cleanly.
- **Artifacts & Repo Cleanliness**:
  - Screenshots captured during Tier 4 / responsive checks default to a temporary directory (`tempfile.mkdtemp(prefix="visualizer_e2e_")`) that is deleted cleanly on exit unless `--keep-artifacts` or `--artifacts-dir` is explicitly requested.
  - Never stores test data, logs, or screenshots inside `.agents/teamwork/`.
  - Never reads, prints, or logs `.env` or any `AIza...` secret string.
- **Exit Codes**:
  - `0`: all selected tests passed.
  - `1`: one or more tests failed.
  - `2`: harness/prerequisite error (e.g., `dist/` missing, `node` missing, browser launch error).

---

## 2. File Layout (`tests/e2e/`)

```text
tests/e2e/
├── __init__.py          # Package marker
├── helpers.py           # Ephemeral server launcher, HTTP client, Playwright browser factory,
│                        # semantic locators, fixture generators, canvas pixel stats helpers
├── fixtures.py          # Opaque-box synthetic timeline payload generators (all 5+ formats,
│                        # boundary/malicious/unicode/antimeridian/multi-city datasets)
├── test_tier1.py        # Tier 1 — Feature Coverage (F1–F18 happy paths & visual tokens)
├── test_tier2.py        # Tier 2 — Boundary, Corner & Security Negative Tests
├── test_tier3.py        # Tier 3 — Cross-Feature Combinations
├── test_tier4.py        # Tier 4 — Real-World Application Scenarios (>= 6 workloads)
└── run_e2e.py           # Canonical CLI runner (--tier 1|2|3|4|all, --smoke, structured report)
```

---

## 3. Feature-to-Test Traceability Matrix (`PROJECT.md` F1–F18)

| Feature ID | Feature Name | Covered In | Verification Strategy (Opaque-Box) |
|---|---|---|---|
| **F1** | Repo & Cloud Run Ignore Hygiene | Tier 1 (`test_t1_ignore_hygiene`), Tier 2 (`test_t2_no_sourcemaps_in_dist`) | Verify `.gitignore` ignores `.agents/` and `.env`; `.gcloudignore` ignores `.agents/`, `node_modules/`, `.env*`; `dist/` contains no `.map` files. |
| **F2** | HTTP Security Headers & Nonce CSP | Tier 1 (`test_t1_security_headers_and_nonce`), Tier 2 (`test_t2_csp_nonce_uniqueness_and_directives`, `test_t2_same_origin_no_csp_violations`) | Assert `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy: same-origin`; verify CSP contains `nonce-`, `'strict-dynamic'`, `frame-ancestors 'none'`, `object-src 'none'`, `worker-src ... blob:`, `media-src ... blob:`; verify consecutive `GET /` responses issue distinct nonces matching `<script nonce>`, `<link nonce>`, `<style nonce>`. |
| **F3** | Express 5 Server Hardening | Tier 1 (`test_t1_server_hygiene_and_cache`), Tier 2 (`test_t2_path_traversal`, `test_t2_dotenv_blocked`, `test_t2_malformed_percent_encoding`, `test_t2_unknown_api_404_json`) | Verify `x-powered-by` absent; `Cache-Control: no-store` on HTML and `/api/health`; `immutable` long cache on `/assets/*`; path traversal & `/.env` leak nothing; `/%c0%af` leaks no stack trace (`at `, `node_modules`, `URIError`); `/api/does-not-exist` returns `404` JSON. |
| **F4** | Rate Limiting, Same-Origin Guard & Proxy Validation | Tier 1 (`test_t1_health_endpoint`), Tier 2 (`test_t2_geocode_disabled_404`, `test_t2_static_map_empty_coords`, `test_t2_static_map_out_of_range`, `test_t2_static_map_invalid_maptype`, `test_t2_static_map_invalid_theme`, `test_t2_static_map_cross_site_403`, `test_t2_static_map_rate_limit_429`) | Local server only! Confirm `/api/health` returns safe booleans only; `/api/geocode` returns `404` JSON; empty `lat`/`lng`/`zoom`, out-of-range coords, SSRF-like `maptype`, and invalid `theme` return `400` JSON (never upstream echo); `Sec-Fetch-Site: cross-site` returns `403`; >30 requests/min from same IP returns `429` with `Retry-After` header. |
| **F5** | Client Upload & Parser Security / Edge Cases | Tier 1 (`test_t1_import_all_five_formats`, `test_t1_synthetic_demo_load`), Tier 2 (`test_t2_malformed_json_rejected`, `test_t2_empty_json_rejected`, `test_t2_single_point_rejected`, `test_t2_oversized_upload_rejected`, `test_t2_xss_and_bidi_escaped`, `test_t2_antipodal_and_extreme_timestamps`, `test_t2_wrong_extension_drop_rejected`), Tier 4 (`test_t4_hostile_untrusted_upload`, `test_t4_international_antimeridian_multilinestring`) | Upload via file input & drag-and-drop across On-Device `semanticSegments`, Takeout `Records.json`, Takeout `timelineObjects`, GeoJSON (`FeatureCollection`/`LineString`/`MultiLineString`), generic array; assert >25 MB file is rejected without hanging/crashing; XSS (`<script>`, `<img onerror>`), bidi overrides (`\u202E`), and 5,000-char labels render harmlessly with zero script execution; antipodal coords & `timestamp: 1e20` produce no `NaN` or `Invalid Date` UI crash. |
| **F6** | Shared Theme Tokens & Font Setup | Tier 1 (`test_t1_dark_glassmorphic_theme_tokens`, `test_t1_color_scheme_and_typography`) | Assert dark navy/charcoal background luminance, cyan/violet/amber accent tokens present in computed/root CSS styles, `<meta name="color-scheme">` is `dark`, Google Fonts link includes `Space Grotesk` and `JetBrains Mono` weight `700`, `tabular-nums` applied to numeric telemetry readouts. |
| **F7** | Isometric 3D Math & Network Graph Engine | Tier 1 (`test_t1_video_studio_canvas_render`, `test_t1_sidebar_inspector_controls`), Tier 3 (`test_t3_geojson_studio_toggles_and_snapshot`), Tier 4 (`test_t4_multi_city_india_road_trip`) | Opaque-box verification that switching between `Isometric 3D` and `Flat 2D` alters rendered canvas pixel output meaningfully, and node/arc overlays reflect multi-stop topology. |
| **F8** | Unit Test Scripts & Baseline Suites | Tier 1 (`test_t1_package_scripts_present`) | Read-only check that `package.json` defines `test:unit` and `check:server`. (Unit tests themselves run via `bun test` in the build/unit track.) |
| **F9** | Isometric 3D Canvas Renderer & Neon Pathways | Tier 1 (`test_t1_video_studio_canvas_render`), Tier 3 (`test_t3_geojson_studio_toggles_and_snapshot`), Tier 4 (`test_t4_synthetic_demo_export_and_variance`) | Confirm `<canvas>` in Video Studio has non-zero dimensions, high pixel variance (not blank/monochrome), distinct pixel diffs when scrubbing playback and toggling projection (`Isometric 3D` vs `Flat 2D`), `Network Arcs`, and `Trail Style`. |
| **F10** | Depth of Field & Glassmorphic Video HUD Cards | Tier 1 (`test_t1_sidebar_inspector_controls`), Tier 3 (`test_t3_geojson_studio_toggles_and_snapshot`), Tier 4 (`test_t4_multi_city_india_road_trip`) | Verify `Depth of Field` and `Stop Popups` controls exist and affect canvas pixels when toggled; verify active stop labels/cards still render on datasets with >16 stops. |
| **F11** | Font-Gated DPR Video/PNG Export & Abort Cleanup | Tier 1 (`test_t1_png_snapshot_download`), Tier 3 (`test_t3_render_video_from_default_view`), Tier 4 (`test_t4_synthetic_demo_export_and_variance`) | Trigger PNG Snapshot and confirm download event produces a valid non-empty PNG (`\x89PNG` header, matching aspect dimensions). Trigger Render Video from default view (gracefully accepts either WebM/MP4 output or clear abort/cancel control in headless environments without codec support; verifies no crash or stuck UI). |
| **F12** | Interactive Offline Isometric 3D Fallback Canvas | Tier 1 (`test_t1_offline_isometric_fallback`), Tier 4 (`test_t4_offline_degraded_dashboard_showcase`) | With blocked/missing Maps JS key (or simulated `gm_authFailure`), verify the main stage renders an interactive `<canvas>` isometric 3D visualizer (non-zero, non-blank pixels) instead of only an amber alert box, supports selecting a stop or interacting with the canvas, and shows a dark glassmorphic popup card. |
| **F13** | Interactive Google Maps 3D Vector Upgrade | Tier 1 (`test_t1_mode_switcher`) | Verify mode switcher toggles cleanly between Map view (`Google Map`) and `Video Studio` without losing loaded timeline data or throwing console errors. (Live vector tiles are blocked in deterministic headless mode, so offline fallback handoff is verified alongside mode tab state.) |
| **F14** | Dark Glassmorphic Map Pop-up & Sync Fix | Tier 3 (`test_t3_sidebar_stop_updates_popup`), Tier 4 (`test_t4_multi_city_india_road_trip`) | Load multi-stop timeline; select Stop A then Stop B in sidebar (and scrub timeline); verify active popup card updates to show Stop B's label/details (does not stay stuck on Stop A) and uses dark background styling (not bright white chrome). |
| **F15** | App Decomposition, ErrorBoundary & Bug Fixes | Tier 1 (`test_t1_playback_controls`, `test_t1_all_stops_accessible`), Tier 3 (`test_t3_render_video_from_default_view`), Tier 4 (`test_t4_multi_city_india_road_trip`) | Verify >20 stops are all rendered/accessible in the sidebar (no silent `.slice(0, 12)` truncation); verify Play/Pause/Scrub/Speed controls function; verify Render Video works directly from default Map view without dropping to broken state. |
| **F16** | Floating Glassmorphic Cockpit UI & Responsive CSS | Tier 1 (`test_t1_responsive_viewports`), Tier 2 (`test_t2_mobile_no_overlap_and_collapsed_sidebar`), Tier 3 (`test_t3_desktop_tablet_mobile_resize`) | Verify `backdrop-filter` glass panels exist; test `1440×900`, `768×1024`, and `390×844`: verify zero horizontal overflow (`scrollWidth <= clientWidth + 2`), no bounding-box overlap between stats ribbon and map-type toolbar, and collapsing sidebar on mobile/tablet leaves no large empty bottom void (`<= 920px`). |
| **F17** | Accessibility & Reduced Motion | Tier 2 (`test_t2_modal_escape_and_backdrop_close`, `test_t2_prefers_reduced_motion`), Tier 3 (`test_t3_keyboard_tab_enter_escape_workflow`) | Verify modal opens with `role="dialog"` & `aria-modal="true"`, closes on `Escape` and backdrop click; verify `prefers-reduced-motion: reduce` pauses autoplay by default; verify `Tab`/`Enter`/`Escape` keyboard flow and visible focus indicators (`outline`/`box-shadow`). |
| **F18** | Opaque-Box E2E Test Suite (Tiers 1–4) | Self-verified via `tests/e2e/run_e2e.py` | Verified by compilation, baseline execution against current codebase (confirming genuine non-vacuous failures on pre-M1–M4 features), 2 Reviewers, 2 Challengers, and Forensic Auditor. |
| **F19** | External GCP Key Hygiene | **Excluded** | External GCP Console user action; never automated or mutated. |

---

## 4. Tier Breakdown

### Tier 1 — Feature Coverage (`test_tier1.py`)
1. `test_t1_ignore_hygiene` (F1)
2. `test_t1_health_endpoint` (F4)
3. `test_t1_security_headers_and_nonce` (F2)
4. `test_t1_server_hygiene_and_cache` (F3)
5. `test_t1_package_scripts_present` (F8)
6. `test_t1_color_scheme_and_typography` (F6)
7. `test_t1_dark_glassmorphic_theme_tokens` (F6, F16)
8. `test_t1_import_all_five_formats` (F5 — subtests for `semanticSegments`, `Records.json`, `timelineObjects`, GeoJSON `LineString`, generic array)
9. `test_t1_synthetic_demo_load` (F5)
10. `test_t1_mode_switcher` (F13)
11. `test_t1_playback_controls` (F15)
12. `test_t1_sidebar_inspector_controls` (F7, F9, F10 — stops, projection, arcs, DoF, popups, trail/style/aspect/title)
13. `test_t1_all_stops_accessible` (F15 — >12 stops all listed)
14. `test_t1_video_studio_canvas_render` (F9)
15. `test_t1_png_snapshot_download` (F11)
16. `test_t1_offline_isometric_fallback` (F12)
17. `test_t1_responsive_viewports` (F16 — `1440×900`, `768×1024`, `390×844`)

### Tier 2 — Boundary, Corner & Security Negative Tests (`test_tier2.py`)
1. `test_t2_no_sourcemaps_in_dist` (F1)
2. `test_t2_csp_nonce_uniqueness_and_directives` (F2)
3. `test_t2_same_origin_no_csp_violations` (F2)
4. `test_t2_path_traversal` (F3 — `/../../../etc/passwd`)
5. `test_t2_dotenv_blocked` (F3 — `/.env`)
6. `test_t2_malformed_percent_encoding` (F3 — `/%c0%af`)
7. `test_t2_unknown_api_404_json` (F3 — `/api/does-not-exist`)
8. `test_t2_geocode_disabled_404` (F4 — `/api/geocode?lat=&lng=`)
9. `test_t2_static_map_empty_coords` (F4 — `?lat=&lng=&zoom=10`)
10. `test_t2_static_map_out_of_range` (F4 — `?lat=999&lng=0&zoom=10`, `?lat=28.6&lng=77.2&zoom=99`)
11. `test_t2_static_map_invalid_maptype` (F4 — SSRF-like `maptype=http://169.254.169.254`)
12. `test_t2_static_map_invalid_theme` (F4 — `theme=evil<script>`)
13. `test_t2_static_map_cross_site_403` (F4 — `Sec-Fetch-Site: cross-site`)
14. `test_t2_static_map_rate_limit_429` (F4 — >30 req/min burst on **local ephemeral server only**, checks `429` + `Retry-After`)
15. `test_t2_malformed_json_rejected` (F5)
16. `test_t2_empty_json_rejected` (F5)
17. `test_t2_single_point_rejected` (F5)
18. `test_t2_oversized_upload_rejected` (F5 — >25 MB synthetic JSON upload via Playwright DataTransfer / temp file)
19. `test_t2_wrong_extension_drop_rejected` (F5 — `.txt` / non-JSON drag-and-drop)
20. `test_t2_xss_and_bidi_escaped` (F5 — `<script>window.__xss=1</script>`, `<img src=x onerror=window.__xss=2>`, `\u202E` bidi override, 5,000-char label)
21. `test_t2_antipodal_and_extreme_timestamps` (F5 — antipodal coords + `timestamp: 1e20`)
22. `test_t2_modal_escape_and_backdrop_close` (F17)
23. `test_t2_prefers_reduced_motion` (F17)
24. `test_t2_mobile_no_overlap_and_collapsed_sidebar` (F16)

### Tier 3 — Cross-Feature Combinations (`test_tier3.py`)
1. `test_t3_geojson_studio_toggles_and_snapshot` (Import GeoJSON → Video Studio → toggle `Isometric 3D`/`Flat 2D`, `DoF`, `Arcs`, `Stop Popups` → scrub → PNG snapshot + verify pixel diffs)
2. `test_t3_sidebar_stop_updates_popup` (Load multi-stop track → click Stop A then Stop B while auto-popup active → scrub → confirm popup stays synchronized with Stop B)
3. `test_t3_render_video_from_default_view` (Load track → stay on default Map view → trigger Render Video directly → verify transition to Video Studio & export start/completion or clean cancel without crash)
4. `test_t3_keyboard_tab_enter_escape_workflow` (Tab to Import button → Enter opens dialog → Tab focus moves inside → Escape closes dialog → focus remains visible)
5. `test_t3_desktop_tablet_mobile_resize` (Resize `1440×900` → `768×1024` → `390×844` with sidebar collapsed & expanded, checking overflow, overlap, and bottom void)

### Tier 4 — Real-World Application Scenarios (`test_tier4.py`)
1. `test_t4_commuter_daily_loop` (`semanticSegments` daily Home → Office → Gym → Home loop: verifies stats, dwell nodes, playback progression, popup updates)
2. `test_t4_multi_city_india_road_trip` (`Records.json` with 22 stops across India: verifies all 22 stops accessible in sidebar, popup rendering active even with `>16` stops, Video Studio canvas renders cleanly)
3. `test_t4_international_antimeridian_multilinestring` (GeoJSON `MultiLineString` spanning `178°E` to `-178°W`: verifies clean rendering without NaN/crash/off-screen blanking)
4. `test_t4_synthetic_demo_export_and_variance` (Load synthetic demo → capture multiple playback frames confirming pixel variance → verify PNG snapshot valid → verify `MediaRecorder` / export pipeline invocation without errors)
5. `test_t4_hostile_untrusted_upload` (Multi-vector hostile payload mixing XSS HTML, bidi overrides, prototype keys `__proto__`/`constructor`, negative/extreme timestamps, 5,000-char strings, and valid coords — confirms app remains secure, responsive, zero `pageerror`, zero XSS globals)
6. `test_t4_offline_degraded_dashboard_showcase` (Simulate missing-key / blocked Google Maps JS network: verifies full interactive Isometric 3D Offline Canvas dashboard across `1440×900`, `768×1024`, and `390×844`, capturing screenshots to the managed artifacts directory for optional visual inspection)

---

## 5. Locator & Assertion Philosophy (Strict Anti-Brittle / Opaque-Box)

- Prefer ARIA roles, accessible names, visible text regexes, `input[type="file"]`, `input[type="range"]`, `<canvas>`, and computed CSS styles (`getComputedStyle`).
- **Do NOT** import `src/*` modules, inspect internal React state, or hardcode Vite bundle hashes (`assets/index-*.js`).
- **Do NOT** accept vacuous passes (e.g., never pass a missing feature with `if button.count() > 0: assert ...` — if a required control or security header is missing, the test **MUST FAIL** with a clear diagnostic message explaining which requirement from `PROJECT.md` is not yet satisfied).
- **Pre-M1–M4 Baseline Expectation**: Running `run_e2e.py --tier all` against the unmodified `de3b216` commit is *expected* to produce clean harness execution (zero Python tracebacks/crashes) with **genuine assertion failures** for features not yet implemented (security headers, nonce CSP, rate limiting, `/api/geocode` disablement, `.agents/` ignores, offline isometric fallback, >12 stops list, projection/arcs/DoF controls, mobile collapse void, modal Escape close, etc.). That proves the suite catches real defects!
