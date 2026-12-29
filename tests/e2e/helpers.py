"""Shared harness utilities for VISUALIZER opaque-box E2E tests.

Safety invariants:
- Ephemeral local server ONLY (127.0.0.1:<ephemeral>), serving local dist/.
- Clean minimal server env (NO GOOGLE_MAPS_API_KEY, NO ENABLE_GEOCODE_PROXY).
- Never modifies or strips Content-Security-Policy headers.
- Never reads or logs .env or any secret values.
- Guarantees teardown of node server processes and Chrome instances.
"""

from __future__ import annotations

import atexit
import contextlib
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse

REPO_ROOT = Path(__file__).resolve().parents[2]
DIST_DIR = REPO_ROOT / "dist"
CHROME_EXECUTABLE = "/usr/bin/google-chrome"

VIEWPORTS: dict[str, tuple[int, int]] = {
    "desktop": (1440, 900),
    "tablet": (768, 1024),
    "mobile": (390, 844),
}

_ACTIVE_PROCS: list[subprocess.Popen[bytes]] = []


class PrerequisiteError(RuntimeError):
    """Raised when a required runtime prerequisite is missing (exit code 2)."""


def _cleanup_all_procs() -> None:
    for proc in list(_ACTIVE_PROCS):
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=3)
                except Exception:
                    pass
    _ACTIVE_PROCS.clear()


atexit.register(_cleanup_all_procs)


def check_prerequisites() -> None:
    if not (DIST_DIR / "index.html").is_file():
        raise PrerequisiteError(
            f"Missing {DIST_DIR / 'index.html'}. Run build first (bun run build) before E2E tests."
        )
    if not (REPO_ROOT / "server.js").is_file():
        raise PrerequisiteError(f"Missing {REPO_ROOT / 'server.js'}.")
    if shutil.which("node") is None:
        raise PrerequisiteError("`node` binary not found on PATH.")
    if not Path(CHROME_EXECUTABLE).exists():
        raise PrerequisiteError(f"Chrome executable not found at {CHROME_EXECUTABLE}.")


def assert_local_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise AssertionError(f"Disallowed URL scheme: {url!r}")
    if parsed.hostname not in ("127.0.0.1", "localhost"):
        raise AssertionError(f"SAFETY VIOLATION: Refusing to contact non-local host in E2E test: {url!r}")


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class EphemeralServer:
    """Context manager running `NODE_ENV=production node server.js --port=<ephemeral>` locally."""

    def __init__(self, extra_env: dict[str, str] | None = None) -> None:
        self.port: int = 0
        self.base_url: str = ""
        self.proc: subprocess.Popen[bytes] | None = None
        self._extra_env = extra_env or {}
        self._stderr_file: tempfile.TemporaryFile[bytes] | None = None

    def start(self, timeout_s: float = 15.0) -> "EphemeralServer":
        if self.proc is not None:
            self.stop()
        check_prerequisites()

        # Clean minimal environment: explicitly blank sensitive and server-binding
        # env vars so Node's process.loadEnvFile('.env') cannot inject real keys,
        # simulate Cloud Run, or override --port=<ephemeral>.
        env = {
            "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
            "HOME": os.environ.get("HOME", "/tmp"),
            "NODE_ENV": "production",
            "GOOGLE_MAPS_API_KEY": "",
            "ENABLE_GEOCODE_PROXY": "",
            "PORT": "",
            "K_SERVICE": "",
        }
        env.update(self._extra_env)

        max_attempts = 3
        for attempt in range(1, max_attempts + 1):
            self.port = _find_free_port()
            self.base_url = f"http://127.0.0.1:{self.port}"
            assert_local_url(self.base_url)

            self._stderr_file = tempfile.TemporaryFile()
            self.proc = subprocess.Popen(
                ["node", "server.js", f"--port={self.port}"],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=self._stderr_file,
            )
            _ACTIVE_PROCS.append(self.proc)

            deadline = time.monotonic() + timeout_s
            last_err: Exception | None = None
            retry_eaddrinuse = False
            while time.monotonic() < deadline:
                if self.proc.poll() is not None:
                    rc = self.proc.returncode
                    stderr_txt = self._read_stderr()
                    self.stop()
                    if "EADDRINUSE" in stderr_txt and attempt < max_attempts:
                        retry_eaddrinuse = True
                        break
                    raise PrerequisiteError(
                        f"Ephemeral server exited prematurely with code {rc}: {stderr_txt}"
                    )
                try:
                    resp = raw_get(self.port, "/api/health", timeout=2.0)
                    if resp.status == 200:
                        return self
                except Exception as exc:
                    last_err = exc
                time.sleep(0.12)

            if retry_eaddrinuse:
                continue

            stderr_txt = self._read_stderr()
            self.stop()
            raise PrerequisiteError(
                f"Ephemeral server on port {self.port} failed to become ready within {timeout_s}s "
                f"(last_err={last_err}): {stderr_txt}"
            )

        raise PrerequisiteError(
            f"Ephemeral server failed to bind an ephemeral port after {max_attempts} attempts due to EADDRINUSE"
        )

    def _read_stderr(self) -> str:
        if not self._stderr_file:
            return ""
        try:
            self._stderr_file.seek(0)
            return self._stderr_file.read(4000).decode("utf-8", errors="replace").strip()
        except Exception:
            return ""

    def stop(self) -> None:
        proc = self.proc
        self.proc = None
        if proc is not None:
            if proc in _ACTIVE_PROCS:
                _ACTIVE_PROCS.remove(proc)
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
                except Exception:
                    pass
        if self._stderr_file is not None:
            try:
                self._stderr_file.close()
            except Exception:
                pass
            self._stderr_file = None

    def __enter__(self) -> "EphemeralServer":
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


