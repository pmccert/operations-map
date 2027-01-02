#!/usr/bin/env python3
"""Build the static application changelog from merge history and pull requests.

@pre The repository directory is a Git checkout with merge commits.
@post Writes assets/changelog.json with validated merge entries, sorted newest
      first, to the requested output path.
@throws RuntimeError when Git metadata or output data cannot be read/written.
"""

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


PR_MERGE_RE = re.compile(r"^Merge pull request #([0-9]+)\b")
SHA_RE = re.compile(r"^[0-9a-f]{7,64}$")
TITLE_RE = re.compile(r"[\r\n\t]+")

SUMMARY_OVERRIDES = {
    232: "Snowplow roads now show clearer treatment markings",
    231: "Updated app dependencies for security",
    224: "Both snowplow maps now use the cached road status spreadsheet instead of the cached html presentation",
    223: "The snowplow map updates road conditions faster",
    229: "The snowplow map follows the selected auto-refresh schedule",
    226: "Map Actions now stays above address search suggestions",
    225: "Links in incident details can now be opened directly",
    221: "The snowplow map now distinguishes clear, plowed, unplowed, and icy roads",
    220: "Added an analytics privacy notice on public pages",
    219: "Drain locations now match street centers more reliably",
    218: "Search now finds Saint street names from abbreviations like St",
    217: "Address search suggests matches as you type",
    216: "Map search can jump directly to a street",
    215: "The public snowplow map now shows nearby CHP traffic incidents",
    212: "Drain colors now follow the Status column correctly",
    211: "Drain locations can show additional information",
    210: "Added an admin page for published map settings",
    207: "The public snowplow map opens centered on the road conditions",
    206: "Added a public map for snowplow road conditions",
    205: "CHP incident markers are now easier to see on the map",
    202: "CHP incidents can now be enabled with selected startup modes",
    201: "The map now identifies the source of map data",
    200: "Nearby map points are grouped when they overlap",
    199: "Added CHP incidents as an optional map layer",
    196: "Added support for KML map files",
    194: "The map legend remains usable above the map credits",
    192: "Map information is now collected in an expandable panel",
    191: "Drain locations now refresh through the live sheet connection",
    188: "Both map legends can be collapsed",
    187: "The legend now links directly to the Google Sheets it represents",
    186: "Startup sheets now keep their normal Google Sheets colors",
    182: "Linked Google Sheets open in a new tab",
    181: "New categories now keep the matching sheet icon",
    179: "Sheet category colors now come from the spreadsheet",
    176: "Field-team layers now show clear availability statuses",
    175: "Drains are now available as an optional map layer",
    174: "Snowplow status is enabled for the Winter Storm startup mode",
    170: "Added repository guidance for syncing the operations map",
    169: "Snowplow notices no longer cover the map legend",
    168: "The snowplow status map now loads more reliably",
    167: "Added a snowplow status map for Pine Mountain Club",
    164: "Winter Storm is now the default startup mode",
    163: "The Winter Storm startup mode has clearer naming",
    152: "The map keeps the last good incident data when a refresh fails",
    151: "Imported map styles now reject unsafe text and formatting",
    129: "Startup modes can automatically enable the right map layers",
    126: "Address search is available in the map toolbar",
    122: "Pull request previews are published automatically",
    119: "Field-team mode supports direct navigation to incident locations",
    118: "Selected disaster modes appear before the blank map option",
    117: "The map toolbar shows the signed-in Google account",
    94: "The map can add layers from map-data files, shared maps, and public map services",
    92: "Disaster presets now find sheet columns by name",
    91: "Added a mobile incident page for field teams",
    90: "Map category icons now align consistently",
    88: "Added Genasys evacuation zones to the map",
    87: "Closed incidents now use clear default values",
    86: "Field-team layers now use people icons consistently",
    85: "Updated app dependencies for security",
    83: "Incident popups can show the address written in the spreadsheet",
    82: "Google address matching is configured reliably for deployed maps",
    81: "New incident sheets include practical default response columns",
    80: "The map can export loaded data for use in GIS applications",
    79: "Category colors now use hex-first controls",
    78: "The sheet Location column is clearly labeled",
    77: "Shared-map links now explain who can view or edit",
    76: "Added fire perimeters and links to their map sources",
    72: "The map explains which addresses could not be placed",
    71: "The map announces when a newer deployed version is available",
    70: "The map credits show when the application was built",
    69: "The map legend now shows category colors",
    68: "Category colors can be configured by map category",
    67: "Closed incident colors and values can be configured",
    66: "Startup mode icons are centered in the selector",
    65: "Removed the ADS-B map layer",
    64: "Each sheet category can be shown or hidden individually",
    63: "Sheet and category appearance options have clearer dialogs",
    62: "Map settings remain after the page is reloaded",
    61: "Improved the map code to make future updates safer",
    58: "Added guidance for maintaining and updating the map",
    60: "Map overlays can use color ramps",
    59: "Map JSON files can be saved more reliably",
    57: "Duplicate legend entries are removed",
    56: "Severity settings now control legend colors",
    55: "Categories can create separate map layers",
    54: "Map controls are easier to operate",
    53: "Added a 100-year flood zone layer",
    52: "Landslide map details remain visible while zooming",
    51: "The landslide risk map remains visible at close zoom levels",
    50: "The map shows its zoom level and supports close-up landslide viewing",
    49: "Landslide map tiles stay usable beyond their original zoom detail",
    48: "The landslide legend explains map classes and close-up behavior",
    47: "Unchecked third-party layers remain visible in the legend",
    46: "Added the CGS landslide risk map",
    45: "Known fire incidents now use the live incident feed",
    44: "Map tiles remain visible while zooming",
    43: "Shared map links open without setup and protect editing access",
    42: "Shared-map setup and Google Drive controls are easier to use",
    41: "Added options for sharing map files",
    40: "Added repository guidance for future map updates",
    39: "Added startup presets for different disaster situations",
    38: "Shared maps can be opened with viewer or editor links",
    37: "Google Sheet dropdown categories keep their selected styles",
    36: "Sheet and map actions are organized into the Manage Sheets menu",
    35: "Map code loads correctly across different sheets",
    34: "The map can start without a Google Sheet",
    33: "Addresses can include Open Location Codes",
    32: "The map warns when incidents are outside the Pine Mountain Club area",
    31: "Basemap images can zoom beyond their original detail",
    30: "Added optional third-party map layers",
    29: "Map popups show all fields from the incident spreadsheet",
    28: "Added a button to clear custom map features",
    27: "Custom map points keep their selected appearance",
    26: "Custom map features use standard map controls",
    25: "The custom features dialog opens reliably",
    24: "Incidents can use direct map coordinates",
    23: "Maps can be saved and opened from portable files",
    22: "Users can draw custom points, lines, and areas",
    21: "Map settings remain after a page reload",
    20: "Map coordinates can be copied from the map",
    19: "Added the PMC CERT logo to the map",
    18: "Configured Google sign-in for the map",
    17: "Added Google sign-in and Google Sheets refresh controls",
    16: "The map warns if the basemap is unavailable at the current zoom",
    15: "Address matching falls back to Google when a local match is unavailable",
    14: "Custom sheet icons have an icon-picker dialog",
    13: "Added satellite imagery options to the basemap selector",
    12: "Map marker colors can be chosen with a color picker",
    11: "The sheet setup dialog can be cancelled without losing saved settings",
    10: "Added support for multiple sheets with custom icons, colors, columns, and legends",
    9: "Added a requirements guide for the map",
    8: "Sheet addresses now strip ZIP codes and warn when they cannot be placed",
    7: "Map checks run before pull request previews are published",
    6: "Closed incidents appear faded and can be hidden",
    5: "Users can select the spreadsheet columns used for incident data",
    4: "The map loads its local address index and allows a replacement",
    3: "Map scripts now load with a verified integrity check",
    2: "Address lookup requests work with the current provider",
    1: "Added the map with live incident data from Google Sheets",
}


