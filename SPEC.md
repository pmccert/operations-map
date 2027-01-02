# PMC CERT Incident Map — Functional Requirements Specification

## 1. Overview & Objectives

The **PMC CERT Incident Map** is a client-side, single-page web application designed for the Pine Mountain Club Community Emergency Response Team (PMC CERT). It visualizes live emergency incidents on an interactive map using data sourced dynamically from a publicly accessible Google Sheet.

The application operates without a dedicated backend server, resolving incident street addresses into geographic coordinates using a pre-generated local or remote address lookup table with built-in fuzzy matching.

---

## 2. Core Functional Requirements

### 2.1 Google Sheets Ingestion & Polling

* **FR-1.0: Startup Disaster Mode Picker**
  * On startup, the application shall present a disaster picker in the configuration modal before sheet data is loaded.
  * Users shall be able to choose **Blank Map**, **Earthquake**, **Evacuation**, or **Winter Storm**.
  * Each picker option shall display a relevant Font Awesome icon.
  * Choosing a disaster mode shall preload the configuration specified for that mode from the disaster preset JSON file.
  * **Blank Map** shall allow loading the map with zero configured Google Sheets so the user can fully customise map layers manually.

* **FR-1.1: Sheet URL Ingestion & Multi-Sheet Configuration**
  * The application shall accept one or more Google Sheets sharing URLs (e.g., `https://docs.google.com/spreadsheets/d/{SHEET_ID}/...`).
  * Users shall be able to dynamically add and remove sheets, assign custom sheet names, and configure distinct icons, colors, and column mappings per sheet.
  * For each sheet, it shall extract the Sheet ID and Sheet Tab ID (`gid`, defaulting to `0` if not present) and convert the input URL into a direct CSV export endpoint (`https://docs.google.com/spreadsheets/d/{SHEET_ID}/export?format=csv&gid={GID}`).

* **FR-1.2: Periodic Polling & Real-Time Sync**
  * The application shall poll all configured Google Sheet CSV endpoints at a fixed interval of **30 seconds**.
  * Requests shall include `cache: 'no-store'` to bypass browser caching and fetch the latest live updates.
  * Markers on the map shall be added, updated in-place (location, icon, color, popup content), or removed to reflect the current sheet state on every poll.

* **FR-1.3: Robust CSV Parsing**
  * The application shall implement RFC 4180-compliant CSV parsing, properly handling multi-line inputs, commas within quoted strings, escaped quotes (`""`), and whitespace trimming.

* **FR-1.4: Automatic Column Detection**
  * Upon entering a Google Sheet URL, the application shall probe and parse the header row (first line) to detect column indices automatically using keyword heuristics for each sheet:
    * **Location Column (Required):** Matched if header contains `address`, `addr`, `location`, `street`, or `residence`.
    * **Status Column (Optional):** Matched if header contains `status`, `state`, `open`, `closed`, `condition`, or `stage`.
    * **Label Column (Optional):** Matched if header contains `label`, `desc`, `title`, `detail`, `note`, `type`, `incident`, `summary`, `comment`, or `call`.
  * Fallbacks if keywords do not match: Column A (`0`) for Location, Column B (`1`) for Status (if present), Column C (`2`) for Label (if present).

* **FR-1.5: Configurable Column Mapping per Sheet**
  * Users shall be able to manually select and override the Location, Status, and Label columns individually for each configured sheet in the startup/configuration dialog and at runtime via the **Manage Sheets** dialog.
  * **Location Column:** Required; must reference a valid column.
  * **Status Column:** Optional; can be mapped to a specific column or set to `(None — Always Open)`.
  * **Label Column:** Optional; can be mapped to a specific column or set to `(None — Default #)`.

---

### 2.2 Address Geocoding & Fuzzy Matching Engine

* **FR-2.1: Address Parsing & Sanitization**
  * Incident address strings shall be parsed into a numeric house number (with optional letter suffix, e.g., `1234` or `1234A`) and a street name.
  * US ZIP codes (5-digit `93222` and ZIP+4 `93222-1234`) and trailing commas shall be stripped before lookup.
  * Addresses without a valid leading house number shall be treated as unplottable.
  * Open Location Codes (Plus Codes), including full codes and shortened codes
    relative to Pine Mountain Club, shall be decoded directly to coordinates.

