"""Unit tests for health.py's bd doctor report (cp-x7jf)."""

import contextlib
import io
import unittest

import health


def report(output: str) -> str:
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        health.report_bd_doctor(output)
    return buf.getvalue()


class BdDoctor(unittest.TestCase):
    def test_embedded_reply_is_not_a_pass(self):
        out = report("Note: 'bd doctor' is not yet supported in embedded mode.\n\nFor embedded mode troubleshooting:\n")
        self.assertIn("not checked (embedded mode)", out)
        self.assertNotIn("✓", out)

    def test_unreadable_output_is_not_a_pass(self):
        for text in ("", "Error: database is locked"):
            out = report(text)
            self.assertIn("not checked", out)
            self.assertNotIn("✓", out)

    def test_clean_run_passes_without_a_secrets_claim(self):
        out = report("✓ 30 passed  ⚠ 0 warnings  ✖ 0 errors")
        self.assertIn("✓  bd doctor: 30 passed", out)
        self.assertNotIn("secret", out.lower())

    def test_flagged_lines_are_shown_errors_first(self):
        out = report("✓ 5 passed  ⚠ 1 warnings  ✖ 1 errors\n⚠ Gitignore outdated\n✖ Repo fingerprint mismatch")
        self.assertNotIn("✓", out)
        self.assertLess(out.index("fingerprint"), out.index("Gitignore"))


if __name__ == "__main__":
    unittest.main()