def parse_pull_request_merge(subject):
    """Return the pull request number from a merge subject.

    @pre subject is a string.
    @post Returns an integer PR number or None for non-PR merge commits.
    """
    match = PR_MERGE_RE.match(subject)
    return int(match.group(1)) if match else None


def slug_to_summary(slug):
    """Convert a branch slug fallback into a readable short summary.

    @pre slug is a string and may include an owner prefix.
    @post Returns sentence-like text without repository-internal branch prefixes.
    """
    text = slug
    if "/" in text:
        text = text.rsplit("/", 1)[1]
    for prefix in ("copilot-", "phargogh-", "github-copilot-"):
        if text.lower().startswith(prefix):
            text = text[len(prefix):]
            break
    text = text.replace("-", " ").replace("_", " ").strip()
    return text[:1].upper() + text[1:] if text else "Application update"


def read_merge_history(repo_dir, ref="main"):
    """Read merge commits reachable from the requested revision.

    @pre repo_dir identifies a Git checkout with full history for ref.
         ref is a resolvable Git revision, defaulting to main.
    @post Returns dictionaries containing sha, timestamp, subject, and PR number.
    @throws RuntimeError when git metadata cannot be read.
    """
    command = [
        "git",
        "-C",
        str(repo_dir),
        "log",
        ref,
        "--merges",
        "--date=iso-strict",
        "--format=%H%x09%cI%x09%s",
    ]
    try:
        output = subprocess.check_output(command, text=True, stderr=subprocess.STDOUT)
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RuntimeError(f"Could not read {ref} merge history") from exc

    merges = []
    for line in output.splitlines():
        parts = line.split("\t", 2)
        if len(parts) != 3:
            continue
        sha, timestamp, subject = parts
        pr_number = parse_pull_request_merge(subject)
        if not SHA_RE.match(sha):
            continue
        if "Merge remote-tracking branch 'origin/main'" in subject:
            continue
        if "Merge origin/main" in subject:
            continue
        merges.append({
            "sha": sha,
            "timestamp": timestamp,
            "subject": subject,
            "pull_request": pr_number,
        })
    return merges


