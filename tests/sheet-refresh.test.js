import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/**
 * Loads an actual top-level app function, failing if its declaration is missing.
 * @param {string} name An app function whose closing brace uses the app's two-space indent.
 * @returns {string} The complete declaration, never a copied implementation.
 */
function declaration(name) {
  const match = html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app declaration: ${name}`);
  return match[0];
}

/**
 * Builds a minimal DOM element with observable text, visibility, and layout.
 * @returns {object} An element stub for the warning and status surfaces.
 */
function element() {
  const classes = new Set(['hidden']);
  return {
    textContent: '',
    dataset: {},
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle(name, enabled) {
        if (enabled) classes.add(name);
        else classes.delete(name);
      }
    },
    get offsetHeight() { return classes.has('hidden') ? 0 : 80; },
    querySelector() { return this.content ||= element(); },
    setAttribute(name, value) { this[name] = value; }
  };
}

/**
 * Supplies controlled I/O and Leaflet/DOM boundaries around the real refresh code.
 * @param {object} options Optional fieldTeamMode flag.
 * @returns {object} VM app state, fixtures, fake clock/timers, and observed effects.
 * @post Every harness is isolated; no network requests or real timers are started.
 */
function harness({ fieldTeamMode = false } = {}) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  let timerId = 0;
  const timers = new Map();
  const responses = new Map();
  const calls = [];
  const removed = [];
  const errors = [];
  const nodes = new Map();
  const cards = [];
  const groups = new Map();
  const getNode = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const context = vm.createContext({
    Map, Set, Number, String, Array, Object, Math, Promise,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    console: { error: (...args) => errors.push(args), warn() {} },
    document: {
      getElementById: getNode,
      querySelectorAll: () => cards,
      documentElement: { style: { setProperty() {} } }
    },
    setInterval: (callback, interval) => {
      timers.set(++timerId, { callback, interval });
      return timerId;
    },
    clearInterval: id => timers.delete(id),
    sheetRefreshStates: new Map(),
    mapChangeLog: [],
    sheetChangeBaselines: new Map(),
    CHANGE_LOG_LIMIT: 200,
    SHEET_FRESHNESS_INTERVAL_MS: 60000,
    sheetFreshnessTimer: null,
    sheets: [],
    incidentMarkers: {},
    map: { removeLayer: marker => removed.push(marker), invalidateSize() {} },
    pollTimer: null,
    pollIntervalMs: 30000,
    thirdPartyLayers: { 'Snowplow Status': { setRefreshInterval(ms) { this.intervalMs = ms; } } },
    hasLoadedMap: true,
    normalizePollIntervalMs: ms => ms,
    statusBar: getNode('status-bar'),
    mapInformationChanges: getNode('map-information-changes'),
    fieldTeamMode,
    presetEditorMode: false,
    demoMode: false,
    fieldTeamStatus: getNode('fieldteam-status'),
    fieldTeamNotice: getNode('fieldteam-notice'),
    fieldTeamRefreshButton: element(),
    fieldTeamRefreshInFlight: false,
    fieldTeamAssignmentColumnChecked: true,
    fieldTeamAssignmentColumn: 3,
    fieldTeamDetailsBackdrop: element(),
    fieldTeamIncidents: [],
    mapStyleWarningMessage: () => '',
    FIELD_TEAM_UNASSIGNED_COLOR: '#bbb',
    renderFieldTeamTeamOptions() {},
    renderFieldTeamIncidentList() {},
    updateFieldTeamMarkerVisibility() {},
    closeFieldTeamIncidentDetails() {},
    findFieldTeamAssignmentColumn: () => 3,
    parseFieldTeamAssignments: () => [],
    isFieldTeamIncidentSelected: () => true,
    mapInformationToggle: { ...element(), firstElementChild: {} },
    mapInformationUnmatched: getNode('map-information-unmatched'),
    syncSharedMapAfterLocalChange() {},
    updateMapAlerts() {},
    updateLegend() {},
    fetchSheetRows: async sheet => {
      calls.push(sheet.id);
      const response = responses.get(sheet.id);
      if (response instanceof Error) throw response;
      return response;
    },
    resolveSheetColumnMapping: (sheet, headers) => { sheet.headers = headers; },
    ensureCategoryOptionsFromRows() {},
    syncSheetSourcedCategories: async () => {},
    parseGoogleSheetDetails: () => null,
    parseCoordinatePair: address => {
      const [lat, lon] = address.split(',').map(Number);
      return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    },
    decodeOpenLocationCode: () => null,
    geocode: () => null,
    geocoderIndex: null,
    googleGeocode: async () => null,
    getCategoryStyle: () => null,
    getIncidentStyle: sheet => ({ icon: sheet.icon, color: sheet.color }),
    shouldShowIncident: (sheet, _category, open, geo) => sheet.visible && open && geo,
    getIncidentLayerGroup: sheet => {
      if (!groups.has(sheet.id)) groups.set(sheet.id, { removeLayer: marker => removed.push(marker) });
      return groups.get(sheet.id);
    },
    syncIncidentMarkerLayer: (marker, visible) => { marker.visible = Boolean(visible); },
    isMoreThanOneDegreeFromPmc: () => false,
    colLetter: index => String(index),
    buildDivIcon: () => 'icon',
    popupHtml: incident => incident.label,
    L: {
      marker: (latLng, options) => ({
        latLng, options,
        bindPopup(content) { this.popup = content; },
        setPopupContent(content) { this.popup = content; },
        setLatLng(coords) { this.latLng = coords; },
        setIcon() {},
        getElement: () => element(),
        getPopup: () => null,
        on() {}
      })
    },
    // Manage Sheets cancellation dependencies, unrelated to refresh behavior.
    sheetModalSessionToken: 0,
    savedVectorLayersSnapshot: null,
    savedModalStateSnapshot: null,
    stagedDefaults: null,
    savedSheetsSnapshot: null,
    sheetModal: element(),
    renderSheetsModal() { context.updateSheetFreshnessUI(); },
    persistAppState() {},
    clearError() {}
  });
  const names = [
    'sheetRefreshSource', 'removeObsoleteSheetMarkers', 'reconcileSheetRefreshStates',
    'sheetFreshnessMessage', 'updateSheetFreshnessUI', 'refreshSheetData',
    'plotSheetRows', 'fetchAndPlotSheet', 'fetchAndPlot', 'pollSheetsUnlessEditingSetup', 'startPolling',
    'updatePollInterval', 'setStatus', 'cancelSheetModal', 'clearMarkers',
    'summarizeMapSheetData', 'updateMapSheetInformation',
    'copySheetRows', 'changeLogDisplayValue', 'mapChangeRowKey', 'describeMapChangeRow',
    'updateMapChangeLogUI', 'groupMapChangeRows', 'recordMapSheetChanges', 'compareMapChangeFields',
    'updateMapSheetChangeBaseline', 'severityColor', 'mixHexColors', 'normalizeHexColor'
  ];
  vm.runInContext(names.map(declaration).join('\n'), context);
  const addSheet = (id, name = id) => {
    const sheet = {
      id, name, rawUrl: `https://example.test/${id}.csv`,
      columnMapping: { address: 0, status: 1, label: 2 },
      closedStatusValues: ['closed'], icon: { fa: 'pin' }, color: '#123456',
      closedColor: '#999', visible: true
    };
    context.sheets.push(sheet);
    const card = element();
    card.dataset.sheetId = id;
    cards.push(card);
    return sheet;
  };
  return {
    app: context, addSheet, responses, calls, removed, errors, timers, cards,
    node: getNode,
    advance(ms) {
      now += ms;
      for (const timer of [...timers.values()]) {
        if (timer.interval === 60000) timer.callback();
      }
    }
  };
}