@dataclass
class RawResponse:
    status: int
    reason: str
    headers: list[tuple[str, str]]
    body: bytes

    def header(self, name: str) -> str | None:
        lower = name.lower()
        for k, v in self.headers:
            if k.lower() == lower:
                return v
        return None

    def headers_all(self, name: str) -> list[str]:
        lower = name.lower()
        return [v for k, v in self.headers if k.lower() == lower]

    def text(self) -> str:
        return self.body.decode("utf-8", errors="replace")

    def json(self) -> Any:
        return json.loads(self.text())


def raw_get(
    port: int,
    literal_path: str,
    headers: dict[str, str] | None = None,
    timeout: float = 10.0,
) -> RawResponse:
    """Send an HTTP GET with the literal request-target (NO client-side path normalization)."""
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        conn.putrequest("GET", literal_path, skip_host=False, skip_accept_encoding=True)
        for k, v in (headers or {}).items():
            conn.putheader(k, v)
        conn.endheaders()
        resp = conn.getresponse()
        body = resp.read()
        return RawResponse(
            status=resp.status,
            reason=resp.reason,
            headers=resp.getheaders(),
            body=body,
        )
    finally:
        conn.close()


def parse_csp(header_value: str) -> dict[str, list[str]]:
    directives: dict[str, list[str]] = {}
    for part in header_value.split(";"):
        part = part.strip()
        if not part:
            continue
        tokens = part.split()
        directives[tokens[0].lower()] = tokens[1:]
    return directives


def extract_csp_nonces(csp_header: str, directive: str = "script-src") -> list[str]:
    """Return all 'nonce-...' values found inside the given CSP directive."""
    directives = parse_csp(csp_header)
    tokens = directives.get(directive.lower(), [])
    nonces: list[str] = []
    for tok in tokens:
        m = re.fullmatch(r"'nonce-([A-Za-z0-9+/=_-]+)'", tok)
        if m:
            nonces.append(m.group(1))
    return nonces


def extract_csp_nonce(csp_header: str, directive: str = "script-src") -> str | None:
    nonces = extract_csp_nonces(csp_header, directive=directive)
    return nonces[0] if nonces else None


class _NonceTagParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.script_total = 0
        self.script_nonces: list[str] = []
        self.script_unnonced = 0
        self.stylesheet_total = 0
        self.stylesheet_nonces: list[str] = []
        self.stylesheet_unnonced = 0
        self.link_nonces: list[str] = []
        self.style_total = 0
        self.style_nonces: list[str] = []
        self.style_unnonced = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        nonce = attr_map.get("nonce", "").strip()
        if t == "script":
            self.script_total += 1
            if nonce:
                self.script_nonces.append(nonce)
            else:
                self.script_unnonced += 1
        elif t == "link":
            rel_tokens = set(attr_map.get("rel", "").lower().split())
            if nonce:
                self.link_nonces.append(nonce)
            if "stylesheet" in rel_tokens:
                self.stylesheet_total += 1
                if nonce:
                    self.stylesheet_nonces.append(nonce)
                else:
                    self.stylesheet_unnonced += 1
        elif t == "style":
            self.style_total += 1
            if nonce:
                self.style_nonces.append(nonce)
            else:
                self.style_unnonced += 1

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)


def inspect_html_nonce_coverage(html: str) -> dict[str, Any]:
    """Parse HTML with stdlib html.parser to audit total vs nonced script/stylesheet/style tags."""
    parser = _NonceTagParser()
    parser.feed(html)
    parser.close()
    return {
        "script_total": parser.script_total,
        "script_nonces": parser.script_nonces,
        "script_unnonced": parser.script_unnonced,
        "stylesheet_total": parser.stylesheet_total,
        "stylesheet_nonces": parser.stylesheet_nonces,
        "stylesheet_unnonced": parser.stylesheet_unnonced,
        "link_nonces": parser.link_nonces,
        "style_total": parser.style_total,
        "style_nonces": parser.style_nonces,
        "style_unnonced": parser.style_unnonced,
    }


