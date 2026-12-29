import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sharedScript = readFileSync(new URL('../assets/snowplow-overlay.js', import.meta.url), 'utf8');
const chpScript = readFileSync(new URL('../assets/chp-incidents-overlay.js', import.meta.url), 'utf8');
const publicScript = readFileSync(new URL('../public/snowplow/snowplow.js', import.meta.url), 'utf8');

function street(status, name = 'Fixture Road') {
  return {
    type: 'Feature',
    properties: { Street: name, Status: status },
    geometry: { type: 'LineString', coordinates: [[-119.16, 34.85], [-119.15, 34.86]] }
  };
}

function collection(...features) {
  return { type: 'FeatureCollection', features };
}

/**
 * Run the real catalog entry with fake transport, timers, and Leaflet layers.
 * @returns {object} Observable layer, scheduled callbacks, and deferred responses.
 */
function harness({
  publicPage = false,
  leafletUnavailable = false,
  chpFailure = false,
  chpEmpty = false
} = {}) {
  const requests = [];
  const timers = new Map();
  const errors = [];
  const legend = [];
  const fittedBounds = [];
  const oneTimeMapEvents = new Map();
  const legendElement = { append: item => legend.push(item) };
  const status = { textContent: 'Loading street status…' };
  const map = {
    setView() { return this; },
    fitBounds(bounds) { fittedBounds.push(bounds); },
    once(event, callback) { oneTimeMapEvents.set(event, callback); },
    fire(event) {
      const callback = oneTimeMapEvents.get(event);
      oneTimeMapEvents.delete(event);
      callback?.();
    },
    getRenderer: () => ({ on() {}, off() {} }),
    getPane: () => ({ querySelector: () => null })
  };
  let activeLayer;
  let chpLayer;
  const context = vm.createContext({
    AbortController,
    URL,
    console: { error: (...args) => errors.push(args) },
    fetch: (url, { signal }) => url.includes('chp-traffic-incidents-bakersfield-region')
      ? Promise.resolve(chpFailure
        ? { ok: false, status: 503, json: async () => ({}) }
        : {
        ok: true, status: 200,
        json: async () => url.endsWith('item.json')
          ? { properties: { providers: [] } }
          : chpEmpty
            ? collection()
            : collection({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-119.15, 34.85] } })
        })
      : new Promise(resolve => {
        requests.push({
          url, signal,
          respond: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body })
        });
      }),
    setInterval: (callback, interval) => {
      const id = Symbol();
      timers.set(id, { callback, interval });
      return id;
    },
    clearInterval: id => timers.delete(id),
    document: {
      body: { insertAdjacentHTML() {} },
      getElementById: id => ({ 'snowplow-status': status, 'snowplow-legend': legendElement })[id] ?? null,
      createElement(tag) {
        return { tag, children: [], append(...children) { this.children.push(...children); } };
      }
    },
    L: {
      map: () => map,
      tileLayer: () => ({ addTo() {} }),
      icon: options => options,
      marker: () => ({ bindPopup() {} }),
      geoJSON(data, options) {
        const makeLayer = feature => {
          if (options.pointToLayer) {
            const marker = options.pointToLayer(feature, feature.geometry.coordinates);
            marker.feature = feature;
            options.onEachFeature(feature, marker);
            return marker;
          }
          const road = {
            feature, style: options.style(feature),
            bindPopup(markup) { this.popup = markup; }
          };
          options.onEachFeature(feature, road);
          return road;
        };
        let roads = (data?.features || []).map(makeLayer);
        return {
          addTo() {
            if (options.pointToLayer) chpLayer = this;
            else activeLayer = this;
            this.events.add();
          },
          on(events) { this.events = events; },
          getLayers: () => roads.slice(),
          getBounds: () => ({ isValid: () => roads.length > 0, streets: Array.from(roads, road => road.feature) }),
          clearLayers: () => { roads = []; },
          addData: data => { roads.push(...data.features.map(makeLayer)); },
          eachLayer: callback => roads.forEach(callback),
          addLayer: road => roads.push(road),
          removeLayer: road => { roads = roads.filter(item => item !== road); }
        };
      }
    }
  });
  context.window = context;
  if (leafletUnavailable) delete context.L;
  vm.runInContext(sharedScript, context);
  if (publicPage) {
    vm.runInContext(chpScript, context);
    vm.runInContext(publicScript, context);
    return { map, layer: activeLayer, chpLayer, requests, timers, legend, status, fittedBounds };
  }
  const config = context.SnowplowOverlay.create(map, () => legend.push(config.showInLegend));
  return { config, layer: config.layer, requests, timers, errors, legend };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('snowplow feed renders all mapped statuses and the legend uses the same styles', async () => {
  const { config, layer, requests } = harness();
  layer.events.add();
  assert.equal(requests[0].url,
    'https://us-central1-pmc-cert.cloudfunctions.net/sheet-to-streetname-geojson/' +
    '2PACX-1vT719vFArFwlhRhWKZUgg65gXv_IfY7_UPdL2lJvsNuM6oV-UgixathW-U5pFnaoMXjyKr1aCggR2As' +
    '?location_column=Street');
  const statuses = [' Clear ', 'Plowed', 'Unplowed', 'Cindered', 'Not serviceable', 'unrecognized'];
  const features = statuses.map(status => street(status, '<Fixture & Road>'));
  features[0].properties.Plowed = '2/18/2026';
  features[0].properties['Date Cindered'] = 'N/A';
  features[0].properties.Time = '15:30';
  features[1].geometry = { type: 'MultiLineString', coordinates: [features[1].geometry.coordinates] };
  const unmapped = street('Unplowed', ' <No Line & Road> ');
  unmapped.geometry = null;
  requests[0].respond(collection(...features, unmapped));
  await flush();
  const roads = layer.getLayers();
  assert.deepEqual(roads.map(road => road.style.label),
    ['Clear', 'Plowed', 'Unplowed', 'Cindered', 'Not serviceable', 'Unknown status']);
  assert.equal(roads[0].style.color, '#009e73');
  assert.equal(roads[1].style.color, '#0050c8');
  assert.equal(roads[2].style.color, '#c04000');
  assert.equal(roads[2].style.weight, 6);
  assert.equal(config.legendItems[2].weight, 6);
  assert.equal(new Set(roads.slice(0, 3).map(road => road.style.color)).size, 3);
  assert.ok(roads.slice(0, 3).every(road => !road.style.dashArray));
  assert.equal(roads[1].style.color, roads[3].style.color);
  assert.equal(roads[3].style.dashArray, '1 8');
  assert.equal(roads[4].style.color, '#000000');
  assert.equal(roads[4].style.className, 'snowplow-road-outline');
  assert.equal(roads[5].style.color, '#808080');
  assert.equal(roads[5].style.weight, 2);
  assert.equal(roads[5].style.dashArray, '12 6');
  assert.deepEqual(roads.map(road => road.style.color), Array.from(config.legendItems, item => item.color));
  const popupText = road => road.popup.children.flatMap(child =>
    typeof child === 'string' ? [child] : child.tag === 'strong' ? [child.textContent] : []);
  assert.deepEqual(popupText(roads[0]), [
    '<Fixture & Road>', 'Status:', ' Clear', 'Date plowed:', ' 2/18/2026',
    'Date cindered:', ' N/A', 'Time updated:', ' 15:30'
  ]);
  assert.deepEqual(popupText(roads[1]), ['<Fixture & Road>', 'Status:', ' Plowed']);
  assert.equal(config.legendNotice(), '');
  assert.equal(config.loadWarning.summary, 'Street geometry unavailable for 1 street.');
  assert.deepEqual(Array.from(config.loadWarning.unmappedStreets), ['<No Line & Road>']);
  assert.equal(config.showInLegend, true);
});