const rows = (...labels) => [
  ['Location', 'Status', 'Label', 'Assigned Team'],
  ...labels.map((label, index) => [`34.${80 + index}, -119.15`, 'open', label, 'Team A'])
];

test('batch failure retains the failed sheet while healthy sheets reconcile, then recovers', async () => {
  const h = harness();
  const a = h.addSheet('a', 'Incidents');
  h.addSheet('b');
  h.responses.set('a', rows('A1', 'A2'));
  h.responses.set('b', rows('B1', 'B2'));
  assert.equal((await h.app.fetchAndPlot()).success, true);
  const original = h.app.incidentMarkers.a__0;
  const cache = a.lastRows;
  const lastSuccess = h.app.sheetRefreshStates.get('a').lastSuccessAt;
  h.responses.set('a', new Error('HTTP 503'));
  h.responses.set('b', rows('B changed'));
  h.advance(120000);
  assert.equal((await h.app.fetchAndPlot()).success, false);
  assert.equal(h.app.incidentMarkers.a__0, original);
  assert.deepEqual([...original.latLng], [34.8, -119.15]);
  assert.equal(h.app.incidentMarkers.a__1.popup, 'A2');
  assert.equal(a.lastRows, cache);
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, lastSuccess);
  assert.equal(h.app.incidentMarkers.b__0.popup, 'B changed');
  assert.equal(h.app.incidentMarkers.b__1, undefined);
  assert.equal(h.node('map-information-count').textContent, '3 incidents: 3 open, 0 closed');
  assert.match(h.cards[0].textContent, /2 min ago/);
  assert.equal(h.node('sheet-data-warning').classList.contains('hidden'), false);
  assert.equal(h.node('fieldteam-data-warning').classList.contains('hidden'), true);
  await h.app.fetchAndPlot();
  assert.equal(h.app.incidentMarkers.a__0, original);
  h.responses.set('a', rows('A recovered'));
  h.advance(60000);
  assert.equal((await h.app.fetchAndPlot()).success, true);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'A recovered');
  assert.equal(h.app.incidentMarkers.a__1, undefined);
  assert.equal(h.app.sheetRefreshStates.get('a').error, '');
  assert.ok(h.app.sheetRefreshStates.get('a').lastSuccessAt > lastSuccess);
  assert.equal(h.node('sheet-data-warning').classList.contains('hidden'), true);
  assert.equal(h.cards[0].classList.contains('hidden'), true);
  assert.equal(h.timers.size, 0);
});