def extract_html_nonces(html: str) -> dict[str, list[str]]:
    cov = inspect_html_nonce_coverage(html)
    return {
        "script": cov["script_nonces"],
        "link": cov["link_nonces"],
        "style": cov["style_nonces"],
    }


# ---------------------------------------------------------------------------
# Playwright Browser Session & Network Isolation
# ---------------------------------------------------------------------------

_CSP_INIT_SCRIPT = r"""
window.__cspViolations = [];
document.addEventListener('securitypolicyviolation', (e) => {
  window.__cspViolations.push({
    blockedURI: e.blockedURI || '',
    violatedDirective: e.violatedDirective || '',
    effectiveDirective: e.effectiveDirective || '',
    originalPolicy: e.originalPolicy || '',
    sourceFile: e.sourceFile || '',
    lineNumber: e.lineNumber || 0,
  });
});
"""


@dataclass
class TrackedPage:
    page: Any
    context: Any
    base_url: str
    console_errors: list[str] = field(default_factory=list)
    csp_console_violations: list[str] = field(default_factory=list)
    external_aborted: list[str] = field(default_factory=list)
    page_errors: list[str] = field(default_factory=list)
    failed_same_origin: list[tuple[int, str]] = field(default_factory=list)

    def get_csp_violations(self) -> list[dict]:
        return self.page.evaluate("() => Array.isArray(window.__cspViolations) ? window.__cspViolations : []")

    def same_origin_csp_violations(self) -> list[str]:
        """Return all securitypolicyviolation events and console CSP violations.

        Playwright's route.abort('blockedbyclient') triggers ERR_BLOCKED_BY_CLIENT,
        NOT securitypolicyviolation, so every CSP event is a genuine policy defect.
        """
        problems: list[str] = []
        for v in self.get_csp_violations():
            blocked = (v.get("blockedURI") or "").strip()
            problems.append(
                f"securitypolicyviolation: directive={v.get('effectiveDirective')} "
                f"blocked={blocked!r} src={v.get('sourceFile')!r}"
            )
        for msg in self.csp_console_violations:
            problems.append(f"console-csp: {msg}")
        return problems

    def close(self) -> None:
        with contextlib.suppress(Exception):
            self.context.close()


class BrowserManager:
    """Manages a single headless Chrome instance for a test class or run."""

    def __init__(self) -> None:
        self._pw: Any = None
        self.browser: Any = None

    def start(self) -> "BrowserManager":
        check_prerequisites()
        try:
            from playwright.sync_api import sync_playwright

            self._pw = sync_playwright().start()
            self.browser = self._pw.chromium.launch(
                executable_path=CHROME_EXECUTABLE,
                headless=True,
                args=[
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-gpu-sandbox",
                    "--enable-unsafe-swiftshader",
                    "--ignore-gpu-blocklist",
                ],
            )
        except Exception as exc:
            self.stop()
            raise PrerequisiteError(f"Failed to launch Playwright Chrome at {CHROME_EXECUTABLE}: {exc}") from exc
        return self

    def new_tracked_page(
        self,
        base_url: str,
        viewport: tuple[int, int] = (1440, 900),
        reduced_motion: str | None = None,
        accept_downloads: bool = True,
        ignore_same_origin_api_status: bool = False,
    ) -> TrackedPage:
        assert_local_url(base_url)
        ctx_kwargs: dict[str, Any] = {
            "viewport": {"width": viewport[0], "height": viewport[1]},
            "accept_downloads": accept_downloads,
        }
        if reduced_motion is not None:
            ctx_kwargs["reduced_motion"] = reduced_motion

        context = self.browser.new_context(**ctx_kwargs)
        page = context.new_page()
        page.set_default_timeout(12000)

        tp = TrackedPage(page=page, context=context, base_url=base_url)
        page.add_init_script(_CSP_INIT_SCRIPT)

        base_parsed = urlparse(base_url)
        base_origin_tuple = (
            base_parsed.scheme,
            base_parsed.hostname,
            base_parsed.port or (443 if base_parsed.scheme == "https" else 80),
        )
        blocked_external_hosts = {
            "maps.googleapis.com",
            "maps.gstatic.com",
            "fonts.googleapis.com",
            "fonts.gstatic.com",
        }

        def _is_same_origin(url: str) -> bool:
            p = urlparse(url)
            port = p.port or (443 if p.scheme == "https" else 80 if p.scheme == "http" else None)
            return (p.scheme, p.hostname, port) == base_origin_tuple

        def _extract_blocked_host(text: str) -> str:
            m = re.search(r"https?://([^\s/:?#]+)", text)
            return (m.group(1) if m else "").lower()

        def handle_route(route: Any) -> None:
            req_url: str = route.request.url
            parsed = urlparse(req_url)
            if req_url.startswith(("data:", "blob:", "about:")):
                route.continue_()
                return
            if _is_same_origin(req_url):
                route.continue_()
                return
            host = (parsed.hostname or "").lower()
            if host == "fonts.googleapis.com":
                route.fulfill(status=200, content_type="text/css; charset=utf-8", body="")
                return
            tp.external_aborted.append(req_url)
            route.abort("blockedbyclient")

        page.route("**/*", handle_route)

        def on_console(msg: Any) -> None:
            if msg.type != "error":
                return
            txt = msg.text or ""
            if "Content Security Policy" in txt or "Refused to" in txt:
                tp.csp_console_violations.append(txt)
            # Filter network-abort console noise caused strictly by route.abort('blockedbyclient')
            if "ERR_BLOCKED_BY_CLIENT" in txt:
                loc_url = ""
                try:
                    loc = msg.location
                    if isinstance(loc, dict):
                        loc_url = str(loc.get("url") or "")
                except Exception:
                    loc_url = ""
                host = (urlparse(loc_url).hostname or "").lower() if loc_url else _extract_blocked_host(txt)
                if not host or host in blocked_external_hosts or host.endswith(".googleapis.com") or host.endswith(".gstatic.com"):
                    return
            tp.console_errors.append(txt)

        page.on("console", on_console)
        page.on("pageerror", lambda err: tp.page_errors.append(str(err)))

        def on_response(resp: Any) -> None:
            if not _is_same_origin(resp.url):
                return
            if ignore_same_origin_api_status and urlparse(resp.url).path.startswith("/api/"):
                return
            if resp.status >= 400:
                tp.failed_same_origin.append((resp.status, resp.url))

        page.on("response", on_response)
        return tp

    def stop(self) -> None:
        if self.browser is not None:
            with contextlib.suppress(Exception):
                self.browser.close()
            self.browser = None
        if self._pw is not None:
            with contextlib.suppress(Exception):
                self._pw.stop()
            self._pw = None

    def __enter__(self) -> "BrowserManager":
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