test('all-unmapped feeds hide the legend entry until mapped roads return', async () => {
  const { config, layer, requests, timers, legend } = harness();
  const unmapped = { ...street('Clear', 'No Line Road'), geometry: null };
  layer.events.add();
  requests[0].respond(collection(unmapped));
  await flush();
  assert.equal(config.legendNotice(), '');
  assert.equal(config.showInLegend, false);

  const { callback } = [...timers.values()][0];
  const partial = callback();
  requests[1].respond(collection(unmapped, street('Clear')));
  await partial;
  assert.deepEqual(legend, [false, true]);
  assert.equal(config.loadWarning.summary, 'Street geometry unavailable for 1 street.');
});

test('snowplow refresh updates the missing street names even when the count is unchanged', async () => {
  const { config, layer, requests, timers } = harness();
  layer.events.add();
  requests[0].respond(collection(street('Clear'), { ...street('Clear', 'First Street'), geometry: null }));
  await flush();
  assert.deepEqual(Array.from(config.loadWarning.unmappedStreets), ['First Street']);

  const { callback } = [...timers.values()][0];
  const refreshed = callback();
  requests[1].respond(collection(street('Clear'), { ...street('Clear', 'Second Street'), geometry: null }));
  await refreshed;
  assert.deepEqual(Array.from(config.loadWarning.unmappedStreets), ['Second Street']);
});