def fetch_pull_request_titles(repo_name):
    """Fetch merged pull request titles from GitHub.

    @pre repo_name is a GitHub owner/repo string; GH_TOKEN may be available.
    @post Returns a mapping of PR number to title and merge commit SHA.
          Titles are source metadata; changelog writers must make them brief,
          accurate, and understandable to a nontechnical map user.
    """
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if not token:
        return {}

    endpoint = "https://api.github.com/repos/{}/pulls?state=closed&per_page=100".format(
        repo_name.strip("/")
    )
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": "Bearer " + token,
        "X-Github-Api-Version": "2022-11-28",
        "User-Agent": "pmccert-changelog-builder",
    }
    titles = {}
    page = 1
    while page <= 10:
        paged_endpoint = endpoint + "&page=" + str(page)
        try:
            request = Request(paged_endpoint, headers=headers)
            with urlopen(request, timeout=30) as response:
                pulls = json.load(response)
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError):
            break
        if not pulls:
            break
        for pull in pulls:
            if not pull.get("merged_at"):
                continue
            number = pull.get("number")
            title = pull.get("title")
            merge_commit = pull.get("merge_commit_sha")
            if isinstance(number, int) and isinstance(title, str):
                titles[number] = {
                    "title": TITLE_RE.sub(" ", title).strip(),
                    "merge_commit": merge_commit if isinstance(merge_commit, str) else "",
                }
        page += 1
    return titles