test('all failed sheets remain stale until each recovers; ages advance with polling off', async () => {
  const h = harness();
  for (const id of ['a', 'b']) {
    h.addSheet(id);
    h.responses.set(id, rows(id));
  }
  await h.app.fetchAndPlot();
  for (const id of ['a', 'b']) h.responses.set(id, new Error('Offline'));
  await h.app.fetchAndPlot();
  assert.equal(Object.keys(h.app.incidentMarkers).length, 2);
  assert.equal(h.timers.size, 1);
  h.app.updatePollInterval(0);
  assert.equal(h.app.thirdPartyLayers['Snowplow Status'].intervalMs, 0);
  h.app.setStatus('Unrelated map action');
  h.advance(300000);
  assert.match(h.node('sheet-data-warning').content.textContent, /5 min ago/);
  h.responses.set('a', rows('recovered'));
  await h.app.fetchAndPlotSheet('a');
  assert.doesNotMatch(h.node('sheet-data-warning').content.textContent, /^a:/m);
  assert.match(h.node('sheet-data-warning').content.textContent, /^b:/m);
  assert.equal(h.timers.size, 1);
});

test('first failure reports unavailable data without inventing an age', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', new Error('Unauthorized'));
  await h.app.fetchAndPlot();
  assert.deepEqual(Object.keys(h.app.incidentMarkers), []);
  assert.match(h.cards[0].textContent, /No incident data is available/);
  assert.doesNotMatch(h.cards[0].textContent, /min ago/);
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, null);
  assert.equal(h.timers.size, 0);
});

test('successful empty data removes prior incidents and clears the warning', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', rows('old'));
  await h.app.fetchAndPlot();
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlot();
  h.responses.set('a', rows());
  await h.app.fetchAndPlotSheet('a');
  assert.deepEqual(Object.keys(h.app.incidentMarkers), []);
  assert.equal(h.node('sheet-data-warning').classList.contains('hidden'), true);
});

test('live refresh logs field changes after a first-fetch baseline', async () => {
  const h = harness();
  const sheet = h.addSheet('a', 'Incidents');
  sheet.columnMapping.severity = 3;
  sheet.severityEnabled = true;
  sheet.severityLevels = [
    { value: '1', position: 0.25 },
    { value: '2', position: 0.75 }
  ];
  h.responses.set('a', [
    ['Location', 'Status', 'Label', 'Severity'],
    ['34.80, -119.15', 'open', 'Address X', '1']
  ]);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.mapChangeLog.length, 0);

  h.responses.set('a', [
    ['Location', 'Status', 'Label', 'Severity'],
    ['34.80, -119.15', 'open', 'Address X', '2']
  ]);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.mapChangeLog.length, 1);
  assert.equal(h.app.mapChangeLog[0].kind, 'severity');
  assert.notEqual(h.app.mapChangeLog[0].oldColor, h.app.mapChangeLog[0].newColor);
  assert.match(h.app.mapChangeLog[0].text, /Address X — 34\.80, -119\.15.*Status changed/);
  assert.doesNotMatch(h.app.mapChangeLog[0].text, /\b1\b|\b2\b/);
  assert.equal(h.node('map-information-changes').textContent, '1 map change');
});

test('change log distinguishes titled incidents at the same address after reordering', async () => {
  const h = harness();
  h.addSheet('a', 'Incidents');
  const header = rows()[0];
  const location = '34.80, -119.15';
  h.responses.set('a', [header, [location, 'open', 'Tree'], [location, 'open', 'Power']]);
  await h.app.fetchAndPlotSheet('a');
  h.responses.set('a', [header, [location, 'open', 'Power'], [location, 'closed', 'Tree']]);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.mapChangeLog.length, 1);
  assert.match(h.app.mapChangeLog[0].text, /Tree.*Status changed from open to closed/);
});

