import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = [
  'createDrainsOverlay', 'escHtml', 'parseGoogleSheetDetails', 'normalizeHexColor',
  'getAlternateCsvUrl', 'parseCsv',
  'normaliseStreet', 'levenshtein', 'buildGeocoderIndex', 'parseAddress', 'geocodeStreet',
  'fetchPublicSheetChipColors', 'parseGoogleSheetsBootstrap', 'parseGoogleSheetsChipPalette',
  'parseGoogleSheetsColumnChipPalette'
].map(name => html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'))[0]);
declarations.unshift(html.match(/^  const STREET_ABBREVS = \{[^]*?^  \};/m)[0]);
const point = (coordinates, properties = {}) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties
});
const collection = (...features) => ({ type: 'FeatureCollection', features });
const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * Build a public Sheets editor response for the given zero-based Status column.
 * @returns {string} HTML with dropdown choices and packed chip colors.
 */
function drainsEditorHtml(statusColumn) {
  const validation = {
    1: 24,
    2: ['Free Flowing', 'Blocked', 'Not Checked'].map(label => [[{ 5: [null, [2, label]] }]]),
    6: [
      [[{ 2: [2, 'Free Flowing'] }], [2, 0x11734b]],
      [[{ 2: [2, 'Blocked'] }], [2, 0xb10202]]
    ]
  };
  const grid = [];
  grid[3] = [[]];
  grid[3][0][8] = [];
  grid[3][0][8][2] = [[statusColumn, null, [validation]]];
  const bootstrap = { gridId: 0, changes: { topsnapshot: [[null, JSON.stringify(grid)]] } };
  return `<script>var bootstrapData = ${JSON.stringify(bootstrap)};</script>`;
}

/**
 * Run the actual overlay with controlled fetch responses and observable markers.
 * @returns {object} Overlay config, pending requests, markers and legend updates.
 */
function harness(addresses = {
  'Azalea Drive': { lat: 34.85, lon: -119.16 },
  'Saint Anton Drive': { lat: 34.84, lon: -119.16 }
}) {
  const requests = [];
  const markers = [];
  const warnings = [];
  const legends = [];
  const context = {
    AbortController, URL, localAddressesData: addresses,
    parseCoordinatePair: value => /^\s*[-\d.]+\s*,\s*[-\d.]+\s*$/.test(value) ? {} : null,
    decodeOpenLocationCode: value => value.includes('+') ? {} : null,
    async checkLocalAddresses() {},
    console: { error() {}, warn() {} },
    fetch: (url, { signal }) => new Promise(resolve => {
      requests.push({
        url, signal,
        respond: (body, status = 200) => resolve({
          ok: status === 200, status, json: async () => body, text: async () => body
        })
      });
    }),
    decorateThirdPartyLayerControl() { warnings.push(config.loadWarning.summary); },
    updateLegend() { legends.push(Array.from(config.legendItems, item => ({ ...item }))); },
    buildDivIcon: (_open, icon, color) => ({ icon, color }),
    L: {
      marker: (latlng, options) => ({
        latlng, options,
        bindPopup(popup) { this.popup = popup; }
      }),
      geoJSON(_data, options) {
        return {
          on(events) { this.events = events; },
          addData(data) {
            for (const feature of data.features) {
              const [lng, lat] = feature.geometry.coordinates;
              const marker = options.pointToLayer(feature, [lat, lng]);
              options.onEachFeature(feature, marker);
              markers.push(marker);
            }
          },
          clearLayers() { markers.length = 0; }
        };
      }
    }
  };
  const config = vm.runInNewContext(`${declarations.join('\n')}\ncreateDrainsOverlay()`, context);
  return { config, events: config.layer.events, markers, requests, warnings, legends };
}

