import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = ['createDrainsOverlay', 'escHtml']
  .map(name => html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))[0]);
const stacItem = {
  type: 'Feature',
  stac_version: '1.0.0',
  bbox: [-120, 34, -118, 36],
  assets: { data: { href: './drains.geojson' } }
};
const point = (coordinates, properties = {}) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties
});
const collection = (...features) => ({ type: 'FeatureCollection', features });
const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * Run the actual overlay with controlled fetch responses and observable markers.
 * @returns {object} Overlay config, pending requests, rendered markers and warnings.
 */
function harness() {
  const requests = [];
  const markers = [];
  const warnings = [];
  const context = {
    AbortController, URL,
    console: { error() {} },
    fetch: (url, { signal }) => new Promise(resolve => {
      requests.push({
        url, signal,
        respond: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body })
      });
    }),
    decorateThirdPartyLayerControl() { warnings.push(config.loadWarning.summary); },
    buildDivIcon: (_open, icon) => icon,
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
  return { config, events: config.layer.events, markers, requests, warnings };
}

test('Drains plots valid in-bounds records and warns about incomplete locations', async () => {
  const { config, events, markers, requests } = harness();
  assert.equal(config.activated, false);
  assert.equal(requests.length, 0);
  const loading = events.add();
  assert.equal(requests[0].url, config.stacItemUrl);
  requests[0].respond(stacItem);
  await flush();
  assert.equal(requests[1].url, new URL('./drains.geojson', config.stacItemUrl).href);
  requests[1].respond(collection(
    point([-119, 34], { Name: 'Drain: <One>', Status: '<Clear>' }),
    { type: 'Feature', geometry: null, properties: { Name: 'Drain: Unlocated' } },
    point([-88, 42], { Name: 'Drain: Outside catalog bounds' }),
    point([-118, 35])
  ));
  await loading;
  assert.deepEqual(markers.map(marker => marker.latlng), [[34, -119], [35, -118]]);
  assert.equal(markers[0].options.icon, 'fa-solid fa-water');
  assert.equal(markers[0].options.title, 'Drain: <One>');
  assert.equal(markers[0].options.icon, config.icon);
  assert.match(markers[0].popup, /Drain: &lt;One&gt;.*Status:<\/strong> &lt;Clear&gt;/);
  assert.doesNotMatch(markers[1].popup, /Status/);
  assert.match(config.loadWarning.summary, /Mapped 2 of 4 drains/);
  assert.match(config.loadWarning.summary, /1 without point locations and 1 outside the catalog bounds/);
});

test('Drains warns on a missing asset or invalid point geometry', async () => {
  const { events, markers, requests, warnings } = harness();
  let loading = events.add();
  requests[0].respond(stacItem);
  await flush();
  requests[1].respond(null, 404);
  await loading;
  assert.match(warnings.at(-1), /Drain GeoJSON request failed \(404\)/);
  events.remove();
  assert.equal(warnings.at(-1), '');

  loading = events.add();
  requests[2].respond(stacItem);
  await flush();
  requests[3].respond(collection(point([-119, 34]), point([-119, 91])));
  await loading;
  assert.match(warnings.at(-1), /Invalid point geometry in drain feature 2/);
  assert.equal(markers.length, 0);
});

test('Drains ignores a late asset response after being unchecked and re-enabled', async () => {
  const { events, markers, requests } = harness();
  const old = events.add();
  requests[0].respond(stacItem);
  await flush();
  events.remove();
  assert.equal(requests[1].signal.aborted, true);

  const current = events.add();
  requests[2].respond(stacItem);
  await flush();
  requests[3].respond(collection(point([-119, 34])));
  await current;
  requests[1].respond(collection(point([-118, 35])));
  await old;
  assert.deepEqual(markers.map(marker => marker.latlng), [[34, -119]]);
  events.remove();
  assert.equal(markers.length, 0);
});