test('a changed sheet header does not turn column moves into incident edits', async () => {
  const h = harness();
  h.addSheet('a');
  const location = '34.80, -119.15';
  h.responses.set('a', [['Location', 'Status', 'Label'], [location, 'open', 'Tree']]);
  await h.app.fetchAndPlotSheet('a');
  h.responses.set('a', [['Location', 'Label', 'Status'], [location, 'Tree', 'open']]);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.mapChangeLog.length, 0);
});

test('cached replot preserves stale state, time, and existing visibility rules', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  h.responses.set('a', rows('cached'));
  await h.app.fetchAndPlot();
  const lastSuccess = h.app.sheetRefreshStates.get('a').lastSuccessAt;
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlotSheet('a');
  sheet.visible = false;
  await h.app.fetchAndPlotSheet('a', sheet.lastRows);
  assert.equal(h.app.incidentMarkers.a__0.visible, false);
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, lastSuccess);
  assert.equal(h.app.sheetRefreshStates.get('a').error, 'Offline');
  assert.equal(h.calls.length, 2);
  assert.match(h.app.statusBar.textContent, /Replotted cached data/);
  assert.equal(h.app.summarizeMapSheetData().lastSuccessAt, lastSuccess);
});

test('map diagnostics aggregate current sheets and keep unmatched incidents in the totals', async () => {
  const h = harness();
  const first = h.addSheet('a');
  const second = h.addSheet('b');
  first.lastRows = [rows()[0], ['Unknown address', 'closed', 'Cached incident']];
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.node('map-information-count').textContent, '1 incident: 0 open, 1 closed');
  assert.equal(h.node('map-information-time').textContent, 'Not yet available');
  assert.equal(h.node('map-information-unmatched').textContent, '1 unmatched address');

  h.responses.set('b', rows('Live incident', 'Another live incident'));
  await h.app.fetchAndPlotSheet('b');
  const summary = h.app.summarizeMapSheetData();
  assert.equal(summary.count, 3);
  assert.equal(summary.unmatchedLocations[0].address, 'Unknown address');
  assert.equal(summary.lastSuccessAt, h.app.sheetRefreshStates.get(second.id).lastSuccessAt);
  h.app.sheets = [second];
  h.app.reconcileSheetRefreshStates();
  assert.equal(h.node('map-information-count').textContent, '2 incidents: 2 open, 0 closed');
  assert.equal(h.node('map-information-unmatched').classList.contains('hidden'), true);
});

test('blank locations and unmatched addresses are reported separately without plotting empty rows', async () => {
  const h = harness();
  h.addSheet('a', 'Incidents');
  h.app.map.getZoom = () => 13;
  h.app.currentBaseLayer = { options: {} };
  h.app.buildSharedMapAlertMessage = () => '';
  h.app.updateMapAlerts = vm.runInContext(
    `${declaration('updateMapAlerts')}; updateMapAlerts`,
    h.app
  );
  h.responses.set('a', [
    ['Location', 'Status', 'Label', 'Assigned Team'],
    ['', 'open', 'Power outage', 'Team A'],
    ['Unknown address', 'closed', 'Tree down', 'Team A'],
    ['34.80, -119.15', 'open', 'Mapped incident', 'Team A'],
    ['', '', '', '']
  ]);

  await h.app.fetchAndPlotSheet('a');
  const stats = h.app.sheetRefreshStates.get('a').plot;
  const summary = h.app.summarizeMapSheetData();

  assert.equal(stats.count, 3);
  assert.deepEqual(Object.keys(h.app.incidentMarkers), ['a__2']);
  assert.equal(summary.count, 3);
  assert.equal(summary.incidentsWithoutLocation.length, 1);
  assert.equal(summary.incidentsWithoutLocation[0].label, 'Power outage');
  assert.equal(summary.incidentsWithoutLocation[0].status, 'Open');
  assert.equal(summary.unmatchedLocations.length, 1);
  assert.equal(summary.unmatchedLocations[0].address, 'Unknown address');
  h.app.updateMapAlerts();
  assert.equal(
    h.node('map-information-unmatched').textContent,
    '1 incident missing a location; 1 unmatched address'
  );
  assert.equal(h.node('map-information-unmatched').classList.contains('hidden'), false);
  assert.equal(h.app.mapInformationToggle.classList.contains('has-warning'), true);
  assert.match(h.node('map-information-warning').textContent, /1 incident missing a location/);

  h.responses.set('a', rows());
  await h.app.fetchAndPlotSheet('a');
  h.app.updateMapAlerts();
  assert.equal(h.node('map-information-unmatched').classList.contains('hidden'), true);
  assert.equal(h.app.mapInformationToggle.classList.contains('has-warning'), false);
});