def goto_app(tp: TrackedPage, wait_ms: int = 450) -> None:
    tp.page.goto(tp.base_url + "/", wait_until="domcontentloaded")
    tp.page.wait_for_selector("header, .topbar, [role='banner']", timeout=10000)
    if wait_ms > 0:
        tp.page.wait_for_timeout(wait_ms)


# ---------------------------------------------------------------------------
# Resilient Opaque-Box Semantic Locators
# ---------------------------------------------------------------------------

def open_import_modal(page: Any) -> Any:
    """Click the Import JSON button and wait for the dialog."""
    btn = page.get_by_role("button", name=re.compile(r"import\s*(json|timeline)?|upload", re.I)).first
    btn.wait_for(state="visible", timeout=8000)
    btn.click()
    dialog = page.get_by_role("dialog")
    dialog.wait_for(state="visible", timeout=6000)
    return dialog


def upload_timeline_file(page: Any, file_path: Path, expect_close: bool = True, timeout_ms: int = 15000) -> Any:
    """Open import modal (if not already open) and set input[type=file]."""
    dialog = page.get_by_role("dialog")
    if dialog.count() == 0 or not dialog.first.is_visible():
        dialog = open_import_modal(page)
    file_input = dialog.locator('input[type="file"]').first
    file_input.set_input_files(str(file_path), timeout=timeout_ms)
    if expect_close:
        dialog.wait_for(state="hidden", timeout=timeout_ms)
    return dialog


def load_synthetic_demo_via_modal(page: Any) -> None:
    dialog = open_import_modal(page)
    btn = dialog.get_by_role("button", name=re.compile(r"synthetic|demo|test\s*track", re.I)).first
    btn.wait_for(state="visible", timeout=5000)
    btn.click()
    dialog.wait_for(state="hidden", timeout=6000)