test('a failed first load stays out of the legend and reports the latest error until recovery', async () => {
  const { config, layer, requests, timers } = harness();
  layer.events.add();
  requests[0].respond(null, 503);
  await flush();
  assert.equal(config.showInLegend, false);
  assert.equal(config.legendNotice(), '');
  assert.match(config.loadWarning.summary, /Could not load street status.*503/);

  const { callback } = [...timers.values()][0];
  const failed = callback();
  requests[1].respond({});
  await failed;
  assert.equal(config.showInLegend, false);
  assert.match(config.loadWarning.summary, /Expected a street GeoJSON FeatureCollection/);

  const recovered = callback();
  requests[2].respond(collection(street('Clear')));
  await recovered;
  assert.equal(config.loadWarning.summary, '');
  assert.equal(config.showInLegend, true);
  assert.equal(layer.getLayers()[0].style.label, 'Clear');
});

test('snowplow refresh runs while visible, keeps stale roads on failure, and recovers', async () => {
  const { config, layer, requests, timers, errors } = harness();
  layer.events.add();
  const { callback, interval } = [...timers.values()][0];
  assert.equal(interval, 60000);
  await callback();
  assert.equal(requests.length, 1);
  const unmapped = { ...street('Plowed', 'No Line Road'), geometry: null };
  requests[0].respond(collection(street('Clear'), unmapped));
  await flush();

  const failed = callback();
  const invalid = street('Plowed');
  invalid.geometry.coordinates[0][1] = 100;
  requests[1].respond(collection(street('Plowed'), invalid));
  await failed;
  assert.equal(config.showInLegend, true);
  assert.equal(config.legendNotice(), '');
  assert.match(config.loadWarning.summary, /stale data.*feature 2.*geometry unavailable for 1 street/);
  assert.deepEqual(Array.from(config.loadWarning.unmappedStreets), ['No Line Road']);
  assert.equal(layer.getLayers()[0].style.label, 'Clear');
  assert.match(errors[0][1].message, /feature 2/);

  const recovered = callback();
  requests[2].respond(collection(street('Plowed')));
  await recovered;
  assert.equal(config.legendNotice(), '');
  assert.equal(config.loadWarning.summary, '');
  assert.equal(config.loadWarning.unmappedStreets.length, 0);
  assert.equal(layer.getLayers()[0].style.label, 'Plowed');
  layer.events.remove();
  assert.equal(timers.size, 0);
  assert.equal(layer.getLayers().length, 0);
});