test('unlocated incident details are grouped by source sheet in the existing modal', () => {
  const createElement = tagName => {
    const children = [];
    let ownText = '';
    const node = {
      tagName,
      children,
      className: '',
      appendChild(child) { children.push(child); return child; },
      append(...items) { children.push(...items); },
      replaceChildren(...items) { children.splice(0, children.length, ...items); },
      setAttribute() {},
      get textContent() { return ownText + children.map(child => child.textContent).join(''); },
      set textContent(value) { ownText = String(value); children.length = 0; }
    };
    return node;
  };
  let opened = false;
  const modal = createElement('div');
  const dialog = createElement('div');
  const list = createElement('div');
  const context = vm.createContext({
    Map,
    document: {
      createElement,
      createTextNode: text => {
        const node = createElement('#text');
        node.textContent = text;
        return node;
      }
    },
    unmatchedLocationsModal: modal,
    unmatchedLocationsDialog: dialog,
    unmatchedLocationsList: list,
    unmatchedLocationsCloseBtn: null,
    summarizeMapSheetData: () => ({
      incidentsWithoutLocation: [{
        sheetId: 'a',
        sheetName: 'Incidents',
        sheetUrl: null,
        label: 'Power outage',
        status: 'Open',
        rowNumber: 2
      }],
      unmatchedLocations: []
    }),
    openManagedModal: () => { opened = true; }
  });
  vm.runInContext(`${declaration('openUnmatchedLocationsModal')}; openUnmatchedLocationsModal()`, context);

  assert.equal(opened, true);
  assert.equal(list.children.length, 1);
  assert.match(list.textContent, /Location not provided/);
  assert.match(list.textContent, /Incidents/);
  assert.match(list.textContent, /Power outage — Open — no location provided/);
});

test('map information warns until all map warnings clear, without elevating shared notices', () => {
  const h = harness();
  let zoom = 22;
  h.app.map.getZoom = () => zoom;
  h.app.currentBaseLayer = { options: { maxZoom: 19 } };
  h.app.incidentMarkers.outside = { _isOutOfRange: true };
  h.app.buildSharedMapAlertMessage = () => 'Next refresh in 10 seconds.';
  vm.runInContext(declaration('updateMapAlerts'), h.app);
  h.app.updateMapAlerts();
  assert.match(h.node('map-information-warning').textContent, /not available for this base map/);
  assert.equal(h.app.mapInformationToggle.classList.contains('has-warning'), true);
  assert.equal(h.app.mapInformationToggle['aria-label'], 'Map information: warnings');
  zoom = 19;
  h.app.updateMapAlerts();
  assert.doesNotMatch(h.node('map-information-warning').textContent, /not available/);
  assert.equal(h.app.mapInformationToggle.classList.contains('has-warning'), true);
  delete h.app.incidentMarkers.outside;
  h.app.updateMapAlerts();
  assert.equal(h.node('map-information-warning').textContent, '');
  assert.equal(h.app.mapInformationToggle.classList.contains('has-warning'), false);
  assert.equal(h.node('map-information-shared').textContent, 'Next refresh in 10 seconds.');
});

test('cached rows are not applied after a tracked sheet source changes', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  h.responses.set('a', rows('Source A incident'));
  await h.app.fetchAndPlotSheet('a');
  const sourceARows = sheet.lastRows;

  sheet.rawUrl = 'https://example.test/source-b.csv';
  h.responses.set('a', rows('Source B incident'));
  await h.app.fetchAndPlotSheet('a', sourceARows);

  assert.equal(h.app.incidentMarkers.a__0.popup, 'Source B incident');
  assert.equal(sheet.lastRows[1][2], 'Source B incident');
  assert.equal(h.calls.length, 2);
});

