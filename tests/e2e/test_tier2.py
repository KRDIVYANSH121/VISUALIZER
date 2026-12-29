"""Tier 2 — Boundary, Corner & Security Negative Tests (PROJECT.md F1-F17).

All rate-limit, malformed-URL, and traversal probes run STRICTLY against a
local ephemeral 127.0.0.1 server — never against Cloud Run or external APIs.
"""

from __future__ import annotations

import re
import unittest

from tests.e2e import fixtures, helpers


class Tier2Tests(unittest.TestCase):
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

    def _new_page(
        self,
        viewport: tuple[int, int] = (1440, 900),
        reduced_motion: str | None = None,
    ) -> helpers.TrackedPage:
        tp = self.browser_mgr.new_tracked_page(
            self.server.base_url,
            viewport=viewport,
            reduced_motion=reduced_motion,
            ignore_same_origin_api_status=True,
        )
        self.addCleanup(tp.close)
        return tp

    def test_t2_no_sourcemaps_in_dist(self) -> None:
        """F1: Production dist/ directory must contain no .map source map files."""
        maps = list(helpers.DIST_DIR.rglob("*.map"))
        self.assertEqual(maps, [], f"F1: Found forbidden source maps in dist/: {[str(p) for p in maps]}")

    def test_t2_csp_nonce_uniqueness_and_directives(self) -> None:
        """F2: Consecutive HTML responses issue distinct nonces with strict CSP directives."""
        r1 = helpers.raw_get(self.server.port, "/")
        r2 = helpers.raw_get(self.server.port, "/")
        csp1 = r1.header("content-security-policy")
        csp2 = r2.header("content-security-policy")
        self.assertIsNotNone(csp1, "F2: Content-Security-Policy header missing")
        self.assertIsNotNone(csp2, "F2: Content-Security-Policy header missing on second request")
        assert csp1 and csp2

        n1 = helpers.extract_csp_nonce(csp1)
        n2 = helpers.extract_csp_nonce(csp2)
        self.assertIsNotNone(n1, f"F2: CSP missing nonce: {csp1}")
        self.assertIsNotNone(n2, f"F2: CSP missing nonce: {csp2}")
        self.assertNotEqual(n1, n2, "F2: CSP nonce must be freshly generated per request")

        directives = helpers.parse_csp(csp1)
        script_src = " ".join(directives.get("script-src", []))
        self.assertIn("'strict-dynamic'", script_src, f"F2: script-src missing 'strict-dynamic': {script_src}")
        self.assertIn("'none'", directives.get("frame-ancestors", []), f"F2: frame-ancestors must be 'none': {csp1}")
        self.assertIn("'none'", directives.get("object-src", []), f"F2: object-src must be 'none': {csp1}")
        self.assertIn("blob:", " ".join(directives.get("worker-src", [])), f"F2: worker-src must allow blob: {csp1}")
        self.assertIn("blob:", " ".join(directives.get("media-src", [])), f"F2: media-src must allow blob: {csp1}")

    def test_t2_same_origin_no_csp_violations(self) -> None:
        """F2: Loading app and switching to Video Studio produces zero same-origin CSP violations or pageerrors."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.switch_to_video_studio(tp.page)
        tp.page.wait_for_timeout(300)
        self.assertEqual(
            tp.same_origin_csp_violations(),
            [],
            f"F2: Same-origin CSP violations detected: {tp.same_origin_csp_violations()}",
        )
        self.assertEqual(tp.page_errors, [], f"Uncaught page errors: {tp.page_errors}")

    def test_t2_path_traversal(self) -> None:
        """F3: Literal /../../../etc/passwd must never leak host file contents."""
        resp = helpers.raw_get(self.server.port, "/../../../etc/passwd")
        body = resp.text()
        self.assertNotIn("root:x:0:0", body, "F3: CRITICAL path traversal leaked /etc/passwd!")
        self.assertNotIn("at Object.", body)
        self.assertNotIn("node_modules", body)

    def test_t2_dotenv_blocked(self) -> None:
        """F3: Requesting /.env must never return environment secrets or API keys."""
        resp = helpers.raw_get(self.server.port, "/.env")
        body = resp.text()
        self.assertNotIn("AIza", body, "F3: CRITICAL /.env leak detected!")
        self.assertNotIn("GOOGLE_MAPS_API_KEY=", body, "F3: CRITICAL /.env content exposed!")

    def test_t2_malformed_percent_encoding(self) -> None:
        """F3: Malformed /%c0%af must not leak stack traces, node_modules paths, or URIError."""
        resp = helpers.raw_get(self.server.port, "/%c0%af")
        self.assertIn(resp.status, (400, 404), f"Expected 400 or 404 for /%c0%af, got {resp.status}")
        body = resp.text()
        self.assertNotIn("URIError", body, f"F3: URIError leaked in response: {body[:300]}")
        self.assertNotIn("node_modules", body, f"F3: node_modules path leaked: {body[:300]}")
        self.assertNotIn("\n    at ", body, f"F3: Stack trace leaked: {body[:300]}")

    def test_t2_unknown_api_404_json(self) -> None:
        """F3: Unmatched /api/* routes must return 404 JSON (never SPA index.html)."""
        resp = helpers.raw_get(self.server.port, "/api/does-not-exist")
        self.assertEqual(resp.status, 404, f"F3: Expected 404 for /api/does-not-exist, got {resp.status}")
        ct = (resp.header("content-type") or "").lower()
        self.assertIn("application/json", ct, f"F3: Expected JSON 404 for /api/*, got content-type={ct!r}")
        data = resp.json()
        self.assertIn("error", data)

    def test_t2_geocode_disabled_404(self) -> None:
        """F4: /api/geocode must be disabled (404 JSON) unless ENABLE_GEOCODE_PROXY=true."""
        resp = helpers.raw_get(self.server.port, "/api/geocode?lat=&lng=")
        self.assertEqual(resp.status, 404, f"F4: Expected /api/geocode disabled (404), got {resp.status}")
        ct = (resp.header("content-type") or "").lower()
        self.assertIn("application/json", ct, f"F4: /api/geocode must return JSON 404, got {ct!r}")

    def test_t2_static_map_empty_coords(self) -> None:
        """F4: Empty lat/lng query params must be rejected with 400 JSON."""
        resp = helpers.raw_get(self.server.port, "/api/static-map?lat=&lng=&zoom=10")
        self.assertEqual(
            resp.status,
            400,
            f"F4: Expected 400 for empty coords on /api/static-map, got {resp.status} body={resp.text()[:200]}",
        )
        self.assertIn("application/json", (resp.header("content-type") or "").lower())

    def test_t2_static_map_out_of_range(self) -> None:
        """F4: Out-of-range lat/zoom params must return 400 JSON."""
        for qs in ("?lat=999&lng=0&zoom=10", "?lat=28.6&lng=77.2&zoom=99"):
            with self.subTest(qs=qs):
                resp = helpers.raw_get(self.server.port, f"/api/static-map{qs}")
                self.assertEqual(
                    resp.status,
                    400,
                    f"F4: Expected 400 for {qs}, got {resp.status} body={resp.text()[:200]}",
                )
                self.assertIn("application/json", (resp.header("content-type") or "").lower())

    def test_t2_static_map_invalid_maptype(self) -> None:
        """F4: SSRF-like maptype parameter must be rejected with 400 JSON."""
        resp = helpers.raw_get(
            self.server.port,
            "/api/static-map?lat=28.6&lng=77.2&zoom=10&maptype=http://169.254.169.254",
        )
        self.assertEqual(
            resp.status,
            400,
            f"F4: Expected 400 for SSRF maptype, got {resp.status} body={resp.text()[:200]}",
        )
        self.assertNotIn("169.254.169.254", resp.text(), "F4: Must not echo untrusted maptype")

    def test_t2_static_map_invalid_theme(self) -> None:
        """F4: Invalid theme parameter must be rejected with 400 JSON and never echoed."""
        resp = helpers.raw_get(
            self.server.port,
            "/api/static-map?lat=28.6&lng=77.2&zoom=10&theme=evil%3Cscript%3E",
        )
        self.assertEqual(
            resp.status,
            400,
            f"F4: Expected 400 for invalid theme, got {resp.status} body={resp.text()[:200]}",
        )
        self.assertNotIn("<script>", resp.text().lower(), "F4: Must never reflect raw theme value")

    def test_t2_static_map_cross_site_403(self) -> None:
        """F4: Cross-site request (Sec-Fetch-Site: cross-site) to /api/static-map must return 403."""
        resp = helpers.raw_get(
            self.server.port,
            "/api/static-map?lat=28.6&lng=77.2&zoom=10",
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(
            resp.status,
            403,
            f"F4: Expected 403 for Sec-Fetch-Site: cross-site, got {resp.status} body={resp.text()[:200]}",
        )

    def test_t2_static_map_rate_limit_429(self) -> None:
        """F4: Bursting >30 req/min on a dedicated local ephemeral server returns 429 + Retry-After."""
        with helpers.EphemeralServer() as isolated_srv:
            statuses: list[int] = []
            retry_after_seen: str | None = None
            for _ in range(40):
                resp = helpers.raw_get(
                    isolated_srv.port,
                    "/api/static-map?lat=28.6&lng=77.2&zoom=10",
                )
                statuses.append(resp.status)
                if resp.status == 429 and retry_after_seen is None:
                    retry_after_seen = resp.header("retry-after")
            self.assertIn(
                429,
                statuses,
                f"F4: Expected HTTP 429 after 40 rapid requests to local /api/static-map; saw statuses={set(statuses)}",
            )
            self.assertTrue(
                retry_after_seen is not None and retry_after_seen.strip() != "",
                "F4: HTTP 429 response must include a non-empty Retry-After header",
            )

    def test_t2_malformed_json_rejected(self) -> None:
        """F5: Malformed JSON displays an explicit alert error and keeps modal open without crashing."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_malformed_json()) as fpath:
            dialog = helpers.upload_timeline_file(tp.page, fpath, expect_close=False)
            err = dialog.get_by_role("alert")
            err.wait_for(state="visible", timeout=5000)
            self.assertTrue(len(err.inner_text().strip()) > 0)
        self.assertEqual(tp.page_errors, [])

    def test_t2_empty_json_rejected(self) -> None:
        """F5: Empty JSON object {} displays an explicit alert error."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_empty_json()) as fpath:
            dialog = helpers.upload_timeline_file(tp.page, fpath, expect_close=False)
            err = dialog.get_by_role("alert")
            err.wait_for(state="visible", timeout=5000)
            self.assertTrue(len(err.inner_text().strip()) > 0)
        self.assertEqual(tp.page_errors, [])

    def test_t2_single_point_rejected(self) -> None:
        """F5: Single-point timeline (<2 points) is rejected with an alert error."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_single_point_json()) as fpath:
            dialog = helpers.upload_timeline_file(tp.page, fpath, expect_close=False)
            err = dialog.get_by_role("alert")
            err.wait_for(state="visible", timeout=5000)
            self.assertTrue(len(err.inner_text().strip()) > 0)
        self.assertEqual(tp.page_errors, [])

    def test_t2_oversized_upload_rejected(self) -> None:
        """F5: Uploading a >25 MB JSON file is rejected promptly without hanging or crashing."""
        tp = self._new_page()
        helpers.goto_app(tp)
        oversized_path = fixtures.write_oversized_json_tempfile(26 * 1024 * 1024)
        try:
            self.assertGreater(oversized_path.stat().st_size, 25 * 1024 * 1024)
            dialog = helpers.upload_timeline_file(tp.page, oversized_path, expect_close=False, timeout_ms=15000)
            err = dialog.get_by_role("alert")
            err.wait_for(state="visible", timeout=10000)
            msg = err.inner_text()
            self.assertRegex(
                msg,
                re.compile(r"25\s*mb|too\s*large|size|limit|exceed", re.I),
                f"F5: Expected explicit file-size rejection message for >25 MB upload, got: {msg!r}",
            )
            self.assertEqual(tp.page_errors, [])
        finally:
            oversized_path.unlink(missing_ok=True)

    def test_t2_wrong_extension_drop_rejected(self) -> None:
        """F5: Drag-and-dropping a .txt / non-JSON file is rejected with an alert error."""
        tp = self._new_page()
        helpers.goto_app(tp)
        dialog = helpers.open_import_modal(tp.page)
        dropzone = dialog.locator(".dropzone, button").filter(has_text=re.compile(r"drop\s+json", re.I)).first
        dropzone.wait_for(state="visible", timeout=5000)

        dropzone.evaluate(
            """(el) => {
              const dt = new DataTransfer();
              const f = new File(['hello world not json'], 'notes.txt', { type: 'text/plain' });
              dt.items.add(f);
              el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            }"""
        )
        err = dialog.get_by_role("alert")
        err.wait_for(state="visible", timeout=5000)
        msg = err.inner_text()
        self.assertRegex(
            msg,
            re.compile(r"json|geojson|file\s*type|extension|invalid|unsupported", re.I),
            f"F5: Expected file type/extension rejection message for .txt drop, got: {msg!r}",
        )

    def test_t2_xss_and_bidi_escaped(self) -> None:
        """F5: XSS payloads, bidi overrides (\\u202E), and 5,000-char labels are neutralized."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_xss_bidi_payload()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)
        tp.page.wait_for_timeout(300)

        check = tp.page.evaluate(
            """() => ({
              xss: window.__xss || null,
              hasImgOnerror: document.querySelectorAll('img[onerror]').length,
              injectedScripts: Array.from(document.querySelectorAll('script')).filter(s => (s.textContent || '').includes('__xss')).length,
              hasBidi: (document.body.innerText || '').includes('\\u202E'),
              maxStopLabelLen: Math.max(0, ...Array.from(document.querySelectorAll('.stop-item strong, [class*="stop"] strong')).map(el => (el.textContent || '').length)),
            })"""
        )
        self.assertIsNone(check["xss"], f"F5: CRITICAL XSS executed! window.__xss={check['xss']}")
        self.assertEqual(check["hasImgOnerror"], 0, "F5: Raw <img onerror> element injected into DOM")
        self.assertEqual(check["injectedScripts"], 0, "F5: Raw <script> payload injected into DOM")
        self.assertFalse(check["hasBidi"], "F5: Bidi override character U+202E was not stripped from rendered labels")
        self.assertLessEqual(
            check["maxStopLabelLen"],
            256,
            f"F5: 5,000-char label was not capped (rendered length={check['maxStopLabelLen']})",
        )
        self.assertEqual(tp.page_errors, [])

    def test_t2_antipodal_and_extreme_timestamps(self) -> None:
        """F5: Antipodal coordinates and extreme timestamps (1e20) produce no NaN/Invalid Date or crash."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_antipodal_and_extreme_timestamps()) as fpath:
            dialog = helpers.upload_timeline_file(tp.page, fpath, expect_close=False)
            tp.page.wait_for_timeout(350)
            # Either cleanly rejected with alert OR loaded safely with no NaN / Invalid Date.
            body_text = tp.page.evaluate("() => document.body.innerText || ''")
            self.assertNotIn("NaN", body_text, "F5: UI rendered NaN for antipodal/extreme timestamp input")
            self.assertNotIn("Invalid Date", body_text, "F5: UI rendered 'Invalid Date' for extreme timestamp input")
            if not dialog.is_visible():
                helpers.switch_to_video_studio(tp.page)
                stats = helpers.canvas_stats(tp.page)
                self.assertTrue(stats.get("found"))
                self.assertFalse(stats.get("blank"), "Canvas went blank on antipodal coordinates")
        self.assertEqual(tp.page_errors, [])

    def test_t2_modal_escape_and_backdrop_close(self) -> None:
        """F17: Import dialog closes on Escape key and on backdrop click."""
        tp = self._new_page()
        helpers.goto_app(tp)

        dialog = helpers.open_import_modal(tp.page)
        tp.page.keyboard.press("Escape")
        try:
            dialog.wait_for(state="hidden", timeout=2500)
        except Exception as exc:
            raise AssertionError("F17: Import modal did not close when pressing Escape") from exc

        dialog = helpers.open_import_modal(tp.page)
        # Click the outer top-left corner of the backdrop (outside .modal-card)
        tp.page.mouse.click(10, 10)
        try:
            dialog.wait_for(state="hidden", timeout=2500)
        except Exception as exc:
            raise AssertionError("F17: Import modal did not close when clicking backdrop") from exc

    def test_t2_prefers_reduced_motion(self) -> None:
        """F17: With prefers-reduced-motion: reduce, autoplay is paused by default."""
        tp = self._new_page(reduced_motion="reduce")
        helpers.goto_app(tp)
        tp.page.wait_for_timeout(450)
        pause_btn = tp.page.get_by_role("button", name=re.compile(r"pause", re.I))
        scrubber_val = float(helpers.get_scrubber(tp.page).input_value())
        self.assertEqual(
            pause_btn.count(),
            0,
            f"F17: With prefers-reduced-motion: reduce, autoplay must start paused (scrubber={scrubber_val:.3f})",
        )
        self.assertLessEqual(
            scrubber_val,
            0.01,
            f"F17: Scrubber advanced to {scrubber_val:.3f} despite prefers-reduced-motion: reduce",
        )

    def test_t2_mobile_no_overlap_and_collapsed_sidebar(self) -> None:
        """F16: At 390x844 mobile & 768x1024 tablet, no stats/toolbar overlap and collapsing sidebar leaves no bottom void."""
        tp = self._new_page(viewport=(390, 844))
        helpers.goto_app(tp)
        tp.page.wait_for_timeout(250)

        m_open = helpers.check_layout_metrics(tp.page)
        self.assertLessEqual(m_open["overflowPx"], 2, f"F16: Mobile horizontal overflow: {m_open}")
        self.assertFalse(
            m_open["statsOverlapsToolbar"],
            f"F16: Stats ribbon overlaps map-type toolbar on mobile: stats={m_open['statsRect']} toolbar={m_open['mapToolbarRect']}",
        )

        helpers.set_sidebar_open(tp.page, False)
        tp.page.wait_for_timeout(250)
        m_closed = helpers.check_layout_metrics(tp.page)
        self.assertLessEqual(
            m_closed["bottomVoidPx"],
            60,
            f"F16: Collapsing sidebar on mobile (390x844) left a {m_closed['bottomVoidPx']:.0f}px bottom void above playback bar",
        )

        tp.page.set_viewport_size({"width": 768, "height": 1024})
        tp.page.wait_for_timeout(250)
        m_tab = helpers.check_layout_metrics(tp.page)
        self.assertFalse(m_tab["statsOverlapsToolbar"], "F16: Stats ribbon overlaps map toolbar on tablet (768x1024)")
        self.assertLessEqual(
            m_tab["bottomVoidPx"],
            60,
            f"F16: Collapsing sidebar on tablet (768x1024) left a {m_tab['bottomVoidPx']:.0f}px bottom void",
        )