def rewrite_summary(title):
    """Rewrite an imperative pull request title into a plain-language summary.

    @pre title is a non-empty pull request title.
    @post Returns a concise present/past-tense map-user summary.
          Technical implementation details are replaced only when a clear
          map-facing meaning is established.
    """
    text = TITLE_RE.sub(" ", title).strip()
    replacements = [
        ("[WIP] ", ""),
        ("Fix known ", "Fixed "),
        ("Fix ", "Fixed "),
        ("Fixes ", "Fixed "),
        ("Add ", "Added "),
        ("Allow ", "Allowed "),
        ("Support ", "Added support for "),
        ("Enable ", "Enabled "),
        ("Show ", "Now shows "),
        ("Use ", "Now uses "),
        ("Improve ", "Improved "),
        ("Keep ", "Kept "),
        ("Move ", "Moved "),
        ("Switch ", "Switched "),
        ("Hide ", "Hidden "),
        ("Preserve ", "Preserved "),
        ("Update ", "Updated "),
        ("Change ", "Changed "),
        ("Remove ", "Removed "),
        ("Configure ", "Configured "),
        ("Resolve ", "Resolved "),
        ("Refactor ", "Improved "),
        ("Implement ", "Implemented "),
        ("Implementing ", "Implemented "),
        ("Deploy ", "Published "),
        ("Retain ", "Kept "),
        ("Warn ", "Added warnings for "),
        ("Scale ", "Improved "),
        ("Strip ", "Removed "),
        ("Display ", "Now displays "),
        ("Default ", "Defaulted "),
        ("Load ", "Loaded "),
        ("Align ", "Aligned "),
        ("Prioritize ", "Prioritized "),
        ("Clarify ", "Clarified "),
        ("Consolidate ", "Consolidated "),
        ("Rename ", "Renamed "),
        ("Make ", "Made "),
    ]
    for prefix, replacement in replacements:
        if text.startswith(prefix):
            text = replacement + text[len(prefix):]
            break
    return text or "Application update"


def build_changelog(repo_dir, repo_name, ref="main"):
    """Build changelog entries from merge history and optional PR metadata.

    @pre repo_dir is a Git checkout with full history for the resolvable
         revision ref (default main), and repo_name is owner/repo.
    @post Returns a changelog document with version 1, sorted newest first.
    """
    titles = fetch_pull_request_titles(repo_name)
    entries = []
    seen = set()
    for merge in read_merge_history(repo_dir, ref):
        pr_number = merge["pull_request"]
        metadata = titles.get(pr_number, {}) if pr_number else {}
        summary = metadata.get("title")
        if pr_number in SUMMARY_OVERRIDES:
            summary = SUMMARY_OVERRIDES[pr_number]
        if not summary:
            subject = merge["subject"]
            branch_match = re.search(r" from (?:[^/]+/)?(.+)$", subject)
            summary = slug_to_summary(branch_match.group(1)) if branch_match else "Application update"
        elif pr_number not in SUMMARY_OVERRIDES:
            summary = rewrite_summary(summary)
        summary = TITLE_RE.sub(" ", summary).strip()
        if not summary:
            summary = "Application update"

        key = (merge["timestamp"], pr_number or merge["sha"])
        if key in seen:
            continue
        seen.add(key)
        entries.append({
            "timestamp": merge["timestamp"],
            "summary": summary,
            "pullRequest": pr_number,
            "mergeCommit": merge["sha"],
        })
    entries.sort(
        key=lambda entry: (
            datetime.fromisoformat(entry["timestamp"]),
            entry["mergeCommit"],
        ),
        reverse=True,
    )
    return {"version": 1, "entries": entries}


def main():
    """Parse arguments and write the changelog JSON document.

    @pre CLI arguments provide a Git checkout and writable output path.
    @post Writes formatted UTF-8 JSON and prints its entry count.
    """
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo-dir", default=".")
    parser.add_argument("--ref", default="main", help="Git revision to read merge history from")
    parser.add_argument("--repo", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    try:
        document = build_changelog(Path(args.repo_dir), args.repo, args.ref)
        output = Path(args.output)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print("Wrote {} changelog entries to {}".format(
        len(document["entries"]), output
    ))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