def is_video_studio_active(page: Any) -> bool:
    """Return True only when Video Studio mode is genuinely active (not merely any canvas on Map view)."""
    tab = page.get_by_role("button", name=re.compile(r"video\s*studio", re.I))
    if tab.count() == 0:
        tab = page.get_by_role("tab", name=re.compile(r"video\s*studio", re.I))
    if tab.count() == 0:
        return False

    tab_active = bool(
        tab.first.evaluate(
            """(el) => {
              const pressed = el.getAttribute('aria-pressed');
              const selected = el.getAttribute('aria-selected');
              const state = el.getAttribute('data-state');
              const dataActive = el.getAttribute('data-active');
              if (pressed === 'true' || selected === 'true' || state === 'active' || dataActive === 'true') {
                return true;
              }
              return el.classList.contains('active') || el.classList.contains('is-active');
            }"""
        )
    )
    if not tab_active:
        return False

    # Also verify studio-specific DOM cues exist (studio container, snapshot/render controls, or canvas)
    has_studio_cue = bool(
        page.evaluate(
            """() => {
              const studioEl = document.querySelector(
                ".video-studio, .studio-stage, .studio-canvas, [data-testid='video-studio'], [data-mode='studio']"
              );
              if (studioEl) {
                const r = studioEl.getBoundingClientRect();
                if (r.width > 10 && r.height > 10) return true;
              }
              const buttons = Array.from(document.querySelectorAll("button"));
              const hasStudioBtn = buttons.some((b) =>
                /png\\s*(frame|snapshot)|snapshot|render\\s*video|cancel\\s*render/i.test(b.innerText || b.getAttribute("aria-label") || "")
              );
              const hasCanvas = Array.from(document.querySelectorAll("canvas")).some((c) => {
                const r = c.getBoundingClientRect();
                return r.width > 50 && r.height > 50 && getComputedStyle(c).visibility !== 'hidden';
              });
              return hasStudioBtn || hasCanvas;
            }"""
        )
    )
    return has_studio_cue


def switch_to_video_studio(page: Any, timeout_ms: int = 8000) -> None:
    btn = page.get_by_role("button", name=re.compile(r"video\s*studio", re.I)).first
    btn.wait_for(state="visible", timeout=6000)
    btn.click()
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    while time.monotonic() < deadline:
        if is_video_studio_active(page):
            page.wait_for_selector("canvas", timeout=4000)
            page.wait_for_timeout(250)
            return
        page.wait_for_timeout(100)
    raise AssertionError("Video Studio tab did not become active after clicking 'Video Studio'")


def switch_to_map_view(page: Any) -> None:
    btn = page.get_by_role("button", name=re.compile(r"(live\s*)?google\s*map|map\s*view", re.I)).first
    btn.wait_for(state="visible", timeout=6000)
    btn.click()
    page.wait_for_timeout(250)


def is_sidebar_open(page: Any) -> bool:
    aside = page.locator("aside, [aria-label*='controls' i]")
    return aside.count() > 0 and aside.first.is_visible()


def set_sidebar_open(page: Any, want_open: bool) -> None:
    if is_sidebar_open(page) == want_open:
        return
    btn = page.get_by_role("button", name=re.compile(r"(hide|show|toggle).*(controls|panel|sidebar)", re.I)).first
    btn.wait_for(state="visible", timeout=5000)
    btn.click()
    page.wait_for_timeout(200)


def ensure_paused(page: Any) -> None:
    pause_btn = page.get_by_role("button", name=re.compile(r"pause", re.I))
    if pause_btn.count() > 0 and pause_btn.first.is_visible():
        pause_btn.first.click()
        page.wait_for_timeout(120)


def get_scrubber(page: Any) -> Any:
    return page.get_by_role("slider", name=re.compile(r"timeline|playback|position|scrub", re.I)).first


def set_scrubber(page: Any, value: float) -> None:
    slider = get_scrubber(page)
    slider.wait_for(state="visible", timeout=5000)
    clamped = max(0.0, min(1.0, value))
    slider.fill(str(clamped))
    slider.dispatch_event("input")
    slider.dispatch_event("change")
    page.wait_for_timeout(220)


def get_stop_buttons(page: Any) -> Any:
    return page.locator(".stops-list button, aside [class*='stop'] button, button.stop-item")


def find_control(container: Any, pattern: str) -> Any:
    """Locate an INTERACTIVE control matching regex pattern (never bare prose/headings)."""
    rx = re.compile(pattern, re.I)
    for role in ("button", "link", "checkbox", "radio", "switch", "combobox", "tab", "option", "menuitem", "textbox", "spinbutton", "slider"):
        loc = container.get_by_role(role, name=rx)
        if loc.count() > 0:
            return loc.first
    # Check <select> options (hidden inside native <select> so get_by_role("option") misses them)
    opt_loc = container.locator("select option").filter(has_text=rx)
    if opt_loc.count() > 0:
        return opt_loc.first
    # Check <select> / <input> associated labels (never stray prose elements)
    lbl_with_input = container.locator("label").filter(has_text=rx)
    for idx in range(min(lbl_with_input.count(), 5)):
        cand = lbl_with_input.nth(idx)
        is_associated = bool(
            cand.evaluate(
                """(el) => {
                  if (el.querySelector('input, select, textarea, button')) return true;
                  const htmlFor = el.getAttribute('for');
                  if (!htmlFor) return false;
                  const target = document.getElementById(htmlFor);
                  return Boolean(target && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(target.tagName));
                }"""
            )
        )
        if is_associated:
            return cand
    # Direct <input> / <select> matching aria-label / name / placeholder
    direct_inputs = container.locator("input, select, textarea")
    for idx in range(min(direct_inputs.count(), 30)):
        cand = direct_inputs.nth(idx)
        meta = cand.evaluate(
            """(el) => [
              el.getAttribute('aria-label') || '',
              el.getAttribute('name') || '',
              el.getAttribute('placeholder') || '',
              el.getAttribute('title') || '',
            ].join(' ')"""
        )
        if rx.search(meta):
            return cand
    return container.locator("[data-e2e-missing-control='true']")