test('shared-map toolbar follows the warning in flow on narrow screens and offsets on desktop', () => {
  assert.match(html, /body\.shared-map-active #toolbar \{ top: calc\(62px \+ var\(--sheet-warning-height, 0px\)\); \}/);
  assert.match(html, /@media \(max-width: 680px\) \{[^}]*\}\s*#toolbar,\s*body\.shared-map-active #toolbar \{\s*position: relative;\s*top: auto;/);
  assert.match(html, /<div id="map-layout"[^>]*>[\s\S]*?<div id="shared-map-mode-banner"[\s\S]*?<div id="sheet-data-warning"[\s\S]*?<div id="toolbar">[\s\S]*?<div id="map"><\/div>\s*<\/div>/);
  assert.match(declaration('updateSheetFreshnessUI'), /setProperty\('--sheet-warning-height', `\$\{height\}px`\)/);
});

test('custom icon classes are added without parsing them as HTML', () => {
  const createElement = tagName => ({
    tagName: tagName.toUpperCase(),
    children: [],
    style: {},
    setAttribute() {},
    addEventListener() {},
    appendChild(child) { this.children.push(child); },
    querySelectorAll() { return []; }
  });
  const context = vm.createContext({
    ICON_OPTIONS: [],
    document: { createElement },
    formatIconLabel: () => 'Custom icon',
    openFontAwesomePickerDialog() {}
  });
  vm.runInContext(declaration('buildIconPicker'), context);
  const container = createElement('div');
  const injectedMarkup = '"><img src=x onerror=alert(1)>';

  context.buildIconPicker(container, { fa: injectedMarkup }, () => {}, '#000000');

  const icon = container.children[0].children[0].children[0];
  assert.equal(icon.tagName, 'I');
  assert.equal(icon.className, injectedMarkup);
  assert.equal(container.children[0].children[0].innerHTML, undefined);
});

test('field-team refresh retains incidents and warns until recovery without losing other notices', async () => {
  const h = harness({ fieldTeamMode: true });
  h.addSheet('a');
  h.app.findFieldTeamAssignmentColumn = () => -1;
  h.responses.set('a', rows('Field incident'));
  await h.app.fetchAndPlotSheet('a');
  const incidents = h.app.fieldTeamIncidents;
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.fieldTeamIncidents, incidents);
  assert.equal(h.node('fieldteam-data-warning').classList.contains('hidden'), false);
  assert.equal(h.node('sheet-data-warning').classList.contains('hidden'), true);
  assert.match(h.app.fieldTeamNotice.textContent, /Team assignment column missing/);
  h.responses.set('a', rows('Recovered'));
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.fieldTeamIncidents[0].label, 'Recovered');
  assert.equal(h.node('fieldteam-data-warning').classList.contains('hidden'), true);
  assert.match(h.app.fieldTeamNotice.textContent, /Team assignment column missing/);
  assert.equal(h.app.fieldTeamRefreshButton.disabled, false);
});

test('polling restarts preserve unchanged sources; removal and replacement discard old data', async () => {
  const h = harness();
  const a = h.addSheet('a');
  h.addSheet('b');
  for (const id of ['a', 'b']) h.responses.set(id, rows(id));
  await h.app.startPolling();
  const marker = h.app.incidentMarkers.a__0;
  h.responses.set('a', new Error('Offline'));
  await h.app.startPolling();
  assert.equal(h.app.incidentMarkers.a__0, marker);
  h.app.sheets = [a];
  a.rawUrl = 'https://example.test/replacement.csv';
  await h.app.fetchAndPlot();
  assert.deepEqual(Object.keys(h.app.incidentMarkers), []);
  assert.equal(a.lastRows, undefined);
  assert.equal(h.app.sheetRefreshStates.has('b'), false);
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, null);
});

test('polling skips draft setup sheets so cancelling keeps the saved markers', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', rows('Saved incident'));
  await h.app.startPolling();
  const [poll] = [...h.timers.values()].filter(timer => timer.interval === 30000);
  h.app.savedSheetsSnapshot = JSON.parse(JSON.stringify(h.app.sheets));
  h.app.sheetModal.classList.remove('hidden');
  h.app.sheets = [{ ...h.app.sheets[0], id: 'draft', rawUrl: 'https://example.test/draft.csv' }];
  h.responses.set('draft', rows('Draft incident'));

  const result = await poll.callback();

  assert.equal(result.skipped, true);
  assert.deepEqual(h.calls, ['a']);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Saved incident');
  await h.app.cancelSheetModal();
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Saved incident');
  await poll.callback();
  assert.deepEqual(h.calls, ['a', 'a']);
});

test('cancelling Manage Sheets does not rewind data or freshness', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', rows('before modal'));
  await h.app.fetchAndPlot();
  h.app.savedSheetsSnapshot = JSON.parse(JSON.stringify(h.app.sheets));
  h.responses.set('a', rows('after modal'));
  h.advance(60000);
  await h.app.fetchAndPlot();
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlot();
  const state = h.app.sheetRefreshStates.get('a');
  h.app.cancelSheetModal();
  assert.equal(h.app.sheets[0].lastRows[1][2], 'after modal');
  assert.equal(h.app.sheetRefreshStates.get('a'), state);
  assert.match(h.cards[0].textContent, /Offline/);
});

