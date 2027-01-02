import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { validateCatalog } from '../assets/map-defaults.mjs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const disasterModes = JSON.parse(readFileSync(new URL('../assets/disaster-modes.json', import.meta.url), 'utf8'));
const demoSnapshot = JSON.parse(readFileSync(new URL('../assets/demo-map.json', import.meta.url), 'utf8'));
const payload = 'red"><img src=x onerror="globalThis.__styleXss=true">';
const iconPayload = `fa-solid fa-fire" onmouseover="globalThis.__styleXss=true`;
const invalidValues = [payload, iconPayload, "'><svg onload=alert(1)>",
  '&quot;><img src=x onerror=alert(1)>', '', null, 42, {}, []];

/**
 * Extract an actual top-level app function; fail loudly if the source layout changes.
 * @post Returns executable source including its closing brace, not a copied implementation.
 */
function functionSource(name, source = html) {
  const start = source.match(new RegExp(`^  (?:async )?function ${name}\\(`, 'm'));
  assert.ok(start, `Missing production function ${name}`);
  const rest = source.slice(start.index);
  const end = rest.match(/^  }\r?$/m);
  assert.ok(end, `Missing end of production function ${name}`);
  return rest.slice(0, end.index + end[0].length);
}

test('demo fixture is self-contained and rejects live sources and unresolved locations', () => {
  const { context: c } = harness();
  assert.doesNotThrow(() => c.validateDemoSnapshot(demoSnapshot));
  for (const change of [
    fixture => { fixture.sheets[0].rawUrl = 'https://example.com/incidents.csv'; },
    fixture => { fixture.sheets[0].rows[1][0] = 'Unresolved address'; },
    fixture => { fixture.pollIntervalMs = 30000; }
  ]) {
    const fixture = structuredClone(demoSnapshot);
    change(fixture);
    assert.throws(() => c.validateDemoSnapshot(fixture), /sample incidents with coordinates and no live sources/);
  }
});

test('plotting demo sheets passes bundled rows explicitly while normal refresh ignores source-less sheets', async () => {
  const { context: c } = harness();
  const sheet = { importedRows: demoSnapshot.sheets[0].rows };
  const calls = [];
  c.sheets = [sheet];
  c.reconcileSheetRefreshStates = () => {};
  c.updateMapAlerts = () => {};
  c.syncSharedMapAfterLocalChange = () => {};
  c.refreshSheetData = (...args) => calls.push(args);
  assert.equal((await c.fetchAndPlot()).success, true);
  assert.deepEqual(calls, []);
  assert.equal((await c.fetchAndPlot(true)).success, true);
  assert.deepEqual(calls, [[sheet, sheet.importedRows]]);
});

test('demo legend exposes named, enabled sample sheet and category filters', () => {
  const { context: c, elements } = harness();
  c.demoMode = true;
  c.sheets = demoSnapshot.sheets.map((sheet, index) => c.validateImportedSheet(sheet, index));
  c.updateLegend();
  const legend = elements.get('map-legend-box').innerHTML;
  assert.match(legend, /<input[^>]+aria-label="Show Sample resources"[^>]+ checked\s+\/>/);
  assert.match(legend, /<input[^>]+aria-label="Show Road access in Sample incidents"[^>]+ checked\s+\/>/);
});

test('demo custom features expose escaped details instead of the editor', () => {
  const { context: c } = harness();
  const layer = {
    bindPopup(html) { this.popup = html; },
    bindTooltip() {},
    on() { assert.fail('Demo features must not open the editor'); },
    addTo() {}
  };
  c.demoMode = true;
  c.customFeatureLayers = {};
  c.L.marker = () => layer;
  c.renderCustomFeature({ id: 'demo', type: 'point', coordinates: [34, -119],
    label: payload, description: payload, color: '#123456' });
  assert.ok(layer.popup.includes('&lt;img'));
  assert.ok(!layer.popup.includes('<img'));
  assert.equal(c.customFeatureLayers.demo, layer);
});

/** Return an actual array constant declaration, rejecting source-layout drift. */
function arraySource(name) {
  const start = html.indexOf(`  const ${name} = [`);
  assert.notEqual(start, -1);
  const end = html.indexOf('  ];', start);
  assert.notEqual(end, -1);
  return html.slice(start, end + 4);
}

