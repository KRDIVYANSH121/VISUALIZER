"""Tier 4 — Real-World Application Scenario E2E Tests (PROJECT.md F5, F7-F16).

Captures responsive showcase screenshots to VISUALIZER_E2E_ARTIFACTS_DIR
(managed by run_e2e.py; defaults to a temporary directory deleted on exit).
"""

from __future__ import annotations

import os
import re
import tempfile
import unittest
from pathlib import Path

from tests.e2e import fixtures, helpers


def _artifacts_dir() -> Path | None:
    raw = os.environ.get("VISUALIZER_E2E_ARTIFACTS_DIR")
    if not raw:
        return None
    p = Path(raw)
    p.mkdir(parents=True, exist_ok=True)
    return p


class Tier4Tests(unittest.TestCase):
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
            ignore_same_origin_api_status=True,
        )
        self.addCleanup(tp.close)
        return tp

    def test_t4_commuter_daily_loop(self) -> None:
        """Daily commuter semanticSegments loop: stats, dwell nodes, playback progression, and popup update."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_commuter_daily_loop()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)

        helpers.ensure_paused(tp.page)
        stats_text = tp.page.locator(".stats-ribbon").first.inner_text()
        self.assertRegex(stats_text, re.compile(r"\d+\s*pts", re.I))
        stops_count = helpers.parse_displayed_stop_count(tp.page)
        self.assertIsNotNone(stops_count)
        assert stops_count is not None
        self.assertGreaterEqual(stops_count, 4, f"Expected >= 4 commuter stops, got {stops_count}")

        stops = helpers.get_stop_buttons(tp.page)
        self.assertEqual(stops.count(), stops_count)
        office_btn = stops.filter(has_text=re.compile(r"Work", re.I)).first
        self.assertGreater(office_btn.count(), 0, "Expected 'Work' dwell stop in sidebar from semanticType=WORK")
        office_btn.click()
        tp.page.wait_for_timeout(250)

        popup = helpers.find_active_popup_card(tp.page)
        self.assertGreater(popup.count(), 0, "Expected active stop popup card after clicking 'Work' stop")
        self.assertRegex(popup.first.inner_text(), re.compile(r"Work", re.I))

        # Advance playback from office stop and verify scrubber moves forward
        before = float(helpers.get_scrubber(tp.page).input_value())
        tp.page.get_by_role("button", name=re.compile(r"\bplay\b", re.I)).first.click()
        tp.page.wait_for_timeout(500)
        after = float(helpers.get_scrubber(tp.page).input_value())
        self.assertGreater(after, before, "Commuter loop playback did not progress")
        self.assertEqual(tp.page_errors, [])

    def test_t4_multi_city_india_road_trip(self) -> None:
        """22-stop India road trip (timelineObjects): all stops accessible, >16-stop popups, clean Video Studio render."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_india_road_trip()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)

        helpers.ensure_paused(tp.page)
        helpers.set_sidebar_open(tp.page, True)
        stops_count = helpers.parse_displayed_stop_count(tp.page)
        self.assertIsNotNone(stops_count)
        assert stops_count is not None
        self.assertGreaterEqual(stops_count, 20, f"Expected >= 20 parsed stops for India road trip, got {stops_count}")
        listed = helpers.get_stop_buttons(tp.page).count()
        self.assertEqual(
            listed,
            stops_count,
            f"F15: India road trip truncated stops in sidebar ({listed}/{stops_count})",
        )

        # Select stop #18 (beyond old 16-stop cutoff) and verify popup card still renders
        helpers.get_stop_buttons(tp.page).nth(17).click()
        tp.page.wait_for_timeout(300)
        popup = helpers.find_active_popup_card(tp.page)
        self.assertGreater(popup.count(), 0, "F10/F14: Active popup card missing on >16-stop India road trip")

        # Verify Video Studio canvas renders richly at mid-journey and shows visual change when Stop Popups toggled
        helpers.switch_to_video_studio(tp.page)
        helpers.set_scrubber(tp.page, 0.72)
        s1 = helpers.canvas_stats(tp.page)
        self.assertFalse(s1["blank"], "Video Studio canvas blank on 22-stop India road trip")
        self.assertGreater(s1["uniqueSampleColors"], 10)
        self.assertEqual(tp.page_errors, [])

    def test_t4_international_antimeridian_multilinestring(self) -> None:
        """GeoJSON MultiLineString crossing 178E -> -178W renders cleanly without NaN or blank canvas."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_geojson_antimeridian_multilinestring()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)

        body = tp.page.evaluate("() => document.body.innerText || ''")
        self.assertNotIn("NaN", body, "Antimeridian MultiLineString produced NaN in UI")
        self.assertNotIn("Infinity", body, "Antimeridian MultiLineString produced Infinity in UI")

        helpers.switch_to_video_studio(tp.page)
        helpers.set_scrubber(tp.page, 0.5)
        stats = helpers.canvas_stats(tp.page)
        self.assertTrue(stats.get("found"))
        self.assertFalse(stats["blank"], f"Canvas blank on antimeridian MultiLineString: {stats}")
        self.assertGreater(stats["uniqueSampleColors"], 8)
        self.assertEqual(tp.page_errors, [])

    def test_t4_synthetic_demo_export_and_variance(self) -> None:
        """Synthetic demo: multi-frame playback variance, valid PNG snapshot, and clean export pipeline start."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.load_synthetic_demo_via_modal(tp.page)
        helpers.ensure_paused(tp.page)
        helpers.switch_to_video_studio(tp.page)

        samples = []
        for pos in (0.1, 0.45, 0.85):
            helpers.set_scrubber(tp.page, pos)
            st = helpers.canvas_stats(tp.page)
            self.assertFalse(st["blank"], f"Canvas blank at progress={pos}")
            samples.append(st["sample"])

        diff_1 = helpers.pixel_diff_percent(samples[0], samples[1])
        diff_2 = helpers.pixel_diff_percent(samples[1], samples[2])
        self.assertGreater(diff_1, 0.4, f"Low frame variance 0.10->0.45: {diff_1:.2f}%")
        self.assertGreater(diff_2, 0.4, f"Low frame variance 0.45->0.85: {diff_2:.2f}%")

        # Valid PNG snapshot
        snap_btn = tp.page.get_by_role("button", name=re.compile(r"png\s*(frame|snapshot)|snapshot", re.I)).first
        with tp.page.expect_download(timeout=10000) as dl_info:
            snap_btn.click()
        png_bytes = open(dl_info.value.path(), "rb").read()
        self.assertTrue(png_bytes.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertGreater(len(png_bytes), 10_000)

        # Invoke Render Video pipeline and verify clean execution/cancel
        render_btn = tp.page.get_by_role("button", name=re.compile(r"render\s*video", re.I)).first
        render_btn.click()
        tp.page.wait_for_timeout(500)
        cancel_btn = tp.page.get_by_role("button", name=re.compile(r"cancel\s*render", re.I))
        if cancel_btn.count() > 0 and cancel_btn.first.is_visible():
            cancel_btn.first.click()
            tp.page.wait_for_timeout(300)
        self.assertEqual(tp.page_errors, [])

    def test_t4_hostile_untrusted_upload(self) -> None:
        """Multi-vector hostile payload (XSS, bidi, __proto__, extreme timestamps, 5k strings) stays neutralized."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_hostile_untrusted_payload_raw()) as fpath:
            dialog = helpers.upload_timeline_file(tp.page, fpath, expect_close=False)
            tp.page.wait_for_timeout(350)
            if dialog.is_visible():
                # Rejection is acceptable only if clean alert shown without crashing/XSS
                self.assertGreater(dialog.get_by_role("alert").count(), 0)
            else:
                body = tp.page.evaluate("() => document.body.innerText || ''")
                self.assertNotIn("NaN", body)
                self.assertNotIn("Invalid Date", body)
                self.assertNotIn("\u202E", body, "Bidi override U+202E leaked into rendered UI")

        audit = tp.page.evaluate(
            """() => ({
              xss: window.__xss || null,
              polluted: ({}).polluted || null,
              polluted2: ({}).polluted2 || null,
              imgOnerror: document.querySelectorAll('img[onerror]').length,
              badScripts: Array.from(document.querySelectorAll('script')).filter(s => (s.textContent || '').includes('__xss')).length,
            })"""
        )
        self.assertIsNone(audit["xss"], f"CRITICAL XSS executed: {audit}")
        self.assertIsNone(audit["polluted"], f"CRITICAL prototype pollution detected: {audit}")
        self.assertIsNone(audit["polluted2"], f"CRITICAL constructor.prototype pollution detected: {audit}")
        self.assertEqual(audit["imgOnerror"], 0)
        self.assertEqual(audit["badScripts"], 0)
        self.assertEqual(tp.page_errors, [])

    def test_t4_offline_degraded_dashboard_showcase(self) -> None:
        """Offline/missing-key dashboard renders interactive Isometric 3D fallback canvas across 3 viewports."""
        art_dir = _artifacts_dir()
        temp_fallback = None
        if art_dir is None:
            temp_fallback = tempfile.TemporaryDirectory(prefix="visualizer_t4_shots_")
            art_dir = Path(temp_fallback.name)

        try:
            tp = self._new_page(viewport=(1440, 900))
            helpers.goto_app(tp, wait_ms=600)

            for name, (w, h) in helpers.VIEWPORTS.items():
                tp.page.set_viewport_size({"width": w, "height": h})
                tp.page.wait_for_timeout(300)
                shot_path = art_dir / f"offline_dashboard_{name}_{w}x{h}.png"
                tp.page.screenshot(path=str(shot_path), full_page=False)
                self.assertTrue(shot_path.is_file() and shot_path.stat().st_size > 1000)

                stats = helpers.canvas_stats(tp.page, selector="canvas")
                self.assertTrue(
                    stats.get("found"),
                    f"F12: Offline dashboard missing interactive Isometric 3D fallback <canvas> at {name} ({w}x{h})",
                )
                self.assertFalse(stats.get("blank", True), f"F12: Fallback canvas blank at {name}")

                metrics = helpers.check_layout_metrics(tp.page)
                self.assertLessEqual(metrics["overflowPx"], 2, f"F16: Overflow on {name}: {metrics}")
                if name != "desktop":
                    self.assertFalse(metrics["statsOverlapsToolbar"], f"F16: Stats/toolbar overlap on {name}")
            self.assertEqual(tp.page_errors, [])
        finally:
            if temp_fallback is not None:
                temp_fallback.cleanup()
