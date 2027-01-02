---
name: repository-guidance
description: Repository-specific guidance for making small, safe changes in this static incident map app.
---

# SKILL.md

## Purpose

This repository is a static, client-side incident map application. Most product
behavior lives in `index.html`.

Use this guide when making changes so edits stay small, safe, and consistent
with the repository's structure.

## Repository shape

Primary files:

- `index.html`
  - Main application UI, map logic, Google Sheets integration, shared map
    behavior, and runtime features.
- `assets/disaster-modes.json`
  - Startup disaster presets; treat this as the source of truth for startup
    modes.
- `scripts/fetch_addresses.py`
  - Generates `addresses.json`.
- `tests/test_fetch_addresses.py`
  - Tests for the address-fetching script.
- `README.md`
  - User-facing behavior and setup expectations.

## Working rules

1. Prefer surgical edits.
   - Do not refactor large sections of `index.html` unless the task requires it.
   - Preserve existing naming, DOM structure, and inline architectural patterns.
2. Respect runtime assumptions.
   - The app must be served over HTTP; do not assume `file://` support.
   - Startup presets come from `assets/disaster-modes.json`; do not add hidden
     inline fallback presets unless explicitly requested.
3. Keep static-hosting compatibility.
   - Avoid introducing backend requirements.
   - Avoid build steps unless the task explicitly asks for them.
4. Protect existing workflows.
   - Google Sheet loading
   - address/geocoding behavior
   - disaster preset loading
   - shared map state loading and saving
   - polling-driven refresh behavior
5. Use column names from the Google Sheet header row to identify columns.
   Do not use column indices or spreadsheet-letter references.
   Detect duplicate header names and warn clearly rather than using them
   ambiguously.

## Changelog summaries

Write changelog summaries for map users who have no technical background.
Keep each entry to one brief, accurate sentence. Describe what the user can
now do or what works better, not how the code or infrastructure changed.

Avoid implementation jargon, file names, API names, branch names, framework
names, commit details, and internal terms. For a user-visible change, write the
pull request title as the changelog entry, for example:
"Map search now finds misspelled street names" instead of "Improve fuzzy
address search matcher."

Include the same wording under **Changelog entry** in the pull request
description and keep it in sync with the title. The site publishes the entry
after merge; do not add an unmerged entry to `assets/changelog.json`.

Preserve important, specific behavior when it is needed for accuracy. Follow
maintainer wording and distinctions instead of replacing them with a vague
generalization. For example, "both snowplow maps now use the cached road status
spreadsheet instead of the cached HTML presentation" is preferable to an
over-broad "both snowplow maps use the latest road-status sheet" when the
source distinction matters.

## Validation

Before finishing changes:

1. Run `npm test`.
   - In this repository, that runs ESLint against `index.html`.
2. If Python code changed, also run:
   - `python -m unittest discover tests`
3. If UI behavior changed, do a quick manual smoke test over HTTP and confirm:
   - the app loads
   - the setup modal works
   - a preset can be selected
   - the map renders without console errors

## Change guidance

### If changing `index.html`

- Search for existing helpers before adding new ones.
- Prefer extending existing state and rendering flows over creating parallel
  logic.
- Be careful with persistence keys, polling timers, and URL parameter handling.

### If changing disaster presets

- Update `assets/disaster-modes.json`.
- Confirm `README.md` still matches actual preset behavior.

### If changing address generation

- Update `scripts/fetch_addresses.py`.
- Run the Python test file.

## When to update docs

Update `README.md` when changing:

- setup steps
- preset behavior
- HTTP hosting expectations
- geocoder requirements
- user-visible map features