/** Minimal effect recorder; HTML parsing/execution is verified separately in a browser. */
class Element {
  constructor() {
    this.innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.handlers = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  appendChild(child) { this.children.push(child); return child; }
  querySelector() { return new Element(); }
  querySelectorAll() { return []; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  setCustomValidity(value) { this.validationMessage = value; }
}

const functions = [
  'normalizeHexColor', 'reportStyleWarning', 'normalizeStyleColor', 'validateIconClass',
  'normalizeStyleIcon', 'normalizeCategoryOptions', 'normalizeCategorySource', 'formatIconLabel', 'normalizeClosedStatusValues',
  'createSheet', 'validateImportedSheet', 'normalizeImportedCustomFeatures', 'normalizePresetSheet',
  'normalizeDisasterModesData', 'normalizeFaClass', 'escHtml', 'renderSheetFieldValue', 'sanitizeLegendColor',
  'buildDivIcon', 'popupHtml', 'buildIconPicker', 'parseGoogleSheetDetails', 'getSheetBrowserUrl', 'renderSheetCard',
  'renderSheetShortcut', 'legendStyleToggle', 'updateLegend',
  'updateMapAlerts', 'normalizeVectorLayerConfig', 'normalizeVectorLayerConfigs',
  'detectDataSourceUrl', 'extractDriveFileId', 'serializeVectorLayers',
  'vectorLayerDataUrl', 'fetchVectorLayerGeoJson', 'parseKmlGeoJson', 'addPmcDivisionLabel', 'pmcDivisionStyle',
  'loadPmcDivisions',
  'applyMapSnapshot', 'importMapSnapshot', 'pullSharedMapFromDrive', 'startSharedMapPolling',
  'normalizeDriveVersion', 'mapSnapshot', 'vectorFeaturePopupHtml', 'renderCustomFeatureList',
  'setIconInputValidity', 'confirmIconSelection', 'selectIconTile', 'renderSeverityGradient',
  'mixHexColors', 'mapStyleWarningMessage', 'connectSharedMapFile', 'applyDisasterModeSelection',
  'setSheetCategorySource', 'exportPresetSheet', 'cleanHeaders', 'autoDetectColumns', 'resolveSheetColumnMapping',
  'validateDemoSnapshot', 'parseCoordinatePair', 'fetchAndPlot', 'renderCustomFeature'
];

/**
 * Load real functions into an isolated VM; stub unrelated DOM, map and network effects.
 * @post Each call gets fresh state and a diagnostic log; no browser or credentials needed.
 */
function harness() {
  const elements = new Map();
  const logs = [];
  const context = vm.createContext({
    console: { warn: (...args) => logs.push(args.join(' ')) },
    Set, Date, URL,
    document: {
      createElement: () => new Element(),
      getElementById: id => {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
      }
    },
    L: { divIcon: config => config },
    mapStyleWarnings: new Set(), sheetRefreshStates: new Map(), pollTimer: null,
    sheetIdCounter: 1, sheets: [], vectorLayers: [],
    customFeatures: [], mapIsReadOnly: true, demoMode: false, showClosedIncidents: true,
    hiddenCategoryMappings: new Set(), hiddenThirdPartyRamps: new Set(), hiddenSheetCategories: new Set(),
    thirdPartyLayers: { 'Snowplow Status': { setRefreshInterval() {} } }, incidentMarkers: {}, sharedMapState: {},
    currentBaseLayer: { options: {} }, baseLayers: {},
    mapInformationToggle: Object.assign(new Element(), { firstElementChild: new Element() }),
    map: { getZoom: () => 13, hasLayer: () => false, setView: () => {},
      getCenter: () => ({ lat: 34.85, lng: -119.15 }) },
    customFeatureList: new Element(), faCustomInput: new Element(), faCustomError: new Element(),
    faPickerSubmit: new Element(), faPickerModal: new Element(), faPickerActiveStyle: 'fa-solid',
    faIconGrid: new Element(), faPickerCallback: () => {}, closeManagedModal: () => {},
    updateSelectionPreview: () => {},
    toCsvUrl: value => value, populateSelect: () => {}, renderCategoryStyles: () => {},
    buildSharedMapAlertMessage: () => '', updateMapSheetInformation: () => {},
    VECTOR_LAYER_POPUP_MAX_PROPERTIES: 20,
    PMC_DIVISION_FILL_OPACITY: 0.18,
    VECTOR_LAYER_STROKE_WEIGHT: 2,
    VECTOR_LAYER_SOURCE_LABELS: { geojson: 'GeoJSON', kml: 'KML', 'google-mymaps': 'Google My Maps' },
    MY_MAPS_EXPORT_HINT: 'Check that the map is public and allows export, or add a hosted .kml export instead.',
    disasterModes: { defaultModeId: 'test', modes: [{ id: 'test' }] }, selectedDisasterModeId: 'test',
    getCurrentBaseLayerName: () => '', cloneJson: value => JSON.parse(JSON.stringify(value)),
    geocoderInput: new Element(), errorMsgEl: new Element(),
    DEFAULT_POLL_INTERVAL_MS: 30000, normalizePollIntervalMs: value => value,
    pollIntervalMs: 0, pendingDisasterRuntime: {}, isOverridden: false,
    savedGeocoderUrl: '', savedGeocoderOverridden: false, geocoderIndex: null, hasLoadedMap: false,
    renderAllCustomFeatures: () => {}, renderSheetsModal: () => {}, updateMatchSourceMapButton: () => {},
    applySharedLayerState: () => {}, checkLocalAddresses: async () => {},
    handleSubmit: async () => {}, setStatus: () => {}, saveCustomFeatures: () => {},
    setVectorLayers: () => {}, clearThirdPartyLayer: () => {}, remoteApplyInProgress: false,
    refreshSharedMapMetadata: async () => ({ version: '2' }),
    updateSharedMapStatusLabel: () => {}, updateSharedMapAlertTimer: () => {},
    stopSharedMapPolling: () => {}, requireDriveFileId: value => value, persistSharedMapLinkInUrl: () => {},
    buildRuntimeConfigFromPreset: () => ({}), renderDisasterModePicker: () => {},
    updateGeocoderUi: () => {}, clearError: () => {},
    SHARED_MAP_POLL_INTERVAL_MS: 10000, clearTimeout: () => {}, clearInterval: () => {},
    mapChangeLog: [], sheetChangeBaselines: new Map(), updateMapChangeLogUI: () => {},
    nextVectorLayerId: () => 'vector_2'
  });
  vm.runInContext("'use strict';\n" + arraySource('ICON_OPTIONS') + '\n' + arraySource('COLOR_PALETTE') +
    '\n' + functions.map(name => functionSource(name)).join('\n'), context);
  return { context, logs, elements, run: code => vm.runInContext(code, context) };
}

/** A map-file-compatible sheet whose rows need no live Sheet or geocoder access. */
function sheet(overrides = {}) {
  return {
    id: 'sheet_1', name: 'Incidents', rawUrl: '', columnMapping: { address: 0 },
    headers: ['Location'], rows: [['34.85,-119.15']], ...overrides
  };
}

/** Remove VM prototypes for assertions on JSON data. */
function plain(value) { return JSON.parse(JSON.stringify(value)); }

test('startup disaster modes enable CHP by default and winter storm also enables Snowplow', () => {
  assert.equal(disasterModes.defaultModeId, 'winter-storm');
  const blankMap = disasterModes.modes.find(mode => mode.id === 'blank-map');
  assert.deepEqual(blankMap.preset.enabledThirdPartyLayers || [], []);
  for (const mode of disasterModes.modes.filter(mode => mode.id !== 'blank-map')) {
    assert.ok(mode.preset.enabledThirdPartyLayers.includes('CHP Incidents'));
  }
  const winterStorm = disasterModes.modes.find(mode => mode.id === 'winter-storm');
  assert.deepEqual(winterStorm.preset.enabledThirdPartyLayers, ['CHP Incidents', 'Snowplow Status']);
  assert.match(html,
    /startupModeFromUrlIsValid \|\|\r?\n\s*!hasSavedSheetsState \|\|\r?\n\s*Boolean\(savedAppState/);
});

test('PMC divisions are a built-in public My Maps third-party layer', () => {
  assert.match(html, /'PMC Divisions': createPmcDivisionsOverlay\(\)/);
  assert.match(html, /name: 'PMC Divisions'/);
  assert.match(html, /mid=1pD-XdnHO6nscNChGysQZmjGTiuw7MPI/);
  assert.match(html, /else if \(layerName === 'PMC Divisions'\)/);
  assert.match(html, /await loadPmcDivisions\(thirdPartyLayers\[layerName\]\)/);
});

test('PMC division polygons receive permanent labels from KML names', () => {
  const { context: c } = harness();
  const labels = [];
  const featureLayer = {
    bindTooltip(label, options) {
      labels.push({ label: label.textContent, options });
    }
  };
  c.addPmcDivisionLabel({
    geometry: { type: 'Polygon', coordinates: [] },
    properties: { name: '  Division Alpha  ' }
  }, featureLayer);
  c.addPmcDivisionLabel({
    geometry: { type: 'MultiPolygon', coordinates: [] },
    properties: { name: payload }
  }, featureLayer);
  c.addPmcDivisionLabel({
    geometry: { type: 'Polygon', coordinates: [] },
    properties: { name: '   ' }
  }, featureLayer);
  c.addPmcDivisionLabel({
    geometry: { type: 'LineString', coordinates: [] },
    properties: { name: 'Division Bravo' }
  }, featureLayer);
  c.addPmcDivisionLabel({
    geometry: { type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: [] }] },
    properties: { name: 'Division Charlie' }
  }, featureLayer);
  assert.deepEqual(labels.map(entry => entry.label), ['Division Alpha', payload]);
  for (const entry of labels) {
    assert.equal(entry.options.permanent, true);
    assert.equal(entry.options.direction, 'center');
    assert.equal(entry.options.className, 'pmc-division-label');
    assert.equal(entry.options.interactive, false);
  }
  assert.match(html, /\.leaflet-tooltip\.pmc-division-label \{/);
  assert.match(html, /text-shadow:/);
});

test('PMC division styling uses My Maps colors and a light fallback', () => {
  const { context: c } = harness();
  const style = c.pmcDivisionStyle({
    kmlStyle: { color: '#87CEAC', fillColor: '#87CEAC' }
  }, { color: '#1F6F78' });
  assert.deepEqual(plain(style), {
    color: '#87CEAC',
    weight: 2,
    fillColor: '#87CEAC',
    fillOpacity: 0.18
  });
  assert.deepEqual(plain(c.pmcDivisionStyle({}, { color: '#1F6F78' })), {
    color: '#1F6F78',
    weight: 2,
    fillColor: '#1F6F78',
    fillOpacity: 0.18
  });
});

test('KML parser resolves My Maps StyleMap colors to CSS feature styles', () => {
  const { context: c } = harness();
  const namespaceURI = 'http://www.opengis.net/kml/2.2';
  const element = (localName, content, attributes = {}) => ({
    localName,
    namespaceURI,
    children: Array.isArray(content) ? content : [],
    textContent: typeof content === 'string' ? content : '',
    getAttribute: key => attributes[key] ?? null
  });
  const lineStyle = element('LineStyle', [element('color', 'ffacce87')]);
  const polyStyle = element('PolyStyle', [element('color', '4dacce87')]);
  const style = element('Style', [lineStyle, polyStyle], { id: 'poly-87CEAC-1200-77-nodesc-normal' });
  const styleMap = element('StyleMap', [
    element('Pair', [
      element('key', 'normal'),
      element('styleUrl', '#poly-87CEAC-1200-77-nodesc-normal')
    ]),
    element('Pair', [
      element('key', 'highlight'),
      element('styleUrl', '#poly-87CEAC-1200-77-nodesc-highlight')
    ])
  ], { id: 'poly-87CEAC-1200-77-nodesc' });
  const boundary = element('outerBoundaryIs', [
    element('LinearRing', [element('coordinates', '0,0 2,0 2,2 0,0')])
  ]);
  const placemark = element('Placemark', [
    element('name', 'Division Alpha'),
    element('styleUrl', '#poly-87CEAC-1200-77-nodesc'),
    element('Polygon', [boundary])
  ]);
  const root = element('kml', []);
  root.getElementsByTagNameNS = (_namespace, name) => {
    if (name === 'Placemark') return [placemark];
    if (name === 'Style') return [style];
    if (name === 'StyleMap') return [styleMap];
    return [];
  };
  c.DOMParser = class { parseFromString() { return { documentElement: root, doctype: null, getElementsByTagNameNS: () => [] }; } };

  const data = c.parseKmlGeoJson('<kml/>');
  assert.deepEqual(plain(data.features[0].kmlStyle), {
    color: '#87CEAC',
    fillColor: '#87CEAC'
  });
});

test('PMC divisions load public KML and reload after shared state disables them', async () => {
  const { context: c } = harness();
  vm.runInContext([
    'createPmcDivisionsOverlay', 'resetPmcDivisions', 'clearThirdPartyLayer',
    'loadThirdPartyLayer', 'applySharedLayerState'
  ].map(name => functionSource(name)).join('\n'), c);
  const layer = {
    data: [],
    addData(data) { this.data.push(...data.features); },
    clearLayers() { this.data = []; }
  };
  c.L.geoJSON = () => layer;
  const config = c.createPmcDivisionsOverlay();
  c.thirdPartyLayers = { 'PMC Divisions': config };
  const activeLayers = new Set();
  c.map = {
    hasLayer: value => activeLayers.has(value),
    addLayer: value => activeLayers.add(value),
    removeLayer: value => activeLayers.delete(value)
  };
  c.canEnableThirdPartyLayer = () => true;
  const statuses = [];
  c.setStatus = message => statuses.push(message);
  const requests = [];
  c.fetch = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }));
  c.parseKmlGeoJson = text => ({ type: 'FeatureCollection', features: [{ name: text }] });
  const loads = [];
  const loadLayer = c.loadThirdPartyLayer;
  c.loadThirdPartyLayer = name => { loads.push(loadLayer(name)); };
  const enable = () => c.applySharedLayerState('', ['PMC Divisions']);
  const disable = () => c.applySharedLayerState('', []);
  const respond = (index, text) => requests[index].resolve({ ok: true, text: async () => text });