def toggle_or_select_control(container: Any, pattern: str, page: Any) -> bool:
    """Activate a matching interactive control (button/checkbox/switch/label OR <select>/<option>)."""
    loc = find_control(container, pattern)
    if loc.count() == 0:
        return False
    tag = loc.evaluate("el => el.tagName.toLowerCase()")
    if tag == "option":
        value = loc.evaluate("el => el.value")
        select_loc = loc.locator("xpath=ancestor::select[1]")
        select_loc.select_option(value=value)
    elif tag == "select":
        rx = re.compile(pattern, re.I)
        matched_val = loc.evaluate(
            """(sel, pat) => {
              const r = new RegExp(pat, 'i');
              const opt = Array.from(sel.options).find(o => r.test(o.text || '') || r.test(o.value || ''));
              return opt ? opt.value : null;
            }""",
            rx.pattern,
        )
        if matched_val is None:
            return False
        loc.select_option(value=matched_val)
    elif tag == "label":
        inp = loc.locator("input")
        sel = loc.locator("select")
        if inp.count() > 0:
            inp.first.click()
        elif sel.count() > 0:
            rx = re.compile(pattern, re.I)
            matched_val = sel.first.evaluate(
                """(s, pat) => {
                  const r = new RegExp(pat, 'i');
                  const opt = Array.from(s.options).find(o => r.test(o.text || '') || r.test(o.value || ''));
                  return opt ? opt.value : null;
                }""",
                rx.pattern,
            )
            if matched_val is not None:
                sel.first.select_option(value=matched_val)
            else:
                return False
        else:
            html_for = loc.evaluate("el => el.getAttribute('for') || ''")
            if html_for:
                page.locator(f"#{html_for}").first.click()
            else:
                loc.click()
    else:
        loc.click()
    page.wait_for_timeout(280)
    return True


def find_active_popup_card(page: Any) -> Any:
    """Locate the floating stop popup card on either live Google Map or offline fallback.

    Strictly avoids matching the sidebar 'Important Locations' header or outer app-shell.
    """
    selectors = [
        "[data-testid='stop-popup']",
        "[data-testid='location-popup']",
        ".stage-area .map-infowindow",
        ".stage-area .stop-popup-card",
        ".stage-area .glass-popup",
        ".stage-area .offline-popup-card",
        ".stage-area .map-popup-card",
        ".stage-area [role='region'][aria-label*='location' i]",
        ".stage-area [role='region'][aria-label*='stop' i]",
        ".stage-area [role='dialog']",
        ".map-infowindow",
    ]
    for sel in selectors:
        loc = page.locator(sel)
        if loc.count() > 0 and loc.first.is_visible():
            return loc.first
    return page.locator(
        ".stage-area .stop-popup-card, .stage-area .glass-popup, .stage-area .offline-popup-card, "
        ".stage-area .map-popup-card, .stage-area .map-infowindow, "
        ".stage-area [role='region'][aria-label*='location' i], "
        ".stage-area [role='region'][aria-label*='stop' i], "
        "[data-testid='stop-popup'], [data-testid='location-popup']"
    )


# ---------------------------------------------------------------------------
# Canvas Pixel & Visual Style Helpers
# ---------------------------------------------------------------------------

