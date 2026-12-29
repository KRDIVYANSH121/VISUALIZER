#!/usr/bin/env python3
"""Canonical CLI runner for VISUALIZER opaque-box E2E tests (Tiers 1-4).

Usage:
  python3 tests/e2e/run_e2e.py --tier <1|2|3|4|all> [--smoke]
      [--artifacts-dir <path>] [--keep-artifacts] [--json-report <path>] [-v]

Exit codes:
  0 — all selected tests passed
  1 — one or more tests failed or errored
  2 — harness/prerequisite error (missing dist/, node, Chrome, etc.)
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Any

# Allow invoking as `python3 tests/e2e/run_e2e.py` from repo root.
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tests.e2e import helpers  # noqa: E402

SMOKE_TEST_IDS = [
    "tests.e2e.test_tier1.Tier1Tests.test_t1_health_endpoint",
    "tests.e2e.test_tier1.Tier1Tests.test_t1_mode_switcher",
    "tests.e2e.test_tier1.Tier1Tests.test_t1_video_studio_canvas_render",
]


def _short_reason(tb_text: str) -> str:
    lines = [ln.strip() for ln in tb_text.strip().splitlines() if ln.strip()]
    if not lines:
        return "unknown failure"
    last = lines[-1]
    return last if len(last) <= 220 else last[:217] + "..."


def _collect_suite(tier: str, smoke: bool) -> tuple[list[tuple[str, unittest.TestSuite]], int]:
    loader = unittest.TestLoader()
    if smoke:
        suite = unittest.TestSuite()
        for tid in SMOKE_TEST_IDS:
            suite.addTests(loader.loadTestsFromName(tid))
        return [("smoke", suite)], suite.countTestCases()

    mapping = {
        "1": [("tier1", "tests.e2e.test_tier1")],
        "2": [("tier2", "tests.e2e.test_tier2")],
        "3": [("tier3", "tests.e2e.test_tier3")],
        "4": [("tier4", "tests.e2e.test_tier4")],
        "all": [
            ("tier1", "tests.e2e.test_tier1"),
            ("tier2", "tests.e2e.test_tier2"),
            ("tier3", "tests.e2e.test_tier3"),
            ("tier4", "tests.e2e.test_tier4"),
        ],
    }
    suites: list[tuple[str, unittest.TestSuite]] = []
    total = 0
    for label, mod_name in mapping[tier]:
        s = loader.loadTestsFromName(mod_name)
        suites.append((label, s))
        total += s.countTestCases()
    return suites, total


class _StructuredResult(unittest.TestResult):
    def __init__(self, verbose: bool = False) -> None:
        super().__init__()
        self.verbose = verbose
        self.passed: list[str] = []
        self.failed_items: list[dict[str, str]] = []
        self.error_items: list[dict[str, str]] = []
        self.skipped_items: list[dict[str, str]] = []
        self._had_problem = False

    def startTest(self, test: unittest.TestCase) -> None:
        super().startTest(test)
        self._had_problem = False
        if self.verbose:
            print(f"  RUN  {test.id()}", flush=True)

    def addSuccess(self, test: unittest.TestCase) -> None:
        super().addSuccess(test)
        self.passed.append(test.id())
        if self.verbose:
            print(f"  PASS {test.id()}", flush=True)

    def addFailure(self, test: unittest.TestCase, err: Any) -> None:
        super().addFailure(test, err)
        self._had_problem = True
        msg = _short_reason(self._exc_info_to_string(err, test))
        self.failed_items.append({"test": test.id(), "reason": msg})
        if self.verbose:
            print(f"  FAIL {test.id()} :: {msg}", flush=True)

    def addError(self, test: unittest.TestCase, err: Any) -> None:
        super().addError(test, err)
        self._had_problem = True
        msg = _short_reason(self._exc_info_to_string(err, test))
        self.error_items.append({"test": test.id(), "reason": msg})
        if self.verbose:
            print(f"  ERR  {test.id()} :: {msg}", flush=True)

    def addSkip(self, test: unittest.TestCase, reason: str) -> None:
        super().addSkip(test, reason)
        self._had_problem = True
        self.skipped_items.append({"test": test.id(), "reason": reason})
        if self.verbose:
            print(f"  SKIP {test.id()} :: {reason}", flush=True)

    def addSubTest(self, test: unittest.TestCase, subtest: unittest.TestCase, err: Any) -> None:
        super().addSubTest(test, subtest, err)
        if err is not None:
            self._had_problem = True
            msg = _short_reason(self._exc_info_to_string(err, subtest))
            entry = {"test": subtest.id(), "reason": msg}
            if issubclass(err[0], test.failureException):
                self.failed_items.append(entry)
                if self.verbose:
                    print(f"  FAIL {subtest.id()} :: {msg}", flush=True)
            else:
                self.error_items.append(entry)
                if self.verbose:
                    print(f"  ERR  {subtest.id()} :: {msg}", flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run VISUALIZER opaque-box E2E tests")
    parser.add_argument("--tier", choices=["1", "2", "3", "4", "all"], default="all", help="Tier to execute")
    parser.add_argument("--smoke", action="store_true", help="Run fast smoke subset (3 tests)")
    parser.add_argument("--artifacts-dir", type=str, default=None, help="Directory to store captured screenshots")
    parser.add_argument("--keep-artifacts", action="store_true", help="Keep temporary artifacts directory on exit")
    parser.add_argument("--json-report", type=str, default=None, help="Optional path to write JSON summary report")
    parser.add_argument("-v", "--verbose", action="store_true", help="Print each test result live")
    args = parser.parse_args(argv)

    try:
        helpers.check_prerequisites()
    except helpers.PrerequisiteError as exc:
        print(f"PREREQUISITE ERROR: {exc}", file=sys.stderr)
        return 2

    created_temp_dir: Path | None = None
    if args.artifacts_dir:
        art_dir = Path(args.artifacts_dir).resolve()
        art_dir.mkdir(parents=True, exist_ok=True)
    else:
        created_temp_dir = Path(tempfile.mkdtemp(prefix="visualizer_e2e_"))
        art_dir = created_temp_dir

    os.environ["VISUALIZER_E2E_ARTIFACTS_DIR"] = str(art_dir)

    t0 = time.monotonic()
    suites, total_declared = _collect_suite(args.tier, args.smoke)
    summary_tiers: dict[str, dict[str, Any]] = {}
    all_failures: list[dict[str, str]] = []
    all_errors: list[dict[str, str]] = []
    total_passed = 0
    total_failed = 0
    total_errors = 0
    total_skipped = 0

    try:
        for label, suite in suites:
            ts = time.monotonic()
            print(f"\n=== Running {label} ({suite.countTestCases()} tests) ===", flush=True)
            res = _StructuredResult(verbose=args.verbose)
            suite.run(res)
            dur = time.monotonic() - ts

            # Note: subTest failures also add to parent's failure/error list in unittest;
            # keep exact unique counts cleanly based on test/subtest entries.
            passed_n = len(res.passed)
            failed_n = len(res.failed_items)
            errors_n = len(res.error_items)
            skipped_n = len(res.skipped_items)
            total_passed += passed_n
            total_failed += failed_n
            total_errors += errors_n
            total_skipped += skipped_n
            all_failures.extend(res.failed_items)
            all_errors.extend(res.error_items)

            summary_tiers[label] = {
                "tests": suite.countTestCases(),
                "passed": passed_n,
                "failed": failed_n,
                "errors": errors_n,
                "skipped": skipped_n,
                "duration_s": round(dur, 2),
            }
            print(
                f"--- {label}: passed={passed_n} failed={failed_n} errors={errors_n} "
                f"skipped={skipped_n} ({dur:.2f}s) ---",
                flush=True,
            )
    except helpers.PrerequisiteError as exc:
        print(f"HARNESS ERROR: {exc}", file=sys.stderr)
        return 2
    finally:
        helpers._cleanup_all_procs()
        if created_temp_dir is not None and not args.keep_artifacts:
            shutil.rmtree(created_temp_dir, ignore_errors=True)
        elif created_temp_dir is not None and args.keep_artifacts:
            print(f"Artifacts kept at: {created_temp_dir}")

    total_dur = time.monotonic() - t0
    report = {
        "mode": "smoke" if args.smoke else f"tier:{args.tier}",
        "total_declared": total_declared,
        "passed": total_passed,
        "failed": total_failed,
        "errors": total_errors,
        "skipped": total_skipped,
        "duration_s": round(total_dur, 2),
        "tiers": summary_tiers,
        "failures": all_failures,
        "errors_detail": all_errors,
    }

    print("\n================ E2E SUMMARY ================")
    for label, stats in summary_tiers.items():
        print(
            f"  {label:6s}: passed={stats['passed']:2d}  failed={stats['failed']:2d}  "
            f"errors={stats['errors']:2d}  skipped={stats['skipped']:2d}  ({stats['duration_s']:.2f}s)"
        )
    print(
        f"  TOTAL : passed={total_passed:2d}  failed={total_failed:2d}  "
        f"errors={total_errors:2d}  skipped={total_skipped:2d}  ({total_dur:.2f}s)"
    )

    if all_failures:
        print("\nFailed assertions:")
        for item in all_failures:
            print(f"  - {item['test']}: {item['reason']}")
    if all_errors:
        print("\nErrors:")
        for item in all_errors:
            print(f"  - {item['test']}: {item['reason']}")

    if args.json_report:
        rp = Path(args.json_report)
        rp.parent.mkdir(parents=True, exist_ok=True)
        rp.write_text(json.dumps(report, indent=2), encoding="utf-8")

    return 0 if (total_failed == 0 and total_errors == 0) else 1


if __name__ == "__main__":
    raise SystemExit(main())