test('public map polls every minute and keeps the road-style legend visible across feed states', async () => {
  const { layer, chpLayer, requests, timers, legend, status } = harness({ publicPage: true });
  const { callback, interval } = [...timers.values()].find(timer => timer.interval === 60000);
  assert.equal(timers.size, 2);
  assert.ok([...timers.values()].some(timer => timer.interval === 300000));
  assert.equal(interval, 60000);
  assert.equal(requests.length, 1);
  assert.match(status.textContent, /Loading street status/);
  const labels = ['Clear', 'Plowed', 'Unplowed', 'Cindered', 'Not serviceable', 'Unknown status'];
  assert.deepEqual(legend.slice(0, 6).map(item => item.children[0]), labels);
  assert.equal(legend[6].children[1], 'CHP incident');
  assert.match(legend[3].innerHTML, /stroke-dasharray="1 8"/);

  requests[0].respond(collection(street('Clear')));
  await flush();
  assert.equal(layer.getLayers().length, 1);
  assert.equal(chpLayer.getLayers().length, 1);
  assert.equal(status.textContent, 'Street status and CHP incidents loaded.');

  const failed = callback();
  requests[1].respond(null, 503);
  await failed;
  assert.match(status.textContent, /stale data/);
  assert.equal(layer.getLayers().length, 1);
  assert.deepEqual(legend.slice(0, 6).map(item => item.children[0]), labels);

  const recovered = callback();
  requests[2].respond(collection());
  await recovered;
  assert.equal(status.textContent, 'No streets reported.');
  assert.equal(layer.getLayers().length, 0);
  assert.deepEqual(legend.slice(0, 6).map(item => item.children[0]), labels);
});

test('public map combines street and CHP warnings in status text', async () => {
  const { requests, timers, status } = harness({ publicPage: true, chpFailure: true });
  const { callback } = [...timers.values()].find(timer => timer.interval === 60000);

  requests[0].respond(collection(street('Clear')));
  await flush();
  const failed = callback();
  requests[1].respond(null, 503);
  await failed;
  assert.match(status.textContent, /Could not load street status|stale data/);

  const chpTimer = [...timers.values()].find(timer => timer.interval === 300000);
  const chpFailed = chpTimer.callback();
  await chpFailed;
  assert.match(status.textContent, /Could not load street status|stale data/);
  assert.match(status.textContent, /Could not load CHP incidents/);
});

test('public map combines CHP empty and street loading and empty notices', async () => {
  const { requests, status } = harness({ publicPage: true, chpEmpty: true });
  await flush();
  assert.match(status.textContent, /No CHP incidents/);
  assert.match(status.textContent, /Loading street status/);

  requests[0].respond(collection());
  await flush();
  assert.match(status.textContent, /No CHP incidents/);
  assert.match(status.textContent, /No streets reported/);
});

test('public map shows the road-style legend when Leaflet fails to load', () => {
  const { legend, status, requests } = harness({ publicPage: true, leafletUnavailable: true });
  assert.equal(legend.length, 7);
  assert.match(legend[4].innerHTML, /snowplow-road-outline/);
  assert.match(status.textContent, /Could not start the snowplow map/);
  assert.equal(requests.length, 0);
});

test('public map fits the first mapped street extent without refitting on refresh', async () => {
  const { requests, timers, fittedBounds } = harness({ publicPage: true });
  const { callback } = [...timers.values()].find(timer => timer.interval === 60000);
  const unmapped = { ...street('Clear', 'No Line Road'), geometry: null };
  requests[0].respond(collection(unmapped));
  await flush();
  assert.equal(fittedBounds.length, 0);

  const first = street('Clear');
  const second = street('Plowed', 'Far Road');
  second.geometry.coordinates = [[-119.1, 34.88], [-119.09, 34.89]];
  const mapped = callback();
  requests[1].respond(collection(first, second, unmapped));
  await mapped;
  assert.equal(fittedBounds.length, 1);
  assert.deepEqual(fittedBounds[0].streets, [first, second]);

  const refreshed = callback();
  requests[2].respond(collection(second));
  await refreshed;
  assert.equal(fittedBounds.length, 1);
});

test('public map does not override a visitor who moves the map before streets load', async () => {
  const { map, layer, requests, fittedBounds } = harness({ publicPage: true });
  map.fire('movestart');
  requests[0].respond(collection(street('Clear')));
  await flush();
  assert.equal(layer.getLayers().length, 1);
  assert.equal(fittedBounds.length, 0);
});