def canvas_stats(page: Any, selector: str = "canvas") -> dict[str, Any]:
    return page.evaluate(
        """(sel) => {
          const canvases = Array.from(document.querySelectorAll(sel));
          const c = canvases.find((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 10 && r.height > 10 && getComputedStyle(el).visibility !== 'hidden';
          }) || canvases[0];
          if (!c) return { found: false };
          const w = c.width;
          const h = c.height;
          const rect = c.getBoundingClientRect();
          if (w === 0 || h === 0) return { found: true, width: w, height: h, rectW: rect.width, rectH: rect.height, blank: true };
          let ctx;
          try {
            ctx = c.getContext('2d');
          } catch (e) {
            return { found: true, width: w, height: h, error: String(e) };
          }
          if (!ctx) return { found: true, width: w, height: h, error: 'no 2d context' };
          const sw = 64, sh = 48;
          const off = document.createElement('canvas');
          off.width = sw;
          off.height = sh;
          const octx = off.getContext('2d');
          octx.drawImage(c, 0, 0, sw, sh);
          const data = octx.getImageData(0, 0, sw, sh).data;
          let sum = 0, sumSq = 0, nonTransparent = 0;
          const colors = new Set();
          const sample = [];
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
            if (a > 0) nonTransparent++;
            const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            sum += luma;
            sumSq += luma * luma;
            colors.add((r >> 3) * 1024 + (g >> 3) * 32 + (b >> 3));
            sample.push(r, g, b, a);
          }
          const n = data.length / 4;
          const mean = sum / n;
          const variance = Math.max(0, sumSq / n - mean * mean);
          return {
            found: true,
            width: w,
            height: h,
            rectW: rect.width,
            rectH: rect.height,
            nonTransparent,
            uniqueSampleColors: colors.size,
            meanLuma: mean,
            variance,
            blank: nonTransparent === 0 || (colors.size <= 1 && variance < 0.5),
            sample,
          };
        }""",
        selector,
    )


def pixel_diff_percent(sample_a: list[int], sample_b: list[int], threshold: int = 8) -> float:
    if not sample_a or not sample_b or len(sample_a) != len(sample_b):
        return 100.0
    total = len(sample_a) // 4
    diff_count = 0
    for i in range(0, len(sample_a), 4):
        if (
            abs(sample_a[i] - sample_b[i]) > threshold
            or abs(sample_a[i + 1] - sample_b[i + 1]) > threshold
            or abs(sample_a[i + 2] - sample_b[i + 2]) > threshold
            or abs(sample_a[i + 3] - sample_b[i + 3]) > threshold
        ):
            diff_count += 1
    return (diff_count / max(total, 1)) * 100.0


def parse_rgba_tuple(css_color: str) -> tuple[int, int, int, float] | None:
    s = (css_color or "").strip()
    m = re.match(
        r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9]*\.?[0-9]+))?\s*\)",
        s,
    )
    if m:
        alpha = float(m.group(4)) if m.group(4) is not None else 1.0
        return int(m.group(1)), int(m.group(2)), int(m.group(3)), max(0.0, min(1.0, alpha))
    m_hex = re.match(r"^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$", s)
    if m_hex:
        hx = m_hex.group(1)
        alpha = int(m_hex.group(2), 16) / 255.0 if m_hex.group(2) else 1.0
        return int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16), alpha
    return None


def parse_rgb_tuple(css_color: str) -> tuple[int, int, int] | None:
    rgba = parse_rgba_tuple(css_color)
    if rgba is None:
        return None
    return rgba[0], rgba[1], rgba[2]


def get_effective_bg_rgb(locator: Any) -> tuple[int, int, int] | None:
    """Composite background colors up the DOM ancestor chain (base white if fully transparent)."""
    layers: list[str] = locator.evaluate(
        """(el) => {
          const out = [];
          let cur = el;
          while (cur && cur.nodeType === 1) {
            out.push(getComputedStyle(cur).backgroundColor || '');
            cur = cur.parentElement;
          }
          return out;
        }"""
    )
    # Composite bottom-up starting over the browser default white canvas
    bg_r, bg_g, bg_b = 255.0, 255.0, 255.0
    parsed_any = False
    for css_col in reversed(layers):
        rgba = parse_rgba_tuple(css_col)
        if rgba is None:
            continue
        parsed_any = True
        r, g, b, a = rgba
        if a <= 0.0:
            continue
        bg_r = r * a + bg_r * (1.0 - a)
        bg_g = g * a + bg_g * (1.0 - a)
        bg_b = b * a + bg_b * (1.0 - a)
    if not parsed_any:
        return None
    return int(round(bg_r)), int(round(bg_g)), int(round(bg_b))


def relative_luminance(rgb: tuple[int, int, int]) -> float:
    def chan(c: int) -> float:
        v = c / 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4

    r, g, b = rgb
    return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b)


def contrast_ratio(fg_rgb: tuple[int, int, int], bg_rgb: tuple[int, int, int]) -> float:
    l1 = relative_luminance(fg_rgb)
    l2 = relative_luminance(bg_rgb)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


