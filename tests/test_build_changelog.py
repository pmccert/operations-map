import importlib.util
import unittest
from pathlib import Path


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "build_changelog.py"
SPEC = importlib.util.spec_from_file_location("build_changelog", SCRIPT_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class BuildChangelogTests(unittest.TestCase):
    def test_pull_request_merge_subject(self):
        self.assertEqual(
            MODULE.parse_pull_request_merge(
                "Merge pull request #233 from phargogh/keep-a-changelog"
            ),
            233,
        )
        self.assertIsNone(MODULE.parse_pull_request_merge("Merge origin/main"))

    def test_branch_slug_summary(self):
        self.assertEqual(
            MODULE.slug_to_summary("phargogh-keep-a-changelog"),
            "Keep a changelog",
        )
        self.assertEqual(
            MODULE.slug_to_summary("copilot/add-location-search-bar"),
            "Add location search bar",
        )

    def test_summary_override_and_rewrite(self):
        self.assertEqual(
            MODULE.SUMMARY_OVERRIDES[224],
            "Both snowplow maps now use the cached road status spreadsheet instead of the cached html presentation",
        )
        self.assertEqual(
            MODULE.rewrite_summary("Fix snowplow refreshes"),
            "Fixed snowplow refreshes",
        )


if __name__ == "__main__":
    unittest.main()