  enable();
  assert.equal(requests[0].url, 'https://www.google.com/maps/d/kml?mid=1pD-XdnHO6nscNChGysQZmjGTiuw7MPI&forcekml=1');
  assert.equal(requests[0].options.credentials, 'omit');
  respond(0, 'first');
  await loads[0];
  assert.deepEqual(layer.data, [{ name: 'first' }]);
  assert.equal(config.entry.loaded, true);
  assert.equal(statuses.at(-1), 'PMC Divisions loaded.');
  await c.loadPmcDivisions(config);
  assert.equal(requests.length, 1);

  disable();
  assert.equal(config.entry.loaded, false);
  assert.deepEqual(layer.data, []);
  enable();
  assert.equal(requests.length, 2);
  disable();
  enable();
  assert.equal(requests.length, 3);
  respond(1, 'stale');
  await loads[1];
  assert.deepEqual(layer.data, []);
  assert.equal(config.entry.loaded, false);
  assert.equal(statuses.at(-1), 'Loading PMC Divisions…');
  respond(2, 'current');
  await loads[2];
  assert.deepEqual(layer.data, [{ name: 'current' }]);
  assert.equal(config.entry.loaded, true);
  assert.equal(statuses.at(-1), 'PMC Divisions loaded.');

  disable();
  enable();
  disable();
  enable();
  respond(4, 'newest');
  await loads[4];
  c.setStatus('Another layer is loading.');
  respond(3, 'late');
  await loads[3];
  assert.deepEqual(layer.data, [{ name: 'newest' }]);
  assert.equal(statuses.at(-1), 'Another layer is loading.');

  disable();
  enable();
  disable();
  c.setStatus('Another layer is loading.');
  requests[5].reject(new Error('stale failure'));
  await loads[5];
  assert.equal(statuses.at(-1), 'Another layer is loading.');
});