def inspect_theme_tokens(page: Any) -> dict[str, Any]:
    return page.evaluate(
        """() => {
          const root = getComputedStyle(document.documentElement);
          const body = getComputedStyle(document.body);
          const app = document.querySelector('.app-shell') || document.body;
          const appStyle = getComputedStyle(app);
          const vars = {};

          const isRootSelector = (selText) => {
            if (!selText) return false;
            return selText.split(',').some((part) => {
              const t = part.trim();
              return t === ':root' || t === ':host';
            });
          };

          const walkRules = (rules) => {
            if (!rules) return;
            for (const rule of Array.from(rules)) {
              if (rule.selectorText && isRootSelector(rule.selectorText) && rule.style) {
                for (let i = 0; i < rule.style.length; i++) {
                  const name = rule.style[i];
                  if (name.startsWith('--')) vars[name] = root.getPropertyValue(name).trim();
                }
              }
              if (rule.cssRules) {
                walkRules(rule.cssRules);
              }
            }
          };

          for (const sheet of Array.from(document.styleSheets)) {
            let rules;
            try { rules = sheet.cssRules; } catch { continue; }
            walkRules(rules);
          }

          // Count distinct floating glass panel containers (excluding small .stat-pill spans)
          const panelSelector = 'header, aside, footer, .panel-card, .stats-ribbon, .playback-bar, .top-bar, .map-type-bar, [class*="panel"]';
          const glassSet = new Set();
          for (const el of Array.from(document.querySelectorAll(panelSelector))) {
            const r = el.getBoundingClientRect();
            if (r.width < 40 || r.height < 24) continue;
            const st = getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden') continue;
            const bf = st.backdropFilter || st.webkitBackdropFilter || '';
            if (bf.includes('blur(')) glassSet.add(el);
          }

          const tabularEls = Array.from(document.querySelectorAll('.stat-pill strong, .scrubber-labels, .mode-dist, [class*="metric"], [class*="telemetry"]')).filter((el) => {
            return (getComputedStyle(el).fontVariantNumeric || '').includes('tabular-nums');
          }).length;

          // Collect concrete muted text sample color if available
          const mutedSelectors = ['.brand-text span', '.text-muted', '[class*="muted"]', '.stat-pill span', 'aside small', 'aside p'];
          let mutedColor = null;
          for (const sel of mutedSelectors) {
            const el = document.querySelector(sel);
            if (el) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                mutedColor = getComputedStyle(el).color;
                break;
              }
            }
          }

          const bodyBg = body.backgroundColor;
          const appBg = appStyle.backgroundColor;
          const allCssText = Object.values(vars).join(' ') + ' ' + bodyBg + ' ' + appBg;
          const lower = allCssText.toLowerCase();
          const hasCyan = ['#22d3ee', '#38bdf8', '34, 211, 238', '56, 189, 248'].some((t) => lower.includes(t));
          const hasViolet = ['#8b5cf6', '#a78bfa', '139, 92, 246', '167, 139, 250'].some((t) => lower.includes(t));
          const hasAmber = ['#f59e0b', '#fbbf24', '245, 158, 11', '251, 191, 36'].some((t) => lower.includes(t));

          return {
            bodyBg,
            appBg,
            bodyFontFamily: body.fontFamily || '',
            appFontFamily: appStyle.fontFamily || '',
            cssVars: vars,
            glassPanelCount: glassSet.size,
            tabularNumsCount: tabularEls,
            allCssText,
            hasCyan,
            hasViolet,
            hasAmber,
            mutedColor,
          };
        }"""
    )


def check_layout_metrics(page: Any) -> dict[str, Any]:
    return page.evaluate(
        """() => {
          const scrollWidth = document.documentElement.scrollWidth;
          const clientWidth = document.documentElement.clientWidth;
          const innerHeight = window.innerHeight;
          const pick = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return null;
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const stats = pick('.stats-ribbon, [aria-label="Timeline metrics"]');
          const mapToolbar = pick('.map-type-bar, [aria-label*="view style" i]');
          const stage = pick('.stage-area');
          const footer = pick('footer, .playback-bar');
          const aside = pick('aside, .sidebar');
          let bottomVoidPx = 0;
          if (stage && footer) {
            bottomVoidPx = Math.max(0, footer.top - stage.bottom);
          }
          const overlap = (a, b, tol = 2) => {
            if (!a || !b) return false;
            return !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol);
          };
          return {
            scrollWidth,
            clientWidth,
            innerHeight,
            overflowPx: scrollWidth - clientWidth,
            foundStats: stats !== null,
            foundToolbar: mapToolbar !== null,
            foundStage: stage !== null,
            foundFooter: footer !== null,
            foundAside: aside !== null,
            statsRect: stats,
            mapToolbarRect: mapToolbar,
            statsOverlapsToolbar: overlap(stats, mapToolbar),
            stageRect: stage,
            footerRect: footer,
            asideRect: aside,
            bottomVoidPx,
          };
        }"""
    )


def parse_displayed_stop_count(page: Any) -> int | None:
    """Read stop count from the stats ribbon pill (`<N> stops`)."""
    txt = page.locator(".stats-ribbon, [aria-label='Timeline metrics']").first.inner_text()
    m = re.search(r"(\d+)\s*stops?\b", txt, re.I)
    return int(m.group(1)) if m else None