* **FR-2.2: Street Normalization**
  * Street names shall be normalized by converting to lowercase, stripping punctuation, collapsing whitespace, and expanding common road and directional abbreviations (e.g., `dr` → `drive`, `ave` → `avenue`, `st` → `street`, `rd` → `road`, `hwy` → `highway`, `n`/`s`/`e`/`w` → `north`/`south`/`east`/`west`).

* **FR-2.3: Geocoder Index & Exact Matching**
  * The application shall build a nested in-memory index from `addresses.json` (`Map<NormalizedStreet, Map<HouseNumber, Coordinates>>`).
  * An exact match occurs when the normalized street and exact house number exist in the index.

* **FR-2.4: Fuzzy Street Matching**
  * If an exact street match is not found, the geocoder shall compute the Levenshtein distance between the input street and all known street names in the index.
  * Fuzzy matching shall only trigger for normalized street strings with a length of at least 5 characters.
  * The maximum allowable edit distance threshold is `max(1, floor(street_length / 5))`.
  * If a closest street within the threshold contains the requested house number, the address is resolved as a fuzzy match and flagged with its edit distance.

* **FR-2.5: Geocoder Source Detection & Override**
  * The application shall automatically detect if an `addresses.json` file is present in the local root.
  * When local `addresses.json` is detected, the UI shall default to using it and display an **Override** button allowing the user to provide an external geocoder URL.
  * If overridden, a **Use local file** button shall allow reverting back to the local source.

* **FR-2.6: Google Geocoding API Fallback**
  * When an address cannot be resolved via exact or fuzzy matching against `addresses.json`, the application shall attempt resolution via the Google Maps Geocoding API if configured (`GOOGLE_GEOCODING_API_KEY`).
  * The application shall dynamically load the Google Maps JavaScript API client when a valid API key is present.
  * Lookups shall be disambiguated with Pine Mountain Club, CA geographic context and cached in `localStorage` (`pmc_google_geocode_cache`) to prevent redundant requests across 30-second polling cycles.
  * Addresses resolved via Google Geocoding shall be flagged with `matchType: 'google'` and displayed in the popup with a `(Google Geocoded)` badge.

* **FR-2.7: Unmatched Address Handling**
  * If an address cannot be resolved via exact matching, fuzzy matching, or Google Geocoding fallback, the marker shall not be plotted on the map.
  * Unmatched addresses shall be logged to the browser console and counted in the map information panel, with a control to open their details.

---

### 2.3 Map Interface & Layer Management

* **FR-3.1: Geographic Center & Default View**
  * The map shall initialize centered on **Pine Mountain Club, CA** (`34.857`, `-119.155`) at zoom level `13`.

* **FR-3.2: Basemap Switcher**
  * The map shall provide an interactive basemap layer control positioned at the top-right containing selectable basemaps:
    1. **OpenStreetMap** (Default basemap, max zoom 19)
    2. **OpenTopoMap** (Hillshaded terrain, max zoom 17)
    3. **USGS Topo** (USGS National Map topographic tiles, max zoom 20)
    4. **USGS Imagery** (USGS National Map aerial imagery tiles, max zoom 20)
    5. **USGS Imagery Topo** (USGS National Map aerial imagery with topographic and road overlay, max zoom 20)
    6. **Esri World Imagery** (Esri high-resolution satellite imagery tiles, max zoom 19)
    7. **Esri Clarity** (Esri cloud-free archival high-resolution satellite imagery tiles, max zoom 19)

* **FR-3.3: Basemap Zoom Availability Alert**
  * The map information panel beside the CERT logo shall show the current zoom, incident totals across configured sheets, and the most recent successful live sheet update when known.
  * If the active tile set does not support the current zoom, the panel shall show a warning. A red warning triangle shall replace the information icon on the panel control while any map warning is active.
  * The zoom warning shall clear when the zoom returns to a supported range or the basemap changes to one that supports the current zoom.

