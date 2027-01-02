import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "build_changelog.py"
SPEC = importlib.util.spec_from_file_location("build_changelog", SCRIPT_PATH)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class BuildChangelogTests(unittest.TestCase):
    def test_detached_checkout_builds_changelog_from_head(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            subprocess.run(
                ["git", "init", "--initial-branch=main", directory],
                check=True, capture_output=True,
            )
            subprocess.run(
                ["git", "-C", directory, "-c", "user.name=Test",
                 "-c", "user.email=test@example.com", "commit", "--allow-empty",
                 "-m", "Initial commit"],
                check=True, capture_output=True,
            )
            initial = subprocess.check_output(
                ["git", "-C", directory, "rev-parse", "HEAD"], text=True,
            ).strip()
            tree = subprocess.check_output(
                ["git", "-C", directory, "rev-parse", "HEAD^{tree}"], text=True,
            ).strip()
            side = subprocess.check_output(
                ["git", "-C", directory, "-c", "user.name=Test",
                 "-c", "user.email=test@example.com", "commit-tree", tree,
                 "-p", initial, "-m", "Feature"],
                text=True,
            ).strip()
            merge = subprocess.check_output(
                ["git", "-C", directory, "-c", "user.name=Test",
                 "-c", "user.email=test@example.com", "commit-tree", tree,
                 "-p", initial, "-p", side,
                 "-m", "Merge pull request #999 from example/add-feature"],
                text=True,
            ).strip()
            subprocess.run(
                ["git", "-C", directory, "checkout", "--detach", merge],
                check=True, capture_output=True,
            )
            subprocess.run(
                ["git", "-C", directory, "branch", "-D", "main"],
                check=True, capture_output=True,
            )

            with self.assertRaisesRegex(RuntimeError, "Could not read main merge history"):
                MODULE.read_merge_history(repo)
            output = repo / "changelog.json"
            with patch.object(MODULE, "fetch_pull_request_titles", return_value={}), patch(
                "sys.argv",
                [str(SCRIPT_PATH), "--repo-dir", directory, "--ref", "HEAD",
                 "--repo", "example/map", "--output", str(output)],
            ):
                self.assertEqual(MODULE.main(), 0)
            entries = json.loads(output.read_text(encoding="utf-8"))["entries"]
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0]["mergeCommit"], merge)
            self.assertEqual(entries[0]["pullRequest"], 999)
            merge_timestamp = subprocess.check_output(
                ["git", "-C", directory, "show", "-s", "--format=%cI", merge],
                text=True,
            ).strip()
            self.assertEqual(entries[0]["timestamp"], merge_timestamp)

    def test_entries_sort_by_merge_timestamp(self):
        merges = [
            {"sha": "a" * 40, "timestamp": "2027-01-01T17:00:00-08:00",
             "subject": "Merge pull request #1 from example/first", "pull_request": 1},
            {"sha": "b" * 40, "timestamp": "2027-01-02T00:30:00Z",
             "subject": "Merge pull request #2 from example/second", "pull_request": 2},
        ]
        with patch.object(MODULE, "read_merge_history", return_value=merges), patch.object(
            MODULE, "fetch_pull_request_titles", return_value={}
        ):
            entries = MODULE.build_changelog(Path("."), "example/map")["entries"]
        self.assertEqual(
            [entry["mergeCommit"] for entry in entries],
            ["a" * 40, "b" * 40],
        )

    def test_default_history_revision_remains_main(self):
        with patch.object(MODULE.subprocess, "check_output", return_value="") as git:
            self.assertEqual(MODULE.read_merge_history(Path(".")), [])
        self.assertEqual(git.call_args.args[0][4], "main")

    def test_pages_checkouts_provide_full_changelog_history(self):
        workflow = (
            SCRIPT_PATH.parent.parent / ".github" / "workflows" / "deploy-pages.yml"
        ).read_text(encoding="utf-8")
        for name in ("Checkout site source", "Checkout production baseline"):
            step = workflow.split(f"- name: {name}\n", 1)[1].split("\n      - name:", 1)[0]
            self.assertIn("fetch-depth: 0", step)
            self.assertIn("persist-credentials: false", step)
        source_build = workflow.split("python3 source/scripts/build_changelog.py", 1)[1]
        self.assertIn("--ref HEAD", source_build.split("\n          fi", 1)[0])
        self.assertIn("cp baseline/assets/changelog.json source/assets/changelog.json", workflow)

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