test('a late response from a disabled activation cannot overwrite the new one', async () => {
  const { config, layer, requests, timers } = harness();
  layer.events.add();
  layer.events.remove();
  assert.equal(requests[0].signal.aborted, true);
  layer.events.add();
  assert.equal(timers.size, 1);
  requests[1].respond(collection(street('Cindered')));
  await flush();
  requests[0].respond(collection(street('Clear')));
  await flush();
  assert.equal(layer.getLayers()[0].style.label, 'Cindered');
  assert.equal(config.legendNotice(), '');
});

test('layer info formats a STAC Item rather than treating the GeoJSON feed as metadata', () => {
  const declaration = html.match(/^  function formatLayerStacItem\([^]*?^  }/m)[0];
  const format = vm.runInNewContext(`${declaration}\nformatLayerStacItem`);
  const timestamp = '2026-12-20T03:30:13Z';
  const metadata = format({
    type: 'Feature',
    id: 'pmcpoa-snowplow-map',
    stac_version: '1.0.0',
    properties: {
      title: 'Snowplow street geometries',
      description: 'Named streets.',
      updated: timestamp,
      datetime: timestamp
    },
    bbox: [-119.1760547, 34.8321089, -119.1202316, 34.8578593],
    assets: { data: { href: './snowplow-map.geojson' } }
  });
  assert.equal(metadata.title, 'Snowplow street geometries');
  assert.equal(metadata.description, 'Named streets.');
  const fields = Object.fromEntries(metadata.fields);
  assert.match(fields.Updated, /UTC$/);
  assert.equal(fields['Item date'], undefined);
  assert.equal(fields['Bounds (W, S, E, N)'], '-119.17605, 34.83211, -119.12023, 34.85786');
  assert.equal(fields['Item ID'], 'pmcpoa-snowplow-map');
  assert.equal(fields['STAC version'], '1.0.0');
  assert.equal(metadata.producers.length, 0);
  assert.throws(() => format(collection(street('Plowed'))), /Expected STAC Item/);
});

test('layer info credits each catalog producer once, not processors or hosts', () => {
  const declaration = html.match(/^  function formatLayerStacItem\([^]*?^  }/m)[0];
  const format = vm.runInNewContext(`${declaration}\nformatLayerStacItem`);
  const metadata = format({
    type: 'Feature',
    id: 'snowplow',
    stac_version: '1.0.0',
    properties: {
      providers: [
        { name: 'OpenStreetMap contributors', roles: ['producer'] },
        { name: 'Kern County', roles: ['producer', 'processor'] },
        { name: 'Pine Mountain Club Property Owners Association', roles: ['producer'] },
        { name: ' Kern County ', roles: ['producer'] },
        { name: 'Storage provider', roles: ['host'] },
        { name: 'Conversion service', roles: ['processor'] }
      ]
    }
  });
  assert.equal(Object.fromEntries(metadata.fields)['Information courtesy of'],
    'OpenStreetMap contributors, Kern County, Pine Mountain Club Property Owners Association');
  assert.deepEqual(Array.from(metadata.producers), [
    'OpenStreetMap contributors',
    'Kern County',
    'Pine Mountain Club Property Owners Association'
  ]);
});

test('layer info omits missing or invalid producer credits and keeps names as plain text', () => {
  const declaration = html.match(/^  function formatLayerStacItem\([^]*?^  }/m)[0];
  const format = vm.runInNewContext(`${declaration}\nformatLayerStacItem`);
  const item = { type: 'Feature', id: 'test', stac_version: '1.1.0', properties: {} };
  for (const providers of [
    undefined, null, {}, [],
    [null, {}, { name: 'Host', roles: ['host'] },
      { name: 'Missing roles' }, { name: 'Invalid roles', roles: 'producer' },
      { name: ' ', roles: ['producer'] }, { name: 12, roles: ['producer'] }]
  ]) {
    item.properties.providers = providers;
    assert.equal(Object.fromEntries(format(item).fields)['Information courtesy of'], undefined);
  }
  item.properties.providers = [{ name: '<b>CHP</b>', roles: ['producer'] }];
  assert.equal(Object.fromEntries(format(item).fields)['Information courtesy of'], '<b>CHP</b>');
});