test('PMC divisions legend follows asynchronous overlay loads and ignores stale responses', async () => {
  const { context: c, elements } = harness();
  vm.runInContext([
    'createPmcDivisionsOverlay', 'resetPmcDivisions', 'clearThirdPartyLayer', 'loadThirdPartyLayer'
  ].map(name => functionSource(name)).join('\n'), c);
  const layer = {
    data: [],
    addData(data) { this.data.push(...data.features); },
    clearLayers() { this.data = []; }
  };
  c.L.geoJSON = () => layer;
  const config = c.createPmcDivisionsOverlay();
  c.thirdPartyLayers = { 'PMC Divisions': config };
  const activeLayers = new Set();
  const handlers = {};
  c.map = {
    on: (event, handler) => { handlers[event] = handler; },
    hasLayer: value => activeLayers.has(value),
    addLayer(value) { activeLayers.add(value); handlers.overlayadd({ layer: value }); },
    removeLayer(value) { activeLayers.delete(value); handlers.overlayremove({ layer: value }); }
  };
  c.decorateThirdPartyLayerControl = () => {};
  c.persistAppState = () => {};
  c.canEnableThirdPartyLayer = () => true;
  c.setStatus = () => {};
  const requests = [];
  c.fetchVectorLayerGeoJson = () => new Promise(resolve => requests.push(resolve));
  const loads = [];
  const loadLayer = c.loadThirdPartyLayer;
  c.loadThirdPartyLayer = name => { loads.push(loadLayer(name)); };
  for (const event of ['overlayadd', 'overlayremove']) {
    const handler = html.match(new RegExp(`^  map\\.on\\('${event}', function \\(e\\) \\{[^]*?^  \\}\\);`, 'm'));
    assert.ok(handler, `Missing ${event} handler`);
    vm.runInContext(handler[0], c);
  }
  const legend = () => elements.get('map-legend-box').innerHTML;
  const response = (name, color) => ({
    type: 'FeatureCollection',
    features: [{ properties: { name }, kmlStyle: { color } }]
  });

  c.map.addLayer(layer);
  assert.match(legend(), /PMC division boundary/);
  requests[0](response('Division Alpha', '#123456'));
  await loads[0];
  assert.doesNotMatch(legend(), /PMC division boundary/);
  assert.match(legend(), /background-color: #123456;.*Division Alpha/);

  c.map.removeLayer(layer);
  c.map.addLayer(layer);
  c.map.removeLayer(layer);
  assert.doesNotMatch(legend(), /PMC Divisions/);
  requests[1](response('Disabled response', '#111111'));
  await loads[1];
  assert.doesNotMatch(legend(), /PMC Divisions|Disabled response/);

  c.map.addLayer(layer);
  c.map.removeLayer(layer);
  c.map.addLayer(layer);
  requests[3](response('Current division', '#abcdef'));
  await loads[3];
  assert.match(legend(), /background-color: #ABCDEF;.*Current division/);
  const currentLegend = legend();
  requests[2](response('Stale division', '#222222'));
  await loads[2];
  assert.equal(legend(), currentLegend);
  assert.equal(layer.data[0].properties.name, 'Current division');
});

test('switching preset runtime layers reloads previously cleared PMC divisions', async () => {
  const { context: c } = harness();
  vm.runInContext([
    'createPmcDivisionsOverlay', 'resetPmcDivisions', 'clearThirdPartyLayer',
    'loadThirdPartyLayer', 'applyDisasterRuntimeConfig'
  ].map(name => functionSource(name)).join('\n'), c);
  const layer = {
    data: [],
    addData(data) { this.data.push(...data.features); },
    clearLayers() { this.data = []; }
  };
  c.L.geoJSON = () => layer;
  const config = c.createPmcDivisionsOverlay();
  c.thirdPartyLayers = { 'PMC Divisions': config };
  const activeLayers = new Set();
  c.map = {
    hasLayer: value => activeLayers.has(value),
    addLayer: value => activeLayers.add(value),
    removeLayer: value => activeLayers.delete(value)
  };
  c.canEnableThirdPartyLayer = () => true;
  c.updateLegend = () => {};
  c.updateMapAlerts = () => {};
  const requests = [];
  c.fetchVectorLayerGeoJson = () => new Promise(resolve => requests.push(resolve));
  const loads = [];
  const loadLayer = c.loadThirdPartyLayer;
  c.loadThirdPartyLayer = name => { loads.push(loadLayer(name)); };
  const preset = enabledThirdPartyLayers => c.applyDisasterRuntimeConfig({ enabledThirdPartyLayers });

  preset(['PMC Divisions']);
  requests[0]({ type: 'FeatureCollection', features: [{ name: 'first' }] });
  await loads[0];
  assert.equal(config.entry.loaded, true);
  assert.deepEqual(layer.data, [{ name: 'first' }]);

  preset([]);
  assert.equal(config.entry.loaded, false);
  assert.deepEqual(layer.data, []);
  preset(['PMC Divisions']);
  assert.equal(requests.length, 2);
  requests[1]({ type: 'FeatureCollection', features: [{ name: 'reloaded' }] });
  await loads[1];
  assert.deepEqual(layer.data, [{ name: 'reloaded' }]);

  c.canEnableThirdPartyLayer = () => false;
  preset(['PMC Divisions']);
  assert.equal(config.entry.loaded, false);
  assert.equal(activeLayers.has(layer), false);
  assert.deepEqual(layer.data, []);
});

test('import validator rejects malicious sheet colors and icons before rendering', () => {
  const { context: c, run, logs } = harness();
  for (const value of invalidValues) {
    const result = c.validateImportedSheet(sheet({ color: value, icon: { fa: value } }), 0);
    assert.equal(result.color, run('COLOR_PALETTE[0]'));
    assert.equal(result.icon.fa, run('ICON_OPTIONS[0].fa'));
  }
  assert.deepEqual([...c.mapStyleWarnings], ['sheets[0].icon', 'sheets[0].color']);
  assert.equal(logs.length, 2, 'same field is reported once per load');
  assert.ok(logs.every(log => !log.includes('<') && !log.includes('onerror')));
});

test('normalizers preserve valid full-library icons, canonical colors and omitted defaults', () => {
  const { context: c } = harness();
  c.validateImportedSheet(sheet(), 0);
  assert.equal(c.mapStyleWarnings.size, 0);
  for (const fa of ['fa-solid fa-house-crack', 'fa-regular fa-map', 'fa-brands fa-github']) {
    const input = { fa: `  ${fa.replace(' ', '\t')}  `, label: 'Custom <label>' };
    const result = c.validateImportedSheet(sheet({ icon: input, color: ' abc ' }), 0);
    assert.deepEqual(plain(result.icon), { fa, label: input.label });
    assert.notEqual(result.icon, input);
    assert.equal(result.color, '#AABBCC');
  }
  assert.equal(c.mapStyleWarnings.size, 0);
  assert.equal(c.normalizeStyleIcon({ fa: 'fa-solid fa-fire', label: {} },
    { fa: 'fa-solid fa-star', label: 'Star' }, 'icon').label, 'Fire');
  assert.ok(c.mapStyleWarnings.has('icon.label'));
});

test('category styles and all custom feature geometry types normalize malicious styles', () => {
  const { context: c } = harness();
  const result = c.validateImportedSheet(sheet({
    closedColor: payload,
    categoryOptions: [{ value: 'A', icon: { fa: iconPayload }, color: payload,
      colorMappingBaseColor: payload, colorMappings: [{ value: 'B', color: payload }] }]
  }), 0);
  assert.equal(result.closedColor, '#7F8C8D');
  assert.equal(result.categoryOptions[0].colorMappings.length, 0);
  assert.match(result.categoryOptions[0].icon.fa, /^fa-solid fa-[a-z-]+$/);
  for (const type of ['point', 'line', 'polygon']) {
    const coordinates = type === 'point' ? [34.85, -119.15] :
      [[34.85, -119.15], [34.86, -119.16], [34.84, -119.14]];
    const features = c.normalizeImportedCustomFeatures([{ type, coordinates, color: payload, icon: { fa: iconPayload } }]);
    assert.equal(features[0].color, '#2C7BB6');
    assert.equal(features[0].icon.fa, 'fa-solid fa-location-dot');
  }
  assert.ok(c.mapStyleWarnings.has('customFeatures[0].icon'));
  assert.ok(c.mapStyleWarnings.has('sheets[0].categoryOptions[0].colorMappings[0].color'));
});

test('saved sheets and presets use the same style rules', () => {
  const { context: c, run } = harness();
  c.savedAppState = { sheets: [sheet({ icon: { fa: iconPayload }, color: payload,
    categoryOptions: [{ value: 'A', icon: { fa: iconPayload } }] })] };
  const start = html.indexOf('  if (hasSavedSheetsState) {');
  assert.notEqual(start, -1);
  const rest = html.slice(start);
  const end = rest.match(/^  }\r?$/m);
  assert.ok(end);
  c.hasSavedSheetsState = true;
  run(rest.slice(0, end.index + end[0].length));
  assert.equal(c.sheets[0].icon.fa, 'fa-solid fa-bell-concierge');
  assert.equal(c.sheets[0].categoryOptions[0].icon.fa, 'fa-solid fa-bell-concierge');
  assert.equal(c.sheets[0].color, '#e74c3c');
  const preset = c.normalizePresetSheet(c.savedAppState.sheets[0], 0);
  assert.match(preset.icon.fa, /^fa-solid fa-[a-z-]+$/);
  assert.ok(c.mapStyleWarnings.has('sheets[0].color'));
  c.mapStyleWarnings.clear();
  const modes = c.normalizeDisasterModesData(JSON.parse(readFileSync(
    new URL('../assets/disaster-modes.json', import.meta.url), 'utf8')));
  assert.ok(modes.modes.every(mode => mode.styleWarnings.length === 0));
  assert.equal(c.mapStyleWarnings.size, 0);
});

test('picker supports shorthand but never returns malformed classes or permits invalid confirmation', () => {
  assert.match(html.match(/<input\b[^>]*id="fa-custom-class-input"[^>]*>/)[0],
    /aria-describedby="fa-custom-class-error"/);
  const { context: c } = harness();
  for (const value of [...invalidValues, 'fa-solid fa-fire fa-spin', 'fa-solid fa_bad', 'fa-evil fa-fire']) {
    assert.equal(c.normalizeFaClass(value, 'fa-solid'), null);
  }
  for (const value of ['fire', 'fa-fire', 'fa-solid fire', 'fa-solid fa-fire']) {
    assert.equal(c.normalizeFaClass(value, 'fa-solid'), 'fa-solid fa-fire');
  }
  let confirmed = false;
  c.faPickerCallback = () => { confirmed = true; };
  c.faPickerCurrentSelected = { fa: 'fa-solid fa-fire', label: 'Fire' };
  c.faCustomInput.value = iconPayload;
  c.confirmIconSelection();
  assert.equal(confirmed, false);
  assert.equal(c.faPickerSubmit.disabled, true);
  assert.ok(c.faCustomError.textContent);
  c.selectIconTile('fire', 'fa-solid fa-fire', null);
  c.confirmIconSelection();
  assert.equal(confirmed, true);
  assert.equal(c.faCustomError.textContent, '');
});

test('incident handling states have distinct marker treatments and safe fallbacks', () => {
  const { context: c } = harness();
  const deployed = c.buildDivIcon(true, 'fa-solid fa-fire', '#27ae60', '#7f8c8d', 'Deployed').html;
  const inProgress = c.buildDivIcon(true, 'fa-solid fa-fire', '#f39c12', '#7f8c8d', 'In Progress').html;
  const complete = c.buildDivIcon(true, 'fa-solid fa-fire', '#27ae60', '#7f8c8d', 'Complete').html;
  const unhandled = c.buildDivIcon(true, 'fa-solid fa-fire', '#2980b9', '#7f8c8d', 'Unlisted Status').html;
  assert.match(deployed, /incident-marker-icon deployed/);
  assert.match(deployed, /--marker-color: #27AE60/i);
  assert.match(inProgress, /incident-marker-icon in-progress/);
  assert.match(complete, /incident-marker-icon closed/);
  assert.match(complete, /background-color: #7f8c8d/i);
  assert.match(unhandled, /incident-marker-icon"/);
  assert.doesNotMatch(unhandled, /deployed|in-progress|closed/);
});

test('HTML sinks escape unnormalized attributes independently of the import validator', () => {
  const { context: c, elements } = harness();
  const unsafe = { ...c.validateImportedSheet(sheet(), 0), color: payload,
    closedColor: payload, icon: { fa: iconPayload }, categoryEnabled: true,
    categoryOptions: [{ value: 'A', color: payload, icon: { fa: iconPayload } }] };
  c.sheets = [unsafe];
  const card = c.renderSheetCard(unsafe).innerHTML;
  const marker = c.buildDivIcon(true, iconPayload, payload).html;
  const popup = c.popupHtml({ address: 'A', fields: [{ name: payload, value: payload }],
    isOpen: true }, unsafe);
  c.updateLegend();
  const legend = elements.get('map-legend-box').innerHTML;
  const picker = new Element();
  c.buildIconPicker(picker, unsafe.icon, () => {}, payload, { disabled: true });
  for (const output of [card, marker, popup, legend, picker.children[0].children[0].innerHTML]) {
    assert.ok(!output.includes('<img'), output);
    assert.ok(!output.includes('" onmouseover="'), output);
  }
  assert.ok(card.includes('&quot; onmouseover=&quot;'));
  assert.ok(!marker.includes('background-color: red'));
  assert.equal(c.escHtml(`'"<>&`), '&#39;&quot;&lt;&gt;&amp;');
});

test('a read-only sheet card keeps the shortcut available without enabling URL edits', () => {
  const { context: c } = harness();
  const configured = c.validateImportedSheet(sheet({
    rawUrl: 'https://docs.google.com/spreadsheets/d/example/edit#gid=42'
  }), 0);
  const card = new Element();
  const input = new Element();
  const link = new Element();
  input.value = configured.rawUrl;
  card.querySelector = selector => {
    if (selector === '.sheet-url-input') return input;
    if (selector === '.sheet-open-link') return link;
    return new Element();
  };
  c.document.createElement = () => card;
  c.sheets = [configured];
  c.renderSheetCard(configured);
  assert.equal(input.disabled, true);
  assert.equal(link.href, 'https://docs.google.com/spreadsheets/d/example/edit?gid=42');
});

test('only Google Sheets-backed layer headings link out, including on read-only maps', () => {
  const { context: c, elements } = harness();
  const googleSheet = c.validateImportedSheet(sheet({
    name: 'Roads & "Traffic"',
    rawUrl: 'https://docs.google.com/spreadsheets/d/example/export?format=csv&resourcekey=abc#gid=42',
    categoryEnabled: true,
    categoryOptions: [{ value: 'Obstruction' }]
  }), 0);
  const csvSheet = c.validateImportedSheet(sheet({
    id: 'sheet_2', name: 'Other CSV', rawUrl: 'https://example.test/data.csv'
  }), 1);
  c.sheets = [googleSheet, csvSheet];
  c.vectorLayers = [{ id: 'vector_1', name: 'Vector layer', color: '#123456' }];
  c.thirdPartyLayers = {
    Weather: { activated: true, color: '#123456' },
    Drains: {
      id: 'drains', activated: true, color: '#7f8c8d',
      sheetUrl: 'https://docs.google.com/spreadsheets/d/drainstest/edit?gid=0',
      legendItems: [{ label: 'Free Flowing', color: '#11734b' }]
    }
  };
  c.map.hasLayer = () => true;
  c.updateLegend();

  const legend = elements.get('map-legend-box').innerHTML;
  assert.match(legend, /data-sheet-id="sheet_1" checked disabled/);
  assert.match(legend, /data-category-value="Obstruction"/);
  assert.match(legend, />Other CSV<\/span>/);
  assert.match(legend, />Vector layer<\/span>/);
  assert.match(legend, />Weather<\/span>/);
  const links = [...legend.matchAll(/<a\b[^>]*>/g)].map(([link]) => link);
  assert.equal(links.length, 2);
  assert.match(legend, /<span class="legend-sheet-name">Roads &amp; &quot;Traffic&quot;<\/span>\s*<a\b/);
  assert.match(links[0], /href="https:\/\/docs\.google\.com\/spreadsheets\/d\/example\/edit\?gid=42&amp;resourcekey=abc"/);
  assert.match(links[0], /target="_blank" rel="noopener noreferrer"/);
  assert.match(links[0], /aria-label="Open Roads &amp; &quot;Traffic&quot; in Google Sheets \(new tab\)"/);
  assert.match(legend, /<span class="legend-sheet-name">Drains<\/span>\s*<a\b/);
  assert.match(links[1], /href="https:\/\/docs\.google\.com\/spreadsheets\/d\/drainstest\/edit\?gid=0"/);
  assert.match(links[1], /target="_blank" rel="noopener noreferrer"/);
  assert.match(legend, /background-color: #11734b[^>]*><\/span><span>Free Flowing<\/span>/i);
});

test('vector configs, custom feature lists and severity labels remain safe data', () => {
  const { context: c } = harness();
  const vector = c.normalizeVectorLayerConfigs([{ url: 'https://example.test/layer.geojson',
    name: payload, color: payload }])[0];
  assert.equal(vector.color, '#e74c3c');
  assert.ok(c.mapStyleWarnings.has('vectorLayers[0].color'));
  assert.ok(!c.vectorFeaturePopupHtml(payload, { properties: { [payload]: payload } }).includes('<img'));
  c.customFeatures = [{ id: 'custom_1', type: 'point', color: payload, icon: { fa: iconPayload }, label: payload }];
  c.renderCustomFeatureList();
  assert.ok(!c.customFeatureList.children[0].innerHTML.includes('<img'));
  const container = new Element();
  c.renderSeverityGradient(container, { severityEnabled: true, color: '#ABCDEF',
    severityLevels: [{ value: payload, position: 0.5 }] }, null, { disabled: true });
  assert.equal(container.children[0].children[1].children[0].value, payload);
});

test('public .kml URLs round-trip as vector settings without embedding fetched data', () => {
  const { context: c } = harness();
  const url = 'https://example.test/closures.KML?rev=2#source';
  const settings = { id: 'vector_2', name: 'Closures', url, sourceType: 'kml',
    color: '#123456', visible: false };
  c.vectorLayers = [{ ...settings, layer: {}, featureCount: 3 }];
  const saved = plain(c.serializeVectorLayers());
  assert.deepEqual(saved, [settings]);
  assert.deepEqual(plain(c.normalizeVectorLayerConfigs(saved)), [settings]);
  assert.equal(c.detectDataSourceUrl('https://example.test/layer?filename=closures.kml').kind, 'geojson');
});

test('My Maps links canonicalize and round-trip without account or view parameters', () => {
  const { context: c } = harness();
  const url = 'https://www.google.com/maps/d/viewer?mid=map_123-abc';
  const sourceType = 'google-mymaps';
  for (const path of ['viewer', 'u/0/edit', 'embed', 'kml']) {
    const link = `https://www.google.com/maps/d/${path}?usp=sharing&mid=map_123-abc&lid=ignored#view`;
    assert.deepEqual(plain(c.detectDataSourceUrl(link)), { kind: sourceType, url });
  }
  for (const query of ['', '?mid=x%26forcekml%3D0', '?mid=a&mid=b']) {
    assert.throws(() => c.detectDataSourceUrl(`https://www.google.com/maps/d/viewer${query}`), /valid map ID/);
  }
  assert.notEqual(c.detectDataSourceUrl('https://www.google.com.example/maps/d/viewer?mid=map_123-abc').kind, sourceType);
  const settings = { id: 'vector_2', name: 'My Map', url, sourceType, color: '#123456', visible: false };
  c.vectorLayers = [{ ...settings, layer: {}, featureCount: 3 }];
  assert.deepEqual(plain(c.normalizeVectorLayerConfigs(c.serializeVectorLayers())), [settings]);
});

test('KML fetch converts Placemark geometry, ignores linked layers, and keeps popup text inert', async () => {
  const { context: c } = harness();
  const namespaceURI = 'http://www.opengis.net/kml/2.2';
  const element = (localName, content, name = null) => ({
    localName, namespaceURI,
    children: Array.isArray(content) ? content : [],
    textContent: typeof content === 'string' ? content : '',
    getAttribute: key => key === 'name' ? name : null
  });
  const point = element('Point', [element('coordinates', '-119.15,34.85,50')]);
  const line = element('LineString', [element('coordinates', '-119.15,34.85 -119.14,34.86')]);
  const boundary = (name, coordinates) => element(name, [
    element('LinearRing', [element('coordinates', coordinates)])
  ]);
  const polygon = element('Polygon', [
    boundary('outerBoundaryIs', '0,0 2,0 2,2 0,0'),
    boundary('innerBoundaryIs', '1,0.5 1.5,0.5 1.5,1 1,0.5')
  ]);
  const placemark = element('Placemark', [
    element('name', 'Closures'), element('description', payload),
    element('ExtendedData', [
      element('Data', [element('value', 'Column named name')], 'name'),
      element('Data', [element('value', ''), element('displayName', payload)], 'unused'),
      element('SchemaData', [element('SimpleData', payload, 'name')]),
      ...Array.from({ length: 25 }, (_, index) => element('Data', [element('value', String(index))], `Field ${index}`))
    ]),
    element('MultiGeometry', [point, element('MultiGeometry', [line, polygon])])
  ]);
  const root = element('kml', []);
  root.getElementsByTagNameNS = () => [
    placemark,
    element('Placemark', [element('name', ''), element('description', '  '), point]),
    element('Placemark', [point])
  ];
  const document = { documentElement: root, getElementsByTagNameNS: () => [] };
  c.DOMParser = class { parseFromString() { return document; } };
  const url = 'https://example.test/closures.kml';
  const requests = [];
  c.fetch = async (request, options) => {
    requests.push(request);
    assert.equal(options.headers, undefined);
    assert.equal(options.credentials, request === url ? undefined : 'omit');
    return { ok: true, text: async () => '<kml/>' };
  };
  const data = await c.fetchVectorLayerGeoJson({ url, sourceType: 'kml' });
  assert.deepEqual(requests, [url]);
  const [feature, blankFields, missingFields] = plain(data.features);
  assert.deepEqual(feature.geometry, { type: 'GeometryCollection', geometries: [
    { type: 'Point', coordinates: [-119.15, 34.85] },
    { type: 'LineString', coordinates: [[-119.15, 34.85], [-119.14, 34.86]] },
    { type: 'Polygon', coordinates: [
      [[0, 0], [2, 0], [2, 2], [0, 0]], [[1, 0.5], [1.5, 0.5], [1.5, 1], [1, 0.5]]
    ] }
  ] });
  assert.equal(feature.properties.description, payload);
  assert.deepEqual(feature.kmlFields.slice(0, 3), [
    ['name', 'Column named name'], [payload, ''], ['name', payload]
  ]);
  const popup = c.vectorFeaturePopupHtml('Closures', feature, true);
  assert.match(popup, /tabindex="0" role="region" aria-label="Feature details"/);
  assert.match(popup, /Column named name/);
  assert.match(popup, /Field 24:<\/strong> <span>24<\/span>/);
  assert.match(popup, /<\/strong> <span><\/span>/);
  assert.ok(!popup.includes('<img'));
  const blankPopup = c.vectorFeaturePopupHtml('Closures', blankFields, true);
  assert.match(blankPopup, /<strong>name:<\/strong> <span><\/span>/);
  assert.match(blankPopup, /<strong>description:<\/strong> <span> {2}<\/span>/);
  assert.doesNotMatch(c.vectorFeaturePopupHtml('Closures', missingFields, true), /<strong>(?:name|description):/);
  const unrelatedPopup = c.vectorFeaturePopupHtml('Other source', {
    properties: { ...blankFields.properties, ...Object.fromEntries(feature.kmlFields.slice(3)) },
    kmlFields: feature.kmlFields
  });
  assert.doesNotMatch(unrelatedPopup, /Field 24|<strong>(?:name|description):/);

  const myMaps = c.detectDataSourceUrl('https://www.google.com/maps/d/edit?mid=map_123-abc&lid=ignored');
  const entry = { url: myMaps.url, sourceType: myMaps.kind };
  assert.deepEqual(plain(await c.fetchVectorLayerGeoJson(entry)), plain(data));
  assert.equal(requests.at(-1), 'https://www.google.com/maps/d/kml?mid=map_123-abc&forcekml=1');
  c.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(c.fetchVectorLayerGeoJson(entry), /My Maps.*hosted \.kml/);
  c.fetch = async () => ({ ok: false, status: 403 });
  await assert.rejects(c.fetchVectorLayerGeoJson(entry), /403.*hosted \.kml/);

  point.children[0].textContent = ',34.85';
  assert.throws(() => c.parseKmlGeoJson(''), /invalid coordinates/);
  root.getElementsByTagNameNS = () => [placemark];
  placemark.children = [element('Model', [element('href', 'https://example.test/model')])];
  assert.throws(() => c.parseKmlGeoJson(''), /no supported points, lines, or polygons/);
  document.getElementsByTagNameNS = () => [element('parsererror', '')];
  assert.throws(() => c.parseKmlGeoJson(''), /valid KML document/);
});

test('file and shared loads sanitize before effects; warnings survive silent polling and clear on clean load', async () => {
  const { context: c } = harness();
  const bad = { format: 'pmc-cert-map', version: 2,
    sheets: [sheet({ color: payload, icon: { fa: iconPayload } })] };
  let writes = 0;
  c.saveCustomFeatures = () => { if (!c.remoteApplyInProgress) writes++; };
  await c.importMapSnapshot({ text: async () => JSON.stringify(bad) });
  assert.equal(c.sheets[0].color, '#e74c3c');
  assert.equal(c.mapStyleWarnings.size, 2);
  c.sharedMapState = { fileId: 'mock-file', lastVersion: '1' };
  c.driveFetchJson = async () => bad;
  writes = 0;
  c.mapChangeLog.push({ text: 'An observed change' });
  await c.pullSharedMapFromDrive({ silent: true });
  assert.equal(c.mapChangeLog.length, 1, 'syncing the same shared map does not erase session history');
  assert.equal(writes, 0);
  assert.equal(c.remoteApplyInProgress, false);
  assert.match(c.document.getElementById('map-information-warning').textContent, /Invalid map styles/);
  let scheduled;
  c.setTimeout = callback => { scheduled = callback; return 1; };
  c.driveFetchMetadata = async () => ({ version: '3' });
  await c.connectSharedMapFile('mock-file', { loadNow: true });
  assert.equal(c.mapChangeLog.length, 0, 'explicitly opening a shared map starts a new log');
  assert.equal(writes, 0, 'initial shared connection does not write normalized data back');
  await scheduled();
  assert.equal(writes, 0);
  assert.match(c.document.getElementById('map-information-warning').textContent, /Invalid map styles/);
  assert.equal(c.sharedMapState.lastVersion, '3');
  const exported = c.mapSnapshot();
  assert.equal(exported.styleWarnings, undefined);
  for (const version of [1, 2]) {
    await c.applyMapSnapshot({ ...exported, version }, { remote: true, skipSharedWrite: true });
    assert.equal(c.mapStyleWarnings.size, 0);
    assert.doesNotMatch(c.document.getElementById('map-information-warning').textContent, /Invalid map styles/);
    assert.equal(c.sheets[0].icon.fa, 'fa-solid fa-bell-concierge');
  }
  await assert.rejects(c.applyMapSnapshot({ ...bad, version: 99 }), /Unsupported map file version/);
});

test('bundled preset sheets default to sheet colors and can restore their custom styles', () => {
  const { context: c } = harness();
  c.disasterModes = c.normalizeDisasterModesData(disasterModes);
  for (const mode of disasterModes.modes) {
    c.applyDisasterModeSelection(mode.id);
    assert.equal(c.sheets.length, mode.preset.sheets.length, mode.id);
    for (const [index, sheet] of c.sheets.entries()) {
      const preset = mode.preset.sheets[index];
      const label = `${mode.id}: ${preset.name}`;
      assert.equal(sheet.categorySource, 'sheet', label);
      assert.equal(sheet.categoryOptions.length, 0, label);
      c.setSheetCategorySource(sheet, 'custom');
      assert.deepEqual(
        Array.from(sheet.categoryOptions, ({ value, color }) => [value, color.toLowerCase()]),
        preset.categoryOptions.map(({ value, color }) => [value, color.toLowerCase()]),
        label
      );
    }
  }
});

test('preset warnings are scoped to selection, retained through normalization, and replaced on clean selection', () => {
  const { context: c } = harness();
  c.disasterModes = c.normalizeDisasterModesData({ modes: [
    { id: 'bad', label: 'Bad', preset: { sheets: [sheet({ color: payload })] } },
    { id: 'clean', label: 'Clean', preset: { sheets: [sheet({ color: '#abc' })] } }
  ] });
  assert.equal(c.mapStyleWarnings.size, 0, 'unselected preset does not affect current map');
  c.applyDisasterModeSelection('bad');
  assert.match(c.document.getElementById('map-information-warning').textContent, /Invalid map styles/);
  c.applyDisasterModeSelection('clean');
  assert.equal(c.mapStyleWarnings.size, 0);
  assert.equal(c.sheets[0].color, '#AABBCC');
});

test('sheets edited through Manage Sheets export as valid presets that round-trip unchanged', () => {
  const { context: c } = harness();
  const exportMode = mode => ({
    ...mode,
    preset: { ...mode.preset, sheets: plain(mode.preset.sheets.map((value, index) =>
      c.exportPresetSheet(c.normalizePresetSheet(value, index)))) }
  });
  const exported = { ...disasterModes, modes: disasterModes.modes.map(exportMode) };
  assert.doesNotThrow(() => validateCatalog(exported, disasterModes));
  assert.deepEqual({ ...exported, modes: exported.modes.map(exportMode) }, exported);
  for (const [modeIndex, mode] of disasterModes.modes.entries()) {
    for (const [index, original] of mode.preset.sheets.entries()) {
      const result = exported.modes[modeIndex].preset.sheets[index];
      assert.deepEqual(result.columnHeaders, original.columnHeaders, original.name);
      assert.deepEqual(result.categoryOptions.map(option => option.value),
        original.categoryOptions.map(option => option.value), original.name);
    }
  }

  const edited = c.normalizePresetSheet({ name: 'Incidents', columnHeaders: { address: 'Location', label: 'Description' } }, 0);
  edited.headers = ['Notes', 'Location', 'Status'];
  edited.columnMapping = { address: 1, status: 2, label: null, category: null, severity: null };
  assert.deepEqual(plain(c.exportPresetSheet(edited).columnHeaders), { address: 'Location', status: 'Status', label: null });
});

test('exported presets keep None columns, omit runtime IDs, and find color-mapping columns by name', () => {
  const { context: c } = harness();
  const edited = c.normalizePresetSheet({ name: 'Incidents', categoryEnabled: true, categoryOptions: [{ value: 'Fire' }] }, 0);
  edited.headers = ['Location', 'Status', 'Notes', 'Type', 'Crew'];
  edited.columnMapping = { address: 0, status: null, label: null, category: 3, severity: null };
  edited.categoryOptions[0].colorMappingColumn = 4;
  const exported = plain(c.exportPresetSheet(edited));
  assert.equal(exported.id, undefined);
  assert.deepEqual(exported.columnHeaders, { address: 'Location', status: null, label: null, category: 'Type' });
  assert.equal(exported.categoryOptions[0].colorMappingColumnHeader, 'Crew');
  assert.doesNotThrow(() => validateCatalog({ ...disasterModes, modes: disasterModes.modes.map(mode => ({
    ...mode, preset: { ...mode.preset, sheets: [exported] }
  })) }, disasterModes));

  const loaded = c.normalizePresetSheet(exported, 0);
  assert.equal(loaded.columnMapping.status, null);
  assert.equal(loaded.columnMapping.label, null);
  c.resolveSheetColumnMapping(loaded, ['Crew', 'Type', 'Status', 'Notes', 'Location']);
  assert.deepEqual(plain(loaded.columnMapping), { address: 4, status: null, label: null, category: 1, severity: null });
  assert.equal(loaded.categoryOptions[0].colorMappingColumn, 0);
  c.resolveSheetColumnMapping(loaded, ['Location', 'Type']);
  assert.equal(loaded.categoryOptions[0].colorMappingColumn, null, 'a missing mapping column is not guessed');
});

test('preset headers resolve configured columns immediately and preserve disabled columns on reorder', () => {
  const { context: c } = harness();
  const preset = {
    name: 'Incidents',
    headers: ['Notes', 'Type', 'Location', 'Crew', 'Status'],
    columnHeaders: { address: 'Location', status: null, label: 'Notes', category: 'Type', severity: null },
    categoryOptions: [{ value: 'Fire', colorMappingColumnHeader: 'Crew' }]
  };
  const loaded = c.normalizePresetSheet(preset, 0);
  assert.deepEqual(plain(loaded.columnMapping), { address: 2, status: null, label: 0, category: 1, severity: null });
  assert.equal(loaded.categoryOptions[0].colorMappingColumn, 3);

  c.resolveSheetColumnMapping(loaded, ['Status', 'Location', 'Crew', 'Notes', 'Type']);
  assert.deepEqual(plain(loaded.columnMapping), { address: 1, status: null, label: 3, category: 4, severity: null });
  assert.equal(loaded.categoryOptions[0].colorMappingColumn, 2);

  const withoutHeaders = c.normalizePresetSheet({ name: 'Legacy', columnHeaders: { status: null } }, 0);
  assert.equal(withoutHeaders.headers, null);
  assert.deepEqual(plain(withoutHeaders.columnMapping), { address: 0, status: null, label: 2, category: null, severity: null });
});