test('Drains loads the approved range and uses Sheets status colors in markers and legend', async () => {
  const { config, events, markers, requests, legends } = harness();
  assert.equal(config.activated, false);
  assert.equal(requests.length, 0);
  const loading = events.add();
  const url = new URL(requests[0].url);
  const sheet = new URL(config.sheetUrl);
  const sheetId = sheet.pathname.split('/')[3];
  assert.equal(url.origin, 'https://us-central1-pmc-cert.cloudfunctions.net');
  assert.equal(url.pathname, `/sheet-to-point-geojson/${sheetId}`);
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    range: "'Sheet1'!A1:D", location_column: 'Location'
  });
  requests[0].respond(collection(
    point([-119.16, 34.85], {
      Name: 'Drain: <One>', ' status ': ' FREE FLOWING ',
      ' LOCATION Description ': ' Below <bridge> & beside the road '
    }),
    { type: 'Feature', geometry: null, properties: { Name: 'Drain: Unlocated' } },
    point([-88, 42], { Name: 'Drain: Outside Pine Mountain Club bounds' }),
    point([-119.17, 34.86], { Status: '<Unknown>', 'Location Description': '  ' }),
    point([-119.18, 34.87])
  ));
  await flush();
  const headerUrl = new URL(requests[1].url);
  assert.equal(headerUrl.origin, sheet.origin);
  assert.equal(headerUrl.pathname, `/spreadsheets/d/${sheetId}/gviz/tq`);
  assert.deepEqual(Object.fromEntries(headerUrl.searchParams), {
    tqx: 'out:csv', gid: '0', range: 'A1:D1', headers: '0'
  });
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.85, -119.16], [34.86, -119.17], [34.87, -119.18]]);
  assert.ok(markers.every(marker => marker.options.icon.color === config.color));
  requests[1].respond('"Name","Status","Location Description","Location"');
  await flush();
  assert.equal(requests[2].url, sheet.href);
  requests[2].respond(drainsEditorHtml(1));
  await loading;
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.85, -119.16], [34.86, -119.17], [34.87, -119.18]]);
  assert.equal(markers[0].options.icon.icon, 'fa-solid fa-water');
  assert.equal(markers[0].options.title, 'Drain: <One>');
  assert.deepEqual(legends.at(-1), [
    { label: 'Free Flowing', color: '#11734B' },
    { label: 'Blocked', color: '#B10202' },
    { label: 'Not Checked', color: config.color },
    { label: '<Unknown>', color: config.color }
  ]);
  assert.equal(markers[0].options.icon.color, legends.at(-1)[0].color);
  assert.equal(markers[1].options.icon.color, legends.at(-1)[3].color);
  assert.match(markers[0].popup, /Drain: &lt;One&gt;.*Status:<\/strong> FREE FLOWING/);
  assert.match(markers[0].popup, /Location Description:<\/strong> Below &lt;bridge&gt; &amp; beside the road<\/div>/);
  assert.match(markers[1].popup, /&lt;Unknown&gt;/);
  assert.doesNotMatch(markers[2].popup, /Status/);
  assert.ok(markers.slice(1).every(marker => !marker.popup.includes('Location Description')));
  assert.match(config.loadWarning.summary, /Mapped 3 of 5 drains/);
  assert.match(config.loadWarning.summary, /1 without point locations and 1 outside the Pine Mountain Club bounds/);
});

test('Drains follows a moved Status header and rejects ambiguous headers', async () => {
  const { config, events, markers, requests } = harness();
  let loading = events.add();
  requests[0].respond(collection(point([-119.16, 34.85], { Status: 'Blocked' })));
  await flush();
  requests[1].respond('"Name","Location Description","Location"," sTaTuS "');
  await flush();
  requests[2].respond(drainsEditorHtml(3));
  await loading;
  assert.equal(markers[0].options.icon.color, '#B10202');
  assert.equal(config.loadWarning.summary, '');
  events.remove();

  loading = events.add();
  requests[3].respond(collection(point([-119.16, 34.85], { Status: 'Blocked' })));
  await flush();
  requests[4].respond('"Name","Status"," STATUS ","Location"');
  await flush();
  assert.equal(requests.length, 5);
  await loading;
  assert.equal(markers[0].options.icon.color, config.color);
  assert.match(config.loadWarning.summary, /Could not load Google Sheets status colors/);
});