* **FR-3.4: Third-Party Map Layers**
  * The map shall provide selectable overlay layers for known fire incident
    locations and current-year fire perimeters from the National Interagency
    Fire Center, as well as the California Geological Survey landslide risk map.
  * Each third-party map layer shall provide access to its source or layer
    details. CHP Incidents and Snowplow Status shall display their published
    STAC Item metadata in the map rather than opening their GeoJSON feeds.
  * CHP Incidents shall be off by default and load the Bakersfield CHP CAD
    point snapshot for the Frazier Mountain area from the STAC catalog when
    enabled. It shall refresh every five minutes independently of incident-sheet
    refresh, show the reported incident details and updates when available,
    and clear the markers for a valid empty snapshot.
    If a refresh fails, the layer shall warn and retain any last good snapshot
    until a successful refresh or until disabled.
  * Drains shall be off by default and load point locations from the PMCPOA
    drain inventory Google Sheet through the Sheets cache-backed point
    converter when enabled. The layer shall show water icons and a status
    legend colored by the sheet's Status dropdown, with gray for statuses
    without a sheet color. Icons and colors shall not be editable in the map.
    Selecting a drain shall show its reported status and location description
    when available, and the legend shall link to the source sheet. The layer
    control shall warn about load failures and omitted locations.
  * Fire perimeter features shall show the incident name and reported perimeter
    acreage when those attributes are available. Perimeters may not be available
    for every incident.
  * The California Geological Survey landslide risk map shall support map zoom
    up to level 20 while over-zooming its native tiles from level 16.
  * ArcGIS-backed spatial tile overlays shall preserve visibility when users zoom
    beyond a layer's native tile resolution by displaying the highest available
    native tiles at higher map zoom levels.
  * Third-party overlays shall load on demand when selected from the layer menu,
    appear as entries in the legend while enabled, and be hideable from that
    legend without changing configured Google Sheet incidents.
  * The optional Snowplow Status overlay shall load Pine Mountain Club street
    lines and statuses from the GeoJSON service, which reads the original
    snowplow sheet through the Sheets cache. The layer warning shall report how
    many streets have no mapped line and list their names in a collapsible section.
    The map and legend shall show Clear in thin solid teal green, Plowed in
    a solid dark-blue line at least twice as wide as Clear, Unplowed as a solid dark-red line at least three times as wide as Clear,
    plow status and drivability shall be rendered independently. OK drivability
    shall add no extra treatment; Icy shall add an icy-blue road outline with a
    dark-blue border and a dark-blue triangle with a white snowflake; Hazardous
    shall add an orange road outline with a dark-orange border and the yellow warning triangle,
    Not serviceable as a black outline, and blank or unrecognized statuses as
    Unknown in gray.
    Independent Cindered YES values shall add evenly spaced, same-size
    white-backed charcoal dots over any base status; NO and unknown values
    shall add no treatment dots and remain
    distinguishable in the popup. Legacy Cindered statuses retain dotted blue.
    The shared overlay shall select `sheet=Street Status` and request
    `range='Street Status'!A1:G` from the GeoJSON service,
    excluding auxiliary columns while retaining all following street rows.
    Headers are in row 1 and data starts in row 2; Driveability, Date Plowed,
    and Date Cindered shall be read independently of Status and Cindered.
    Public snowplow maps shall provide visible keyboard focus,
    keyboard-operable road details, a skip-map link, reduced-motion support,
    and status patterns independent of color. The live map shall link to the
    source spreadsheet for non-spatial street details; the prototype shall
    provide a semantic street table.
    Selecting a street shall show its name, plow status, drivability, available
    plowed/cindered dates, and the feed's update time.
    Hovering over or keyboard-focusing a street shall show its name, current
    plow status, drivability, and cindering status in a tooltip, updated when the feed refreshes. The pointer tooltip
    shall follow the pointer, and Escape shall dismiss it. The tooltip shall not
    change GeoJSON exports.
  * On the main map, enabled Snowplow status shall refresh at the Auto-refresh
    interval, whether or not incident sheets are configured. When Auto-refresh
    is Off, it shall load once when enabled and not poll. Failed refreshes shall keep the last successfully
    loaded roads visible. Load errors and missing street geometry shall replace
    the layer menu's info icon with an orange warning triangle that opens the
    STAC Item metadata and warning details, including whether the data is
    stale. On the main map, warnings shall not appear in the legend. If a
    warning is present and no roads are mapped, Snowplow Status shall stay
    out of the main map legend.
  * While Snowplow Status is on, the main map shall also draw saved Mil Potrero
    Highway conditions (signed in, or with the browser API key), check them
    every minute, keep the last copy if a check fails, and report problems in
    the legend. Turning the layer off shall remove them.
  * The main map's Map Actions menu shall link to `/public/`, an index of
    public maps. `/public/snowplow/` shall show only the basemap, the
    read-only Snowplow Status overlay and, when a browser API key is
    configured, saved Mil Potrero Highway conditions (checked every minute,
    keeping the last copy if a check fails), without sign-in or setup. It shall load
    the same feed on opening, refresh every minute, and keep the shared
    road-style legend visible regardless of feed status. Existing roads shall
    retain their geometry during refresh while styles and details update;
    new and removed streets shall be reflected. Its map shall fill most
    of the viewport, independent of content below it.

