import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../assets/chp-incidents-overlay.js', import.meta.url), 'utf8');

/**
 * Load the public CHP overlay in isolation.
 * @pre The source file is available.
 * @post Returns its exported validation and popup functions.
 * @returns {object} Public overlay test helpers.
 */
function loadOverlay() {
  const context = {
    URL,
    window: {},
    console: { error() {} },
    L: {},
    AbortController,
    fetch: async () => ({ ok: true, status: 200 })
  };
  vm.runInNewContext(source, context);
  return context.window.ChpIncidentsOverlay;
}

/**
 * Run the public overlay with controlled fetches, timers, and Leaflet markers.
 * @pre The overlay source is available.
 * @post Returns the layer events, pending requests, markers, and refresh timer.
 * @returns {object} Observable overlay state.
 */
function createHarness() {
  const requests = [];
  const markers = [];
  let refresh;
  const context = {
    URL, AbortController,
    window: {},
    console: { error() {} },
    fetch(url, { signal }) {
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
        requests.push({
          url, signal,
          respond: body => resolve({ ok: true, status: 200, json: async () => body })
        });
      });
    },
    setInterval(callback) { refresh = callback; return 1; },
    clearInterval() {},
    L: {
      icon: options => options,
      marker: () => ({ bindPopup(popup) { this.popup = popup; } }),
      geoJSON(_data, options) {
        return {
          on(events) { this.events = events; },
          clearLayers() { markers.length = 0; },
          addData(data) {
            data.features.forEach(feature => {
              const marker = options.pointToLayer(feature, feature.geometry.coordinates);
              marker.feature = feature;
              options.onEachFeature(feature, marker);
              markers.push(marker);
            });
          },
          eachLayer(callback) { markers.forEach(callback); }
        };
      }
    }
  };
  vm.runInNewContext(source, context);
  const overlay = context.window.ChpIncidentsOverlay.create({}, () => {});
  return { events: overlay.layer.events, requests, markers, refresh: () => refresh() };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const incidents = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-119.1, 34.8] }, properties: {} }]
};
const metadata = name => ({ properties: { providers: [{ name, roles: ['producer'] }] } });

test('public CHP applies slow attribution after incidents finish loading', async () => {
  const { events, requests, markers } = createHarness();
  events.add();
  requests[1].respond(incidents);
  await flush();
  assert.equal(markers.length, 1);
  assert.equal(requests[0].signal.aborted, false);
  requests[0].respond(metadata('California Highway Patrol'));
  await flush();
  assert.match(markers[0].popup, /Information courtesy of <strong>CHP<\/strong>/);
  assert.doesNotMatch(markers[0].popup, /Source attribution unavailable/);
  events.remove();
});

test('public CHP cancels pending attribution when the layer is removed', async () => {
  const { events, requests, markers } = createHarness();
  events.add();
  requests[1].respond(incidents);
  await flush();
  events.remove();
  assert.equal(requests[0].signal.aborted, true);
  await flush();
  assert.equal(markers.length, 0);
});

test('public CHP cancels superseded attribution and applies the latest metadata', async () => {
  const { events, requests, markers, refresh } = createHarness();
  events.add();
  let finishOldMetadata;
  const oldMetadata = new Promise(resolve => { finishOldMetadata = resolve; });
  requests[0].respond(oldMetadata);
  requests[1].respond(incidents);
  await flush();
  const nextRefresh = refresh();
  assert.equal(requests[0].signal.aborted, true);
  requests[3].respond(incidents);
  await nextRefresh;
  finishOldMetadata(metadata('Old producer'));
  await flush();
  assert.doesNotMatch(markers[0].popup, /Old producer/);
  requests[2].respond(metadata('New producer'));
  await flush();
  assert.match(markers[0].popup, /Information courtesy of <strong>New producer<\/strong>/);
  events.remove();
});

test('public CHP validates point FeatureCollections and renders incident text safely', () => {
  const overlay = loadOverlay();
  assert.throws(
    () => overlay.validateGeoJson({ type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'Point', coordinates: [-119.1, 91] }, properties: {} }
    ] }),
    /Invalid point geometry/
  );
  const popup = overlay.formatPopup({
    type: 'Traffic <hazard>',
    incident_number: '00123',
    category: 'full_closure',
    location: 'I-5',
    location_description: 'Northbound',
    updates: [{ time: '10:24', text: 'Road <closed>' }]
  }, ['California Highway Patrol']);
  assert.match(popup, /Traffic &lt;hazard&gt;/);
  assert.match(popup, /Full closure/);
  assert.match(popup, /Road &lt;closed&gt;/);
  assert.match(popup, /<strong>CHP<\/strong>/);
});

test('public snowplow page links CHP and reports separate refresh cadences', () => {
  const html = readFileSync(new URL('../public/snowplow/index.html', import.meta.url), 'utf8');
  const script = readFileSync(new URL('../public/snowplow/snowplow.js', import.meta.url), 'utf8');
  assert.match(html, /Street status checks every minute; CHP incidents check every five minutes/);
  assert.match(script, /href="https:\/\/cad\.chp\.ca\.gov\/">CHP<\/a>/);
});