test('cancelling a changed sheet URL preserves and replots the saved rows', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  h.responses.set('a', rows('Original source incident'));
  await h.app.fetchAndPlotSheet('a');
  const originalSource = sheet.rawUrl;
  h.app.savedSheetsSnapshot = JSON.parse(JSON.stringify(h.app.sheets));

  sheet.rawUrl = 'https://example.test/temporary.csv';
  h.responses.set('a', rows('Temporary source incident'));
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Temporary source incident');

  await h.app.cancelSheetModal();

  assert.equal(h.app.sheets[0].rawUrl, originalSource);
  assert.equal(h.app.sheets[0].lastRows[1][2], 'Original source incident');
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Original source incident');
  assert.equal(h.app.sheetRefreshStates.get('a').source, originalSource);
  assert.equal(h.calls.length, 2);
});

test('snapshot replacement resets the prior dataset but retains imported data if live access fails', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  h.responses.set('a', rows('Old dataset'));
  await h.app.fetchAndPlot();
  const marker = h.app.incidentMarkers.a__0;
  h.app.sheets = [{ ...sheet, lastRows: rows('Imported dataset') }];
  h.responses.set('a', new Error('Offline'));
  await h.app.startPolling(true);
  assert.notEqual(h.app.incidentMarkers.a__0, marker);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Imported dataset');
  assert.ok(h.removed.includes(marker));
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, null);
  assert.match(h.cards[0].textContent, /last live update time unknown/);
});

test('snapshot application invalidates refresh state and polling before yielding', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', rows('Old incident'));
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.node('map-information-count').textContent, '1 incident: 1 open, 0 closed');
  const timer = h.app.setInterval(() => {}, 30000);
  h.app.pollTimer = timer;

  let finishAddressCheck;
  h.app.validateImportedSheet = sheet => sheet;
  h.app.normalizeImportedCustomFeatures = () => [];
  h.app.normalizeVectorLayerConfigs = () => [];
  h.app.disasterModes = { modes: [], defaultModeId: '' };
  h.app.baseLayers = {};
  h.app.getCurrentBaseLayerName = () => 'OpenStreetMap';
  h.app.sharedMapState = { hasLocalBaseLayerOverride: false };
  h.app.cloneJson = value => JSON.parse(JSON.stringify(value));
  h.app.customFeatures = [];
  h.app.saveCustomFeatures = () => {};
  h.app.renderAllCustomFeatures = () => {};
  h.app.renderCustomFeatureList = () => {};
  h.app.setVectorLayers = () => {};
  h.app.normalizePollIntervalMs = value => value;
  h.app.DEFAULT_POLL_INTERVAL_MS = 30000;
  h.app.geocoderInput = { value: '' };
  h.app.updateMatchSourceMapButton = () => {};
  h.app.checkLocalAddresses = () => new Promise(resolve => { finishAddressCheck = resolve; });
  h.app.handleSubmit = async options => {
    assert.equal(options.resetSheetData, true);
    return { success: true };
  };
  h.app.errorMsgEl = { textContent: '' };
  h.app.setStatus = () => {};
  vm.runInContext(declaration('applyMapSnapshot'), h.app);

  const loading = h.app.applyMapSnapshot({
    format: 'pmc-cert-map', version: 1,
    sheets: [{ id: 'a', rawUrl: 'https://example.test/imported.csv' }]
  });
  assert.equal(h.app.sheetRefreshStates.size, 0);
  assert.equal(h.app.pollTimer, null);
  assert.equal(h.timers.has(timer), false);
  assert.equal(h.app.sheets[0].rawUrl, 'https://example.test/imported.csv');
  assert.equal(h.node('map-information-count').textContent, 'No incident data loaded.');
  assert.equal(h.node('map-information-time').textContent, 'Not yet available');

  finishAddressCheck();
  await loading;
});

test('overlapping refreshes share I/O and late responses cannot resurrect removed sources', async () => {
  const h = harness();
  h.addSheet('a');
  let resolve;
  h.responses.set('a', new Promise(done => { resolve = done; }));
  const first = h.app.fetchAndPlot();
  const second = h.app.fetchAndPlotSheet('a');
  assert.equal(h.calls.length, 1);
  h.app.sheets = [];
  await h.app.fetchAndPlot();
  resolve(rows('late'));
  await Promise.all([first, second]);
  assert.deepEqual(Object.keys(h.app.incidentMarkers), []);
  assert.equal(h.app.sheetRefreshStates.size, 0);
});

test('removal during geocoding cannot resurrect a marker', async () => {
  const h = harness();
  h.addSheet('a');
  h.responses.set('a', [['Location'], ['Unresolved address']]);
  let resolve;
  const geocoding = new Promise(done => { resolve = done; });
  h.app.googleGeocode = () => geocoding;
  const refresh = h.app.fetchAndPlot();
  await Promise.resolve();
  h.app.sheets = [];
  await h.app.fetchAndPlot();
  resolve({ lat: 34.8, lon: -119.15 });
  await refresh;
  assert.deepEqual(Object.keys(h.app.incidentMarkers), []);
});

