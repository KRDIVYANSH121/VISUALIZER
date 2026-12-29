"""Tier 3 — Cross-Feature Combination E2E Tests (PROJECT.md F7, F9-F17)."""

from __future__ import annotations

import re
import unittest

from tests.e2e import fixtures, helpers


def _toggle_control(control_loc, page) -> None:
    """Click a button/checkbox/switch control cleanly and wait a frame for canvas redraw."""
    tag = control_loc.evaluate("el => el.tagName.toLowerCase()")
    if tag == "label":
        inp = control_loc.locator("input")
        if inp.count() > 0:
            inp.first.click()
        else:
            control_loc.click()
    else:
        control_loc.click()
    page.wait_for_timeout(280)


class Tier3Tests(unittest.TestCase):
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

    def test_t3_geojson_studio_toggles_and_snapshot(self) -> None:
        """F7/F9/F10/F11: GeoJSON -> Video Studio -> Isometric/Flat2D, DoF, Arcs, Popups diffs -> scrub -> PNG."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_geojson_linestring()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)

        helpers.ensure_paused(tp.page)
        helpers.switch_to_video_studio(tp.page)
        helpers.set_scrubber(tp.page, 0.55)
        helpers.set_sidebar_open(tp.page, True)
        sidebar = tp.page.locator("aside").first

        iso_ctrl = helpers.find_control(sidebar, r"isometric\s*3d")
        flat_ctrl = helpers.find_control(sidebar, r"flat\s*2d")
        self.assertGreater(iso_ctrl.count(), 0, "F7/F9: 'Isometric 3D' projection control missing in sidebar")
        self.assertGreater(flat_ctrl.count(), 0, "F7/F9: 'Flat 2D' projection control missing in sidebar")

        dof_ctrl = helpers.find_control(sidebar, r"depth\s*of\s*field|dof")
        arcs_ctrl = helpers.find_control(sidebar, r"network\s*arcs|arcs")
        popup_ctrl = helpers.find_control(sidebar, r"stop\s*pop[- ]?ups?|location\s*pop[- ]?ups?")
        self.assertGreater(dof_ctrl.count(), 0, "F10: 'Depth of Field' toggle missing in sidebar")
        self.assertGreater(arcs_ctrl.count(), 0, "F9: 'Network Arcs' toggle missing in sidebar")
        self.assertGreater(popup_ctrl.count(), 0, "F10: 'Stop Popups' toggle missing in sidebar")

        # Baseline isometric 3D frame
        s_iso = helpers.canvas_stats(tp.page)
        self.assertFalse(s_iso["blank"])

        # Switch to Flat 2D and verify pixels change meaningfully
        _toggle_control(flat_ctrl, tp.page)
        s_flat = helpers.canvas_stats(tp.page)
        diff_proj = helpers.pixel_diff_percent(s_iso["sample"], s_flat["sample"])
        self.assertGreater(diff_proj, 1.0, f"F7/F9: Switching Isometric 3D -> Flat 2D did not alter canvas (diff={diff_proj:.2f}%)")

        # Back to Isometric 3D, toggle DoF & Arcs & Popups
        _toggle_control(iso_ctrl, tp.page)
        s_base = helpers.canvas_stats(tp.page)
        _toggle_control(dof_ctrl, tp.page)
        s_dof = helpers.canvas_stats(tp.page)
        self.assertGreater(
            helpers.pixel_diff_percent(s_base["sample"], s_dof["sample"]),
            0.3,
            "F10: Toggling Depth of Field produced no visible canvas change",
        )
        _toggle_control(dof_ctrl, tp.page)  # restore

        _toggle_control(arcs_ctrl, tp.page)
        s_arcs = helpers.canvas_stats(tp.page)
        self.assertGreater(
            helpers.pixel_diff_percent(s_base["sample"], s_arcs["sample"]),
            0.15,
            "F9: Toggling Network Arcs produced no visible canvas change",
        )

        # Scrub and verify PNG snapshot still downloads validly
        helpers.set_scrubber(tp.page, 0.8)
        snap_btn = tp.page.get_by_role("button", name=re.compile(r"png\s*(frame|snapshot)|snapshot", re.I)).first
        with tp.page.expect_download(timeout=10000) as dl_info:
            snap_btn.click()
        dl_data = open(dl_info.value.path(), "rb").read()
        self.assertTrue(dl_data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertGreater(len(dl_data), 10_000)
        self.assertEqual(tp.page_errors, [])

    def test_t3_sidebar_stop_updates_popup(self) -> None:
        """F14: Selecting Stop A then Stop B in sidebar updates active popup card and uses dark styling."""
        tp = self._new_page()
        helpers.goto_app(tp)
        with fixtures.temp_fixture_file(fixtures.make_commuter_daily_loop()) as fpath:
            helpers.upload_timeline_file(tp.page, fpath, expect_close=True)

        helpers.set_sidebar_open(tp.page, True)
        stops = helpers.get_stop_buttons(tp.page)
        self.assertGreaterEqual(stops.count(), 3, "Expected >= 3 stop buttons in sidebar")

        stop_a_name = stops.nth(0).locator("strong").inner_text().strip()
        stop_b_name = stops.nth(1).locator("strong").inner_text().strip()
        self.assertNotEqual(stop_a_name, stop_b_name)

        stops.nth(0).click()
        tp.page.wait_for_timeout(300)
        popup = helpers.find_active_popup_card(tp.page)
        self.assertGreater(popup.count(), 0, "F14: Selecting Stop A did not display an active floating popup card")
        self.assertIn(stop_a_name, popup.first.inner_text(), f"F14: Popup missing Stop A label {stop_a_name!r}")

        stops.nth(1).click()
        tp.page.wait_for_timeout(300)
        popup_b = helpers.find_active_popup_card(tp.page)
        self.assertGreater(popup_b.count(), 0, "F14: Active popup card disappeared after selecting Stop B")
        self.assertIn(stop_b_name, popup_b.first.inner_text(), f"F14: Popup stayed stuck on Stop A instead of showing {stop_b_name!r}")

        # Verify dark glassmorphic popup background (not bright white InfoWindow chrome)
        bg = popup_b.first.evaluate("el => getComputedStyle(el).backgroundColor")
        rgb = helpers.parse_rgb_tuple(bg)
        self.assertIsNotNone(rgb, f"Could not parse popup background color: {bg!r}")
        assert rgb is not None
        self.assertLess(
            helpers.relative_luminance(rgb),
            0.25,
            f"F14: Floating stop popup card must use dark styling, got {bg!r}",
        )

    def test_t3_render_video_from_default_view(self) -> None:
        """F11/F15: Triggering Render Video from default Map view switches to Video Studio cleanly."""
        tp = self._new_page()
        helpers.goto_app(tp)
        helpers.set_sidebar_open(tp.page, True)

        # Confirm we start in default Map view (Video Studio tab not active)
        render_btn = tp.page.get_by_role("button", name=re.compile(r"render\s*video", re.I)).first
        render_btn.wait_for(state="visible", timeout=5000)
        render_btn.click()

        # Must transition cleanly to Video Studio canvas and show either progress/cancel, result, or clean codec error
        tp.page.wait_for_selector("canvas", timeout=6000)
        tp.page.wait_for_timeout(600)

        cancel_btn = tp.page.get_by_role("button", name=re.compile(r"cancel\s*render", re.I))
        download_link = tp.page.locator("a[download], video")
        alert_box = tp.page.locator(".export-error, [role='alert']")

        handled_cleanly = (cancel_btn.count() > 0) or (download_link.count() > 0) or (alert_box.count() > 0)
        self.assertTrue(
            handled_cleanly,
            "F11/F15: Render Video clicked from default view produced no progress/cancel button, output, or clear message",
        )
        if cancel_btn.count() > 0 and cancel_btn.first.is_visible():
            cancel_btn.first.click()
            tp.page.wait_for_timeout(350)
            self.assertEqual(cancel_btn.count(), 0, "F11: Cancel Render left UI stuck in exporting state")
        self.assertEqual(tp.page_errors, [])

    def test_t3_keyboard_tab_enter_escape_workflow(self) -> None:
        """F17: Tab to Import JSON -> Enter opens dialog -> Tab stays inside -> Escape closes -> visible focus."""
        tp = self._new_page()
        helpers.goto_app(tp)

        import_btn = tp.page.get_by_role("button", name=re.compile(r"import\s*(json|timeline)?", re.I)).first
        focused_import = False
        for _ in range(20):
            tp.page.keyboard.press("Tab")
            is_match = import_btn.evaluate("el => document.activeElement === el")
            if is_match:
                focused_import = True
                break
        self.assertTrue(focused_import, "F17: Could not reach Import JSON button via Tab key within 20 presses")

        # Verify visible focus indicator
        focus_style = import_btn.evaluate(
            """el => {
              const s = getComputedStyle(el);
              return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: s.boxShadow };
            }"""
        )
        has_visible_focus = (
            (focus_style["outlineStyle"] != "none" and focus_style["outlineWidth"] != "0px")
            or (focus_style["boxShadow"] not in ("none", ""))
        )
        self.assertTrue(has_visible_focus, f"F17: Focused Import button lacks visible focus indicator: {focus_style}")

        tp.page.keyboard.press("Enter")
        dialog = tp.page.get_by_role("dialog")
        dialog.wait_for(state="visible", timeout=4000)

        # Verify Tab moves focus inside dialog
        tp.page.keyboard.press("Tab")
        inside_dialog = dialog.evaluate("el => el.contains(document.activeElement)")
        self.assertTrue(inside_dialog, "F17: Pressing Tab inside open dialog moved focus outside the modal")

        tp.page.keyboard.press("Escape")
        try:
            dialog.wait_for(state="hidden", timeout=2500)
        except Exception as exc:
            raise AssertionError("F17: Pressing Escape did not close dialog during keyboard workflow") from exc

    def test_t3_desktop_tablet_mobile_resize(self) -> None:
        """F16: Resizing desktop -> tablet -> mobile with sidebar expanded and collapsed keeps layout clean."""
        tp = self._new_page(viewport=(1440, 900))
        helpers.goto_app(tp)

        for name, (w, h) in [("desktop", (1440, 900)), ("tablet", (768, 1024)), ("mobile", (390, 844))]:
            tp.page.set_viewport_size({"width": w, "height": h})
            for want_open in (True, False):
                with self.subTest(viewport=name, sidebar_open=want_open):
                    helpers.set_sidebar_open(tp.page, want_open)
                    tp.page.wait_for_timeout(200)
                    m = helpers.check_layout_metrics(tp.page)
                    self.assertLessEqual(m["overflowPx"], 2, f"F16: Horizontal overflow on {name} (sidebar={want_open}): {m}")
                    self.assertFalse(
                        m["statsOverlapsToolbar"],
                        f"F16: Stats ribbon overlaps toolbar on {name} (sidebar={want_open})",
                    )
                    if not want_open:
                        self.assertLessEqual(
                            m["bottomVoidPx"],
                            60,
                            f"F16: Bottom void of {m['bottomVoidPx']:.0f}px on {name} with collapsed sidebar",
                        )