* **FR-3.5: User-Added Map Layers from a URL**
  * The setup dialog shall accept a layer title and URL, detect whether the URL
    is a Google Sheet (added as an incident sheet), a GeoJSON file (public or a
    Google Drive file readable with the signed-in user's credentials), a public
    `.kml` URL, a public Google My Maps link, an ArcGIS feature layer (queried
    as GeoJSON), or a `{z}/{x}/{y}` tile service. My Maps links shall request
    the complete public KML export without credentials. Errors shall point
    users to the hosted KML fallback. KML shall render points, lines, and
    polygons using the map's layer styles without loading embedded resources
    or network-linked data. KML feature popups shall display the exported
    name, description, and extended fields as text without truncating the
    number of fields.
  * Each user-added layer shall have a user-selectable color applied as the
    feature outline and translucent fill, and shall appear in the legend (not
    the third-party layers menu) with a visibility toggle.
  * Vector files and services shall be fetched before being added; if the data
    cannot be read (including Google Drive permission or sign-in failures), the
    add-layer dialog shall show the error and the layer shall not be added.
    Restored layers that have never loaded successfully shall not appear in the
    legend.
  * Vector data shall be fetched once when the layer is added or restored and
    again only on an explicit user refresh.
  * Layer titles, URLs, colors, and visibility shall persist in saved map state,
    map files, and shared maps without storing fetched data or credentials.

---

### 2.4 Incident Marker Rendering & Status

* **FR-4.1: Distinct Marker per Row across Multiple Sheets**
  * Every row in any configured Google Sheet with a non-empty address shall represent a distinct emergency incident.
  * Markers shall be uniquely tracked per sheet to avoid collisions across multiple sheets.

* **FR-4.2: Open vs. Closed Status Evaluation**
  * Incident status shall be determined from the mapped Status column (case-insensitive) of each sheet.
  * Each sheet shall allow one or more configured closed status values; any
    case-insensitive match designates a **Closed** incident. Blank or omitted
    settings default to `closed, complete`; explicit configurations are preserved.
  * Any other value (or if the Status column is unmapped/none) designates an **Open** incident.

* **FR-4.3: Visual Distinction by Status & Sheet Styling**
  * **Open Incidents:** Rendered with a solid circular badge using the sheet's configured color, full opacity, the sheet's chosen white vector icon, and prominent drop shadow.
  * **Closed Incidents:** Rendered with a circular badge using the sheet's independently configured closed color (default `#7f8c8d`), reduced opacity (`0.55`), the sheet's chosen white vector icon, and reduced drop shadow. The closed color may be changed without changing the icon.

---

### 2.5 Popup Details & Interaction

* **FR-5.1: Incident Popup Content**
  * Clicking any incident marker shall open a Leaflet popup displaying:
    * **Sheet Indicator:** Sheet name accompanied by a colored indicator matching the sheet's color.
    * **Title/Label:** The value from the Label column, or fallback default `Incident #{Row Number}`.
    * **Status Badge:** A colored badge pill (`Open` in the sheet's configured color or `Closed` in grey).
    * **Resolved Address:**
      * Exact matches: Display canonical address.
      * Fuzzy matches: Display canonical address with a `(fuzzy)` indicator and an edit distance tooltip.
      * Google Geocoded matches: Display resolved address with a `(Google Geocoded)` indicator.
      * Unmatched / error states: Display warning note and raw input address.
    * **Coordinates:** Latitude and longitude formatted to 5 decimal places (e.g., `Lat: 34.85700, Lon: -119.15500`).

---

### 2.6 Map Legend & Closed Incident Filtering

* **FR-6.1: Interactive Multi-Sheet Map Legend**
  * A persistent legend control shall be positioned in the top-right corner of the map.
  * The legend shall display an entry for every configured sheet showing its custom icon, badge color, and sheet name.
  * The legend shall show each configured sheet's closed incident icon using that
    sheet's closed color.
  * The legend shall include color-class entries for enabled third-party overlays
    that render multiple risk/susceptibility classes (such as the landslide risk layer).
  * The legend shall automatically update whenever sheets are added, modified, or removed.

* **FR-6.2: Show / Hide Closed Incidents Toggle**
  * The legend shall include an interactive checkbox labeled **Closed** (checked by default).
  * Unchecking the box shall immediately remove all closed incident markers across all sheets from the map.
  * Re-checking the box shall restore all closed incident markers without triggering a network fetch.

---

### 2.7 Icon and Color Customization System

* **FR-7.1: Selectable Font Awesome Incident Icons & Colors**
  * The application shall support selecting an active incident icon from 10 Font Awesome 6 vector quick presets for each sheet:
    1. **Emergency** (`fa-solid fa-bell-concierge`) — *Default*
    2. **Fire** (`fa-solid fa-fire`)
    3. **Medical** (`fa-solid fa-kit-medical`)
    4. **Vehicle** (`fa-solid fa-car-burst`)
    5. **Hazard** (`fa-solid fa-triangle-exclamation`)
    6. **Search** (`fa-solid fa-magnifying-glass`)
    7. **Wildlife** (`fa-solid fa-paw`)
    8. **Rescue** (`fa-solid fa-person-falling`)
    9. **Pin** (`fa-solid fa-location-dot`)
    10. **Star** (`fa-solid fa-star`)
  * The application shall provide an interactive Font Awesome icon picker dialog allowing users to browse, search (by keyword/name), filter by category (Emergency, Medical, Transport, Warning, Maps, Nature, All), switch styles (Solid, Regular, Brands), or input any custom Font Awesome icon class with live preview.
  * The application shall provide an integrated color picker, direct hex code input, and preset color palette allowing each sheet to have any custom badge color.

* **FR-7.2: Icon & Color Updates Across Components**
  * Selecting an icon or color for any sheet shall immediately update:
    * All active markers corresponding to that sheet currently rendered on the map.
    * The sheet's preview in the map legend and dialog badge previews.

* **FR-7.3: Dropdown Category Styling**
  * Users shall be able to select an optional Category column for each sheet.
  * When a Category column is selected, the application shall use the Google Sheets API
    (when authenticated) to read its data-validation dropdown options, including options
    sourced from another cell range.
  * Each discovered category option shall support its own FontAwesome icon and background
    color. Category styling shall override the sheet default for open incident markers,
    while preserving the existing grey rendering for closed incidents.
  * Each sheet shall offer a **Categories and colors** choice between custom categories and
    categories from the Google Sheet.  From the sheet, categories shall be the values in the
    category column or its dropdown, each colored by its dropdown chip color when available,
    otherwise by the non-white effective background of a cell holding it, and finally by a
    deterministic palette default.  Public dropdown chip colors shall be re-read on every live
    refresh without requiring sign-in.  Predefined categories and colors shall be ignored.
    Switching back to custom shall restore the custom categories.

---

### 2.8 Runtime Toolbar & Modal Controls

* **FR-8.1: Top-Left Toolbar**
  * A fixed floating **Map Actions** menu shall provide:
    * **Manage Sheets:** Opens the full sheet configuration modal to add, rename, edit URLs, customize icons/colors, adjust column mappings, or delete sheets; includes a **Cancel** action to discard uncommitted changes and return to the active map.
    * The same modal shall continue to expose the disaster picker so users can switch between startup presets later.

* **FR-8.2: Status Bar Feedback**
  * A bottom-center floating pill shall report operational status and diagnostics:
    * Connection states: `Waiting for sheet configuration…`, `Detecting columns…`, `Loading geocoder…`, `Fetching data…`.
    * Polling results: Timestamp of last successful fetch, total incident count, total sheets, open incident count, closed incident count, and count of unmatched addresses.
    * Error messages: Informative network and parsing error messages.

* **FR-8.3: Commit Metadata Display**
  * A discreet floating badge in the lower-left corner shall display the deployed commit ID (with a direct link to the commit on GitHub) and the commit timestamp/date for version tracking.

### 2.9 Custom Map Features

* **FR-8.4: User-Drawn Geometries**
  * The application shall allow users to draw points, lines, and polygons directly on the map.
  * Each feature shall have a custom color, FontAwesome icon, and label, plus an optional description stored locally in the browser.
  * The description shall not be displayed in the map popup or otherwise rendered on the map.
* **FR-8.5: Local Persistence & Management**
  * Custom features shall be persisted in browser local storage and restored when the map is reopened.
  * Users shall be able to delete saved custom features from the Custom Features dialog.

---

### 2.10 Road Conditions and Detours (`/roads/`)

- Road lines are split at junctions into segments whose IDs derive from network
  and geometry. Loose street ends within 15 m of the highway or 5 m of another
  street are joined.
- Highway segments, at most 250 m long, are static data stored in
  `assets/highway-segments.geojson`. Street feed changes do not alter them; a
  street that meets one away from its ends cannot be routed onto it, and the
  page says so.
- On load a modal dialog asks whether to edit highway conditions or detours;
  dismissing it shows highway conditions.
- Highway segments take Icy, Plowed, Clear, or Unknown (no report); Clear is
  never cindered. Reports carry time and the editor's initials, derived from the Google account name, and are stale after 4 hours.
- Conditions are staged per segment, shown as unsaved, and written together in
  one save. The save applies nothing if any staged segment changed since it was
  selected, unless the user confirms replacing it.
- Highway segments are shown on the map and on a west-to-east bar that is
  keyboard operable. Segment details appear in a map-corner card.
- Detours are ordered segments, usable in both directions, with a name, notes, optional Traffic
  Control Point name, and operator-controlled active state.
- The main map has an off-by-default Detours third-party layer showing active
  detours, refreshed every minute. It reads with the signed-in account, or the
  public browser key when configured.
- Reads are public; writes require Google sign-in and use a Drive etag
  precondition. Without configured files, and on previews, nothing is saved.

## 3. Address Extraction CLI Tool (`scripts/fetch_addresses.py`)

* **FR-9.1: Geographic Boundary Input**
  * The standalone CLI tool shall query OpenStreetMap via Overpass API to generate geocoder lookup tables.
  * Shall accept boundaries via mutually exclusive parameters:
    * `--bbox south,west,north,east`: Decimal degree bounding box coordinates with validation (`south < north`, `west < east`).
    * `--poly FILE`: Path to a polygon boundary file (GeoJSON Feature/Polygon, JSON coordinate array, or WKT `POLYGON(...)`).

* **FR-9.2: Overpass API Querying & Resilience**
  * Shall query `https://overpass-api.de/api/interpreter` for all nodes, ways, and relations containing `addr:housenumber` and `addr:street` tags using `out center;`.
  * Shall include a customized `User-Agent` identifying the tool and repository.
  * Shall implement automatic exponential backoff retry logic for HTTP 429 rate-limiting (up to 3 retries, 5s backoff).

* **FR-9.3: Address Formatting & Deduplication**
  * Shall extract `{addr:housenumber} {addr:street}` pairs and resolve coordinates (`lat`/`lon` for nodes, `center.lat`/`center.lon` for ways/relations).
  * Shall deduplicate identical addresses (retaining the first occurrence).
  * Shall output a JSON file mapping addresses to `{ "lat": <float>, "lon": <float> }`.

* **FR-9.4: Street Centerpoints**
  * Shall query named `highway` ways (excluding footways, paths, and other non-streets) and add one entry per street name, located on the street nearest its length-weighted centroid.
  * The map's location search shall resolve a street name without a house number to this entry. Incident plotting does not use street entries.

---

## 4. Data Specifications & Schemas

### 4.1 Google Sheet Format (CSV Representation)

| Header Example | Description | Type / Constraints |
| :--- | :--- | :--- |
| `Address` *(Required)* | Street address with house number (e.g., `1234 Nesthorn Drive`) | String; non-empty row required |
| `Status` *(Optional)* | Incident resolution status (`open` or `closed`) | String (case-insensitive); defaults to open |
| `Label` *(Optional)* | Free-text description or incident title | String; defaults to `Incident #N` |

### 4.2 Geocoder JSON (`addresses.json`) Schema

```json
{
  "1234 Nesthorn Drive": {
    "lat": 34.85712,
    "lon": -119.15534
  },
  "56 Mil Potrero Highway": {
    "lat": 34.85123,
    "lon": -119.16245
  }
}
```

### 4.3 Disaster Preset JSON (`assets/disaster-modes.json`) Schema

```json
{
  "version": 1,
  "defaultModeId": "blank-map",
  "modes": [
    {
      "id": "earthquake",
      "label": "Earthquake",
      "description": "Preload a sheet template for quake response incidents.",
      "icon": {
        "fa": "fa-solid fa-house-crack",
        "label": "Earthquake"
      },
      "preset": {
        "geocoder": {
          "url": "",
          "useLocalFile": true
        },
        "baseLayer": "OpenStreetMap",
        "enabledThirdPartyLayers": ["Known Fire Incidents"],
        "mapView": {
          "lat": 34.857,
          "lng": -119.155,
          "zoom": 13
        },
        "sheets": [
          {
            "name": "Earthquake Incidents",
            "rawUrl": "",
            "columnMapping": {
              "address": 0,
              "status": 1,
              "label": 2,
              "category": null
            },
            "columnHeaders": {
              "address": "Location",
              "status": "Status",
              "label": "Label"
            },
            "closedStatusValues": ["closed", "complete"],
            "closedColor": "#7F8C8D",
            "headers": ["Location", "Status", "Label"],
            "icon": {
              "fa": "fa-solid fa-house-crack",
              "label": "Earthquake"
            },
            "color": "#D97706",
            "categoryOptions": []
          }
        ]
      }
    }
  ]
}
```

* `defaultModeId` shall identify one of the entries in `modes`.
* `modes[].icon.fa` shall be a Font Awesome class string used in the modal picker.
* `preset.sheets` may be empty to support a blank-map startup.
* `preset.geocoder`, `preset.baseLayer`, `preset.enabledThirdPartyLayers`, and `preset.mapView` are optional; omitted values fall back to normal application defaults.
* `preset.sheets[].rawUrl` is optional so a preset can define sheet styling before a Google Sheet URL is attached.
* `preset.sheets[].closedStatusValues` is an optional array of case-insensitive
  status values that designate closed incidents; blank or omitted values default to
  `["closed", "complete"]`.
* `preset.sheets[].closedColor` is an optional hex color for closed incident
  markers; omitted values default to `"#7F8C8D"`. Closed incidents always use
  the sheet's configured icon.
* `assets/disaster-modes.json` shall be the single source of truth for disaster presets; the application shall not duplicate preset definitions in code.

---

## 5. Build, Quality & CI/CD Pipeline

* **FR-10.1: Code Quality & Linting**
  * JavaScript within `index.html` shall be validated using ESLint with HTML plugin rules (`npm run lint`).
  * `npm test` shall run lint and Node security regressions (`npm run test:security`).
    Imported/shared map styles shall be validated before rendering; invalid colors
    and icons shall use safe defaults with a visible warning, without rejecting
    otherwise usable maps. HTML attributes shall independently escape untrusted data.
  * Python scripts shall be tested using `unittest` (`python -m unittest discover tests`).

* **FR-10.2: Continuous Deployment**
  * GitHub Actions (`deploy-pages.yml`) shall run JavaScript lint/security regressions and Python tests on every push and pull request.
  * On commits merged into `main`, the workflow shall automatically execute `fetch_addresses.py` with the Pine Mountain Club bounding box (`34.8,-119.2,34.9,-119.1`) to build `addresses.json` and publish the site to GitHub Pages.
