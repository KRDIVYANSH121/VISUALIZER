"""Tier 1 — Feature Coverage E2E Tests (PROJECT.md F1-F17).

Every test asserts a genuine opaque-box requirement and MUST FAIL when the
corresponding feature or security guarantee is missing or broken.
"""

from __future__ import annotations

import json
import re
import unittest

from tests.e2e import fixtures, helpers


class Tier1Tests(unittest.TestCase):
    server: helpers.EphemeralServer
    browser_mgr: helpers.BrowserManager

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = helpers.EphemeralServer().start()
        cls.browser_mgr = helpers.BrowserManager().start()

    @classmethod
    def tearDownClass(cls) -> None:
        try:
            cls.browser_mgr.stop()
        finally:
            cls.server.stop()

    def _new_page(self, viewport: tuple[int, int] = (1440, 900)) -> helpers.TrackedPage:
        tp = self.browser_mgr.new_tracked_page(
            self.server.base_url,
            viewport=viewport,
            ignore_same_origin_api_status=True,  # /api/static-map returns 503 with no key
        )
        self.addCleanup(tp.close)
        return tp

    def test_t1_ignore_hygiene(self) -> None:
        """F1: .gitignore and .gcloudignore must exclude sensitive/workspace artifacts."""
        gitignore = (helpers.REPO_ROOT / ".gitignore").read_text(encoding="utf-8")
        gcloudignore = (helpers.REPO_ROOT / ".gcloudignore").read_text(encoding="utf-8")

        gi_lines = [ln.strip() for ln in gitignore.splitlines() if ln.strip() and not ln.strip().startswith("#")]
        gc_lines = [ln.strip() for ln in gcloudignore.splitlines() if ln.strip() and not ln.strip().startswith("#")]

        self.assertTrue(
            any(ln in (".agents", ".agents/", "/.agents", "/.agents/") for ln in gi_lines),
            "F1: .gitignore must ignore .agents/",
        )
        self.assertTrue(
            any(".env" in ln for ln in gi_lines),
            "F1: .gitignore must ignore .env files",
        )
        self.assertTrue(
            any(ln in (".agents", ".agents/", "/.agents", "/.agents/") for ln in gc_lines),
            "F1: .gcloudignore must ignore .agents/",
        )
        self.assertTrue(
            any(ln in ("node_modules", "node_modules/", "/node_modules", "/node_modules/") for ln in gc_lines),
            "F1: .gcloudignore must ignore node_modules/",
        )
        self.assertTrue(
            any(".env" in ln for ln in gc_lines),
            "F1: .gcloudignore must ignore .env*",
        )

    def test_t1_health_endpoint(self) -> None:
        """F4: GET /api/health returns 200 with safe boolean status fields only."""
        resp = helpers.raw_get(self.server.port, "/api/health")
        self.assertEqual(resp.status, 200, f"Expected 200 from /api/health, got {resp.status}")
        ct = resp.header("content-type") or ""
        self.assertIn("application/json", ct.lower())
        data = resp.json()
        self.assertEqual(data.get("status"), "ok")
        self.assertIs(type(data.get("staticMapConfigured")), bool)
        self.assertIs(type(data.get("geocodeConfigured")), bool)
        self.assertFalse(data["staticMapConfigured"], "Clean ephemeral env must report staticMapConfigured=false")
        self.assertFalse(data["geocodeConfigured"], "Clean ephemeral env must report geocodeConfigured=false")
        self.assertNotIn("AIza", resp.text(), "Health endpoint must never leak API keys")

    def test_t1_security_headers_and_nonce(self) -> None:
        """F2: Document response must include hardened security headers and per-request nonce CSP."""
        resp = helpers.raw_get(self.server.port, "/")
        self.assertEqual(resp.status, 200)

        required_headers = {
            "strict-transport-security": "max-age=",
            "x-content-type-options": "nosniff",
            "x-frame-options": "deny",
            "referrer-policy": "",
            "permissions-policy": "",
            "cross-origin-opener-policy": "",
            "cross-origin-resource-policy": "same-origin",
        }
        missing_or_bad = []
        for h, expected_sub in required_headers.items():
            val = resp.header(h)
            if not val:
                missing_or_bad.append(f"missing {h}")
            elif expected_sub and expected_sub not in val.lower():
                missing_or_bad.append(f"{h}={val!r} (expected substring {expected_sub!r})")
        self.assertEqual(missing_or_bad, [], f"F2 security header failures: {missing_or_bad}")

        csp = resp.header("content-security-policy")
        self.assertIsNotNone(csp, "F2: Content-Security-Policy header is missing")
        assert csp is not None
        nonce = helpers.extract_csp_nonce(csp)
        self.assertIsNotNone(nonce, f"F2: CSP missing per-request nonce: {csp}")
        assert nonce is not None

        html_nonces = helpers.extract_html_nonces(resp.text())
        self.assertTrue(
            len(html_nonces["script"]) > 0 and all(n == nonce for n in html_nonces["script"]),
            f"F2: HTML <script nonce> tags must match CSP nonce {nonce!r}, got {html_nonces}",
        )
        self.assertTrue(
            len(html_nonces["link"]) > 0 and all(n == nonce for n in html_nonces["link"]),
            f"F2: HTML <link nonce> tags must match CSP nonce {nonce!r}, got {html_nonces}",
        )
        self.assertTrue(
            len(html_nonces["style"]) > 0 and all(n == nonce for n in html_nonces["style"]),
            f"F2: HTML <style nonce> tag must match CSP nonce {nonce!r}, got {html_nonces}",
        )

    def test_t1_server_hygiene_and_cache(self) -> None:
        """F3: Server hides x-powered-by and splits Cache-Control between HTML/health and /assets/*."""
        html_resp = helpers.raw_get(self.server.port, "/")
        self.assertEqual(html_resp.status, 200)
        self.assertIsNone(html_resp.header("x-powered-by"), "F3: x-powered-by header must be disabled")
        self.assertIn(
            "no-store",
            (html_resp.header("cache-control") or "").lower(),
            f"F3: HTML Cache-Control must include no-store, got {html_resp.header('cache-control')!r}",
        )

        health_resp = helpers.raw_get(self.server.port, "/api/health")
        self.assertIsNone(health_resp.header("x-powered-by"), "F3: x-powered-by must be absent on /api/health")
        self.assertIn(
            "no-store",
            (health_resp.header("cache-control") or "").lower(),
            f"F3: /api/health Cache-Control must include no-store, got {health_resp.header('cache-control')!r}",
        )

        m = re.search(r'(?:src|href)="(/assets/[^"]+\.(?:js|css))"', html_resp.text())
        self.assertIsNotNone(m, "Could not locate built /assets/*.js|css reference in index.html")
        asset_path = m.group(1)
        asset_resp = helpers.raw_get(self.server.port, asset_path)
        self.assertEqual(asset_resp.status, 200, f"Built asset {asset_path} failed to load: {asset_resp.status}")
        cc_asset = (asset_resp.header("cache-control") or "").lower()
        self.assertIn(
            "immutable",
            cc_asset,
            f"F3: Hashed asset {asset_path} Cache-Control must include immutable, got {cc_asset!r}",
        )

    def test_t1_package_scripts_present(self) -> None:
        """F8: package.json must define test:unit and check:server scripts."""
        pkg = json.loads((helpers.REPO_ROOT / "package.json").read_text(encoding="utf-8"))
        scripts = pkg.get("scripts") or {}
        self.assertIn("test:unit", scripts, "F8: package.json missing 'test:unit' script")
        self.assertIn("check:server", scripts, "F8: package.json missing 'check:server' script")

    def test_t1_color_scheme_and_typography(self) -> None:
        """F6: index.html sets dark color-scheme and loads Space Grotesk + JetBrains Mono 700; tabular-nums used."""
        html = helpers.raw_get(self.server.port, "/").text()
        cs_match = re.search(r'<meta[^>]+name=["\']color-scheme["\'][^>]+content=["\']([^"\']+)["\']', html, re.I)
        self.assertIsNotNone(cs_match, "F6: missing <meta name='color-scheme'>")
        self.assertEqual(
            cs_match.group(1).strip().lower(),
            "dark",
            f"F6: <meta name='color-scheme'> should be 'dark', got {cs_match.group(1)!r}",
        )
        self.assertIn("Space+Grotesk", html, "F6: Space Grotesk font link missing")
        self.assertRegex(
            html,
            re.compile(r"JetBrains\+Mono:wght@[^\"']*\b700\b"),
            "F6: JetBrains Mono font link must include weight 700",
        )

        tp = self._new_page()
        helpers.goto_app(tp)
        tokens = helpers.inspect_theme_tokens(tp.page)
        self.assertGreater(
            tokens["tabularNumsCount"],
            0,
            "F6: Numeric telemetry readouts must apply font-variant-numeric: tabular-nums",
        )

    def test_t1_dark_glassmorphic_theme_tokens(self) -> None:
        """F6/F16: Deep navy/charcoal background, cyan/violet/amber accent tokens, and glassmorphic panels."""
        tp = self._new_page()
        helpers.goto_app(tp)
        tokens = helpers.inspect_theme_tokens(tp.page)

        bg_rgb = helpers.parse_rgb_tuple(tokens["appBg"]) or helpers.parse_rgb_tuple(tokens["bodyBg"])
        self.assertIsNotNone(bg_rgb, f"Could not parse background color: {tokens['appBg']} / {tokens['bodyBg']}")
        luma = helpers.relative_luminance(bg_rgb)
        self.assertLess(luma, 0.08, f"F6: Background must be deep dark navy/charcoal (luma < 0.08), got {bg_rgb} (luma={luma:.4f})")

        css_dump = tokens["allCssText"].lower()
        # Check for cyan, violet, and amber hues across CSS custom properties / theme tokens
        has_cyan = any(tok in css_dump for tok in ("#22d3ee", "#38bdf8", "34, 211, 238", "56, 189, 248", "cyan"))
        has_violet = any(tok in css_dump for tok in ("#8b5cf6", "#a78bfa", "139, 92, 246", "167, 139, 250", "violet"))
        has_amber = any(tok in css_dump for tok in ("#f59e0b", "#fbbf24", "245, 158, 11", "251, 191, 36", "amber"))
        self.assertTrue(
            has_cyan and has_violet and has_amber,
            f"F6: Theme must expose cyan, violet, and amber tokens (cyan={has_cyan}, violet={has_violet}, amber={has_amber})",
        )
        self.assertGreaterEqual(
            tokens["glassPanelCount"],
            3,
            f"F16: Expected >= 3 visible glassmorphic backdrop-filter panels, found {tokens['glassPanelCount']}",
        )

    def test_t1_import_all_five_formats(self) -> None:
        """F5: Import all 5 timeline JSON formats via file input and confirm timeline stats update."""
        tp = self._new_page()
        helpers.goto_app(tp)

        cases = [
            ("semanticSegments", fixtures.make_semantic_segments(), 4, 3),
            ("Records.json", fixtures.make_records_json(), 10, 0),
            ("timelineObjects", fixtures.make_timeline_objects(), 4, 3),
            ("GeoJSON LineString", fixtures.make_geojson_linestring(), 4, 2),
            ("generic array", fixtures.make_generic_array(), 4, 1),
        ]
        for fmt_name, payload, min_pts, min_stops in cases:
            with self.subTest(format=fmt_name):
                with fixtures.temp_fixture_file(payload, suffix=".json") as fpath:
                    helpers.upload_timeline_file(tp.page, fpath, expect_close=True)
                tp.page.wait_for_timeout(200)
                stats_text = tp.page.locator(".stats-ribbon, [aria-label='Timeline metrics']").first.inner_text()
                m_pts = re.search(r"([\d,]+)\s*pts\b", stats_text, re.I)
                self.assertIsNotNone(m_pts, f"Stats ribbon missing point count after importing {fmt_name}: {stats_text!r}")
                pts = int(m_pts.group(1).replace(",", ""))
                self.assertGreaterEqual(pts, min_pts, f"Expected >= {min_pts} parsed points for {fmt_name}, got {pts}")
                stops = helpers.parse_displayed_stop_count(tp.page)
                self.assertIsNotNone(stops)
                assert stops is not None
                self.assertGreaterEqual(stops, min_stops, f"Expected >= {min_stops} stops for {fmt_name}, got {stops}")
                self.assertEqual(tp.page_errors, [], f"Uncaught page errors importing {fmt_name}: {tp.page_errors}")

    def test_t1_synthetic_demo_load(self) -> None:
        """F5: Loading synthetic demo track via Import modal populates stops, distance, and points."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.load_synthetic_demo_via_modal(tp.page)
        stats_text = tp.page.locator(".stats-ribbon, [aria-label='Timeline metrics']").first.inner_text()
        self.assertRegex(stats_text, re.compile(r"\d+\s*pts", re.I))
        self.assertRegex(stats_text, re.compile(r"\d+\s*stops?", re.I))
        self.assertGreater(helpers.get_stop_buttons(tp.page).count(), 0)
        self.assertEqual(tp.page_errors, [])

    def test_t1_mode_switcher(self) -> None:
        """F13: Switch cleanly between Map view and Video Studio preserving loaded timeline."""
        tp = self._new_page()
        helpers.goto_app(tp)
        stats_before = tp.page.locator(".stats-ribbon").first.inner_text()
        helpers.switch_to_video_studio(tp.page)
        self.assertGreater(tp.page.locator("canvas").count(), 0, "Video Studio must render a <canvas>")
        helpers.switch_to_map_view(tp.page)
        stats_after = tp.page.locator(".stats-ribbon").first.inner_text()
        self.assertEqual(stats_before, stats_after, "Switching view modes must preserve loaded timeline stats")
        self.assertEqual(tp.page_errors, [])

    def test_t1_playback_controls(self) -> None:
        """F15: Play/Pause, Restart, Scrubber, and Speed controls operate properly."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.ensure_paused(tp.page)

        scrubber = helpers.get_scrubber(tp.page)
        helpers.set_scrubber(tp.page, 0.42)
        self.assertAlmostEqual(float(scrubber.input_value()), 0.42, places=2)

        speed_sel = tp.page.get_by_role("combobox", name=re.compile(r"speed", re.I)).first
        speed_sel.wait_for(state="visible", timeout=5000)
        speed_sel.select_option("4")
        self.assertEqual(speed_sel.input_value(), "4")

        play_btn = tp.page.get_by_role("button", name=re.compile(r"\bplay\b", re.I)).first
        play_btn.click()
        tp.page.wait_for_timeout(450)
        after_play = float(scrubber.input_value())
        self.assertGreater(after_play, 0.42, f"Playback did not advance scrubber from 0.42 (got {after_play})")

        helpers.ensure_paused(tp.page)
        restart_btn = tp.page.get_by_role("button", name=re.compile(r"restart|reset", re.I)).first
        restart_btn.click()
        tp.page.wait_for_timeout(150)
        self.assertAlmostEqual(float(scrubber.input_value()), 0.0, places=2)

    def test_t1_sidebar_inspector_controls(self) -> None:
        """F7/F9/F10: Sidebar exposes stops, style, aspect, title, projection, arcs, DoF, and popup controls."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.switch_to_video_studio(tp.page)
        helpers.set_sidebar_open(tp.page, True)
        sidebar = tp.page.locator("aside").first
        self.assertTrue(sidebar.is_visible())

        required_controls = {
            "stops list": r"important locations|stops",
            "aspect/resolution": r"resolution|aspect",
            "backdrop/style": r"backdrop|map\s*style",
            "trail style": r"trail\s*mode|trail\s*style",
            "video title": r"^title$|video\s*title",
            "Isometric 3D / projection": r"isometric\s*3d|projection",
            "Flat 2D": r"flat\s*2d",
            "Network Arcs": r"network\s*arcs|arcs",
            "Depth of Field": r"depth\s*of\s*field|dof",
            "Stop Popups": r"stop\s*pop[- ]?ups?|location\s*pop[- ]?ups?",
        }
        missing = []
        for label, rx_str in required_controls.items():
            loc = helpers.find_control(sidebar, rx_str)
            if loc.count() == 0:
                missing.append(label)
        self.assertEqual(missing, [], f"F7/F9/F10: Missing required sidebar inspector controls: {missing}")

    def test_t1_all_stops_accessible(self) -> None:
        """F15: Sidebar lists all stops without silent .slice(0, 12) truncation."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_india_road_trip()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)
        helpers.set_sidebar_open(tp.page, True)
        total_stops = helpers.parse_displayed_stop_count(tp.page)
        self.assertIsNotNone(total_stops)
        assert total_stops is not None
        self.assertGreaterEqual(total_stops, 18, f"Expected >= 18 stops parsed from India road trip, got {total_stops}")
        listed_count = helpers.get_stop_buttons(tp.page).count()
        self.assertEqual(
            listed_count,
            total_stops,
            f"F15: Sidebar truncated stops list! Shows {listed_count} buttons for {total_stops} stops.",
        )

    def test_t1_video_studio_canvas_render(self) -> None:
        """F9: Video Studio <canvas> has non-zero dimensions, high pixel variance, and updates when scrubbed."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.ensure_paused(tp.page)
        helpers.switch_to_video_studio(tp.page)

        helpers.set_scrubber(tp.page, 0.15)
        s1 = helpers.canvas_stats(tp.page)
        self.assertTrue(s1.get("found"), "Video Studio <canvas> not found")
        self.assertGreater(s1["width"], 200, f"Canvas width too small: {s1}")
        self.assertGreater(s1["height"], 150, f"Canvas height too small: {s1}")
        self.assertFalse(s1["blank"], f"Video Studio canvas is blank/monochrome: {s1}")
        self.assertGreater(s1["uniqueSampleColors"], 8, f"Canvas lacks visual detail: {s1['uniqueSampleColors']} colors")
        self.assertGreater(s1["variance"], 20.0, f"Canvas pixel variance too low: {s1['variance']:.2f}")

        helpers.set_scrubber(tp.page, 0.85)
        s2 = helpers.canvas_stats(tp.page)
        diff = helpers.pixel_diff_percent(s1["sample"], s2["sample"])
        self.assertGreater(diff, 0.5, f"Scrubbing 0.15 -> 0.85 did not noticeably change canvas pixels (diff={diff:.2f}%)")

    def test_t1_png_snapshot_download(self) -> None:
        """F11: Clicking PNG Snapshot produces a valid non-empty PNG download."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.switch_to_video_studio(tp.page)
        helpers.set_sidebar_open(tp.page, True)

        snap_btn = tp.page.get_by_role("button", name=re.compile(r"png\s*(frame|snapshot)|snapshot", re.I)).first
        snap_btn.wait_for(state="visible", timeout=5000)

        with tp.page.expect_download(timeout=10000) as dl_info:
            snap_btn.click()
        dl = dl_info.value
        dl_path = dl.path()
        self.assertIsNotNone(dl_path, "PNG download path was None")
        data = open(dl_path, "rb").read()
        self.assertGreater(len(data), 10_000, f"PNG snapshot unexpectedly tiny ({len(data)} bytes)")
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"), "Downloaded file does not have a valid PNG signature")

    def test_t1_offline_isometric_fallback(self) -> None:
        """F12: Without a Google Maps key, Map view renders an interactive Isometric 3D fallback <canvas>."""
        tp = self._new_page()
        helpers.goto_app(tp)
        # Ensure we are on default Map view (NOT Video Studio)
        stats = helpers.canvas_stats(tp.page, selector="canvas")
        self.assertTrue(
            stats.get("found"),
            "F12: Map view with missing Maps key must render an interactive Isometric 3D offline <canvas> instead of only an alert box",
        )
        self.assertGreater(stats.get("width", 0), 200)
        self.assertGreater(stats.get("height", 0), 150)
        self.assertFalse(stats.get("blank", True), f"F12: Offline fallback canvas is blank: {stats}")
        self.assertGreater(stats.get("uniqueSampleColors", 0), 8, "F12: Offline fallback canvas lacks rendered visual detail")

    def test_t1_responsive_viewports(self) -> None:
        """F16: Desktop (1440x900), tablet (768x1024), and mobile (390x844) have zero horizontal overflow."""
        tp = self._new_page()
        helpers.goto_app(tp)
        for name, (w, h) in helpers.VIEWPORTS.items():
            with self.subTest(viewport=f"{name} ({w}x{h})"):
                tp.page.set_viewport_size({"width": w, "height": h})
                tp.page.wait_for_timeout(200)
                metrics = helpers.check_layout_metrics(tp.page)
                self.assertLessEqual(
                    metrics["overflowPx"],
                    2,
                    f"F16: Horizontal overflow on {name} ({w}x{h}): scrollWidth={metrics['scrollWidth']} > clientWidth={metrics['clientWidth']}",
                )