test('imported cached rows have unknown live age and cached plotting is not recovery', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  sheet.lastRows = rows('Imported');
  await h.app.fetchAndPlotSheet('a', sheet.lastRows);
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlotSheet('a');
  assert.match(h.cards[0].textContent, /last live update time unknown/);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Imported');
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, null);
});

test('consuming imported rows is not recorded as a live fetch', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  sheet.rawUrl = '';
  sheet.csvUrl = 'https://example.test/a.csv';
  sheet.importedRows = rows('Imported');
  vm.runInContext(declaration('fetchSheetRows'), h.app);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(sheet.importedRows, undefined);
  assert.equal(sheet.lastRows[1][2], 'Imported');
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, null);
});

test('plotting errors do not replace the last-good cache or record success', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  h.responses.set('a', rows('Last good'));
  await h.app.fetchAndPlot();
  const cache = sheet.lastRows;
  const lastSuccess = h.app.sheetRefreshStates.get('a').lastSuccessAt;
  h.responses.set('a', [['Location'], ['Address requiring geocoding']]);
  h.app.googleGeocode = async () => { throw new Error('Geocoding unavailable'); };
  const result = await h.app.fetchAndPlot();
  assert.equal(result.success, false);
  assert.equal(sheet.lastRows, cache);
  assert.equal(h.app.sheetRefreshStates.get('a').lastSuccessAt, lastSuccess);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'Last good');
  assert.match(h.cards[0].textContent, /Geocoding unavailable/);
});

test('freshness stays runtime-only while map snapshots retain the last-good rows', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  const linkedRows = rows('Snapshot incident');
  linkedRows.rowLinks = [[], [[], [], [{ start: 0, end: 8, uri: 'https://example.test/' }]]];
  h.responses.set('a', linkedRows);
  await h.app.fetchAndPlot();
  assert.equal(h.app.incidentMarkers.a__0._incident.fields[2].links[0].uri, 'https://example.test/');
  h.responses.set('a', new Error('Offline'));
  await h.app.fetchAndPlot();
  const baseLayer = {};
  Object.assign(h.app, {
    baseLayers: { OpenStreetMap: baseLayer }, currentBaseLayer: baseLayer,
    thirdPartyLayers: {}, selectedDisasterModeId: 'blank-map',
    serializeVectorLayers: () => [], geocoderInput: { value: '' },
    isOverridden: false, showClosedIncidents: false, customFeatures: [],
    savedGeocoderUrl: '', savedGeocoderOverridden: false,
    writeAppState: state => { h.app.savedState = state; }
  });
  h.app.map.getCenter = () => ({ lat: 34.8, lng: -119.15 });
  h.app.map.getZoom = () => 13;
  vm.runInContext(declaration('normalizeCategorySource') + declaration('mapSnapshot') + declaration('persistAppState'), h.app);
  const snapshot = h.app.mapSnapshot();
  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.sheets[0].rows, sheet.lastRows);
  assert.equal(JSON.parse(JSON.stringify(snapshot)).sheets[0].rowLinks[1][2][0].uri, 'https://example.test/');
  h.app.persistAppState();
  for (const state of [snapshot, h.app.savedState]) {
    const serialized = JSON.stringify(state);
    assert.doesNotMatch(serialized, /lastSuccessAt|lastRows|sheetRefreshStates|Offline/);
  }
});

test('Sheets API failure followed by CSV success is not stale; failed fallback retains markers', async () => {
  const h = harness();
  const sheet = h.addSheet('a');
  Object.assign(h.app, {
    parseGoogleSheetDetails: () => ({ spreadsheetId: 'id', gid: '0' }),
    isGoogleAuthenticated: () => true,
    googleAccessToken: 'test-only',
    fetchGoogleSheetRows: async () => { throw new Error('Token expired'); },
    toCsvUrl: url => url,
    getAlternateCsvUrl: () => 'https://example.test/alternate.csv',
    parseCsv: () => rows('CSV incident'),
    fetch: async () => ({ ok: true, text: async () => 'csv' })
  });
  vm.runInContext(declaration('fetchSheetRows'), h.app);
  await h.app.fetchAndPlotSheet('a');
  assert.equal(h.app.sheetRefreshStates.get('a').error, '');
  assert.ok(Number.isFinite(h.app.sheetRefreshStates.get('a').lastSuccessAt));
  const cache = sheet.lastRows;
  h.app.fetch = async () => ({ ok: false, status: 429 });
  await h.app.fetchAndPlotSheet('a');
  assert.equal(sheet.lastRows, cache);
  assert.equal(h.app.incidentMarkers.a__0.popup, 'CSV incident');
  assert.match(h.cards[0].textContent, /Refresh failed/);
});