test('Drains uses local street centers instead of converter points, including missing geometry', async () => {
  const { config, events, markers, requests } = harness();
  const loading = events.add();
  requests[0].respond(collection(
    point([-79.98, 32.84], { Location: 'Azalea Drive' }),
    { type: 'Feature', geometry: null, properties: { Location: 'Azalea Dr.' } },
    point([-79.98, 32.84], { Location: 'St. Anton Drive' }),
    point([-119.17, 34.86], { Location: '34.86, -119.17' }),
    point([-119.18, 34.87], { Location: '12 Azalea Drive' }),
    point([-119.19, 34.87], { Location: '849V+XX' }),
    point([-119.15, 34.84], { Location: 'Unknown Road' })
  ));
  await flush();
  assert.deepEqual(markers.map(marker => marker.latlng), [
    [34.85, -119.16], [34.85, -119.16], [34.84, -119.16], [34.86, -119.17],
    [34.87, -119.18], [34.87, -119.19], [34.84, -119.15]
  ]);
  requests[1].respond('"Name","Status","Location Description","Location"');
  await flush();
  requests[2].respond(drainsEditorHtml(1));
  await loading;
  assert.equal(config.loadWarning.summary, '');
});

test('Drains reports an unavailable local street lookup without discarding converter points', async () => {
  const { config, events, markers, requests } = harness(null);
  const loading = events.add();
  requests[0].respond(collection(point([-119.16, 34.85], { Location: 'Azalea Drive' })));
  await flush();
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.85, -119.16]]);
  requests[1].respond('"Name","Status","Location Description","Location"');
  await flush();
  requests[2].respond(drainsEditorHtml(1));
  await loading;
  assert.match(config.loadWarning.summary, /local street lookup unavailable/);
});

test('Drains warns when point loading fails or geometry is invalid', async () => {
  const { events, markers, requests, warnings } = harness();
  let loading = events.add();
  requests[0].respond(null, 404);
  await loading;
  assert.match(warnings.at(-1), /Drain GeoJSON request failed \(404\)/);
  events.remove();
  assert.equal(warnings.at(-1), '');

  loading = events.add();
  requests[1].respond(collection(point([-119.16, 34.85]), point([-119, 91])));
  await loading;
  assert.match(warnings.at(-1), /Invalid point geometry in drain feature 2/);
  assert.equal(markers.length, 0);
});

test('Drains ignores a late palette and warns when the current palette is unavailable', async () => {
  const { config, events, markers, requests, legends } = harness();
  const old = events.add();
  requests[0].respond(collection(point([-119.16, 34.85], { Status: 'Free Flowing' })));
  await flush();
  requests[1].respond('"Name","Status","Location Description","Location"');
  await flush();
  events.remove();
  assert.equal(requests[2].signal.aborted, true);

  const current = events.add();
  requests[3].respond(collection(point([-119.17, 34.86], { Status: 'Blocked' })));
  await flush();
  requests[4].respond('"Name","Status","Location Description","Location"');
  await flush();
  requests[5].respond('<html>Palette unavailable</html>');
  await current;
  requests[2].respond(drainsEditorHtml(1));
  await old;
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.86, -119.17]]);
  assert.deepEqual(legends.slice(-2), [
    [{ label: 'Blocked', color: config.color }],
    [{ label: 'Blocked', color: config.color }]
  ]);
  assert.equal(markers[0].options.icon.color, config.color);
  assert.match(config.loadWarning.summary, /Could not load Google Sheets status colors/);
  events.remove();
  assert.equal(markers.length, 0);
  assert.equal(config.legendItems.length, 0);
});
