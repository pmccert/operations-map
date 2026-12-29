import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = ['createDrainsOverlay', 'escHtml', 'parseGoogleSheetDetails', 'normalizeHexColor']
  .map(name => html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))[0]);
const palette = {
  values: ['Free Flowing', 'Blocked', 'Not Checked'],
  colors: { 'free flowing': '#11734b', blocked: '#b10202' }
};
const point = (coordinates, properties = {}) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties
});
const collection = (...features) => ({ type: 'FeatureCollection', features });
const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * Run the actual overlay with controlled fetch responses and observable markers.
 * @returns {object} Overlay config, pending requests, markers and legend updates.
 */
function harness() {
  const requests = [];
  const markers = [];
  const warnings = [];
  const paletteRequests = [];
  const legends = [];
  const context = {
    AbortController, URL,
    console: { error() {} },
    fetch: (url, { signal }) => new Promise(resolve => {
      requests.push({
        url, signal,
        respond: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body })
      });
    }),
    fetchPublicSheetChipColors: (spreadsheetId, gid, column, signal) => new Promise(resolve => {
      paletteRequests.push({ spreadsheetId, gid, column, signal, respond: resolve });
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
  return { config, events: config.layer.events, markers, requests, warnings, paletteRequests, legends };
}

test('Drains loads the approved range and uses Sheets status colors in markers and legend', async () => {
  const { config, events, markers, requests, paletteRequests, legends } = harness();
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
  assert.equal(paletteRequests[0].spreadsheetId, sheetId);
  assert.equal(paletteRequests[0].gid, Number(sheet.searchParams.get('gid')));
  assert.equal(paletteRequests[0].column, 1);
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.85, -119.16], [34.86, -119.17], [34.87, -119.18]]);
  assert.ok(markers.every(marker => marker.options.icon.color === config.color));
  paletteRequests[0].respond(palette);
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
  const { config, events, markers, requests, paletteRequests, legends } = harness();
  const old = events.add();
  requests[0].respond(collection(point([-119.16, 34.85], { Status: 'Free Flowing' })));
  await flush();
  events.remove();
  assert.equal(paletteRequests[0].signal.aborted, true);

  const current = events.add();
  requests[1].respond(collection(point([-119.17, 34.86], { Status: 'Blocked' })));
  await flush();
  paletteRequests[1].respond({ values: [], colors: {} });
  await current;
  paletteRequests[0].respond(palette);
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
