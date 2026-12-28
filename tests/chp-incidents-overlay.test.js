import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = ['createChpIncidentsOverlay', 'formatChpIncidentPopup', 'formatLayerStacItem', 'escHtml']
  .map(name => html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))[0]);
const point = (coordinates, properties = {}) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates }, properties
});
const collection = (...features) => ({ type: 'FeatureCollection', features });
const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * Run the actual overlay with controlled fetches, refresh timers, and markers.
 * @param {object} [metadataResponse] STAC response returned on each refresh.
 * @returns {object} The overlay config and observable request and render state.
 */
function harness(metadataResponse = {
  ok: true,
  json: async () => ({ type: 'Feature', id: 'chp', stac_version: '1.1.0', properties: {} })
}) {
  const requests = [];
  const timers = new Map();
  const markers = [];
  const notices = [];
  const warnings = [];
  const context = {
    AbortController, URL,
    console: { error() {} },
    fetch: (url, { signal }) => url.endsWith('/item.json') ? Promise.resolve(metadataResponse) : new Promise(resolve => {
      requests.push({
        url, signal,
        respond: (body, status = 200) =>
          resolve({ status, ok: status === 200, json: async () => body })
      });
    }),
    setInterval(callback, milliseconds) {
      const id = Symbol();
      timers.set(id, { callback, milliseconds });
      return id;
    },
    clearInterval(id) { timers.delete(id); },
    decorateThirdPartyLayerControl() { warnings.push(config.loadWarning.summary); },
    updateLegend() { notices.push(config.legendNotice()); },
    L: {
      icon: options => ({ options }),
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
  const config = vm.runInNewContext(`${declarations.join('\n')}\ncreateChpIncidentsOverlay()`, context);
  return { config, events: config.layer.events, markers, requests, timers, notices, warnings };
}

test('CHP loads the catalog-linked asset only when enabled and renders CAD details as text', async () => {
  const { config, events, markers, requests, timers } = harness();
  assert.equal(config.activated, false);
  assert.equal(requests.length, 0);
  assert.equal(timers.size, 0);
  events.add();
  assert.equal(new URL(config.stacItemUrl).pathname,
    '/pmc-cert-stac-catalog/chp-traffic-incidents-bakersfield-region/item.json');
  assert.equal(requests[0].url, new URL('incidents.geojson', config.stacItemUrl).href);
  const [timer] = timers.values();
  assert.equal(timer.milliseconds, 300_000);
  await timer.callback();
  assert.equal(requests.length, 1, 'No overlapping refresh while the first request is pending');
  requests[0].respond(collection(point([-119.16, 34.85], {
    incident_number: '00123',
    category: 'full_closure',
    type: 'Traffic <hazard>',
    location: 'I-5',
    location_description: 'Northbound',
    updates: [null, { time: '10:24', text: 'Road <closed>' }],
    unit_updates: [{ time: '10:25', text: 'Unit <on scene>' }]
  })));
  await flush();
  assert.deepEqual(markers[0].latlng, [34.85, -119.16]);
  const { icon, alt } = markers[0].options;
  const { iconUrl, iconSize: [width, height], iconAnchor, popupAnchor, pointColor } = icon.options;
  assert.equal(alt, 'CHP incident');
  assert.equal(iconUrl, 'assets/chp-incident-pin.svg');
  assert.ok(readFileSync(new URL(`../${iconUrl}`, import.meta.url), 'utf8').startsWith('<svg '));
  assert.deepEqual([...iconAnchor], [width / 2, height]);
  assert.deepEqual([...popupAnchor], [0, -height]);
  assert.equal(pointColor, config.color);
  assert.equal(config.icon, 'fa-solid fa-circle-exclamation');
  assert.match(markers[0].popup, /Traffic &lt;hazard&gt;/);
  assert.match(markers[0].popup, /Incident: 00123.*Category: Full closure.*Location: I-5 - Northbound/);
  assert.match(markers[0].popup, /Incident updates.*10:24: Road &lt;closed&gt;/);
  assert.match(markers[0].popup, /Unit updates.*10:25: Unit &lt;on scene&gt;/);
  assert.equal(config.loadWarning.summary, '');
});

test('CHP warns when unpublished, retains good points on bad data, and clears on a valid empty feed', async () => {
  const { events, markers, requests, timers, notices, warnings } = harness();
  events.add();
  const { callback: refresh } = timers.values().next().value;
  requests[0].respond(null, 404);
  await flush();
  assert.match(warnings.at(-1), /STAC catalog snapshot is not available/);
  assert.equal(markers.length, 0);

  const firstGood = refresh();
  requests[1].respond(collection(point([-119.16, 34.85])));
  await firstGood;
  const [original] = markers;
  assert.ok(original);
  assert.equal(warnings.at(-1), '');

  const malformed = refresh();
  requests[2].respond(collection(point([-119.17, 34.86]), point([-119.17, 91])));
  await malformed;
  assert.deepEqual(markers, [original]);
  assert.match(warnings.at(-1), /Invalid point geometry in CHP incident 2.*last loaded snapshot/);

  const empty = refresh();
  requests[3].respond(collection());
  await empty;
  assert.equal(markers.length, 0);
  assert.equal(warnings.at(-1), '');
  assert.match(notices.at(-1), /No CHP incidents/);
});

test('CHP cancels refresh on disable and ignores a late response from a previous activation', async () => {
  const { events, markers, requests, timers } = harness();
  events.add();
  events.remove();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(timers.size, 0);
  events.add();
  requests[1].respond(collection(point([-119.16, 34.85])));
  await flush();
  requests[0].respond(collection(point([-119.17, 34.86])));
  await flush();
  assert.deepEqual(markers.map(marker => marker.latlng), [[34.85, -119.16]]);
  events.remove();
  assert.equal(markers.length, 0);
  assert.equal(timers.size, 0);
});

test('CHP point popups bold escaped producer aliases without changing STAC names', async () => {
  const { events, requests, markers } = harness({
    ok: true,
    json: async () => ({
      type: 'Feature', id: 'chp', stac_version: '1.1.0',
      properties: {
        providers: [
          { name: 'California Highway Patrol', roles: ['producer'] },
          { name: 'Pine Mountain Club Property Owners Association', roles: ['producer'] },
          { name: '<img src=x>', roles: ['producer'] },
          { name: '__proto__', roles: ['producer'] },
          { name: 'constructor', roles: ['producer'] }
        ]
      }
    })
  });
  events.add();
  requests[0].respond(collection(point([-119.16, 34.85])));
  await flush();
  assert.match(markers[0].popup,
    /Information courtesy of <strong>CHP, PMCPOA, &lt;img src=x&gt;, __proto__, constructor<\/strong>/);
});

test('CHP point popup attribution bolds original provider names when no alias exists', () => {
  const format = vm.runInNewContext(`${declarations[1]}\n${declarations[3]}\nformatChpIncidentPopup`);
  const popup = format({}, ['OpenStreetMap contributors']);
  assert.match(popup, /Information courtesy of <strong>OpenStreetMap contributors<\/strong>/);
});

test('CHP point popups remain usable if catalog metadata is unavailable', async () => {
  const { events, requests, markers } = harness({ ok: false, status: 503 });
  events.add();
  requests[0].respond(collection(point([-119.16, 34.85], { location: 'I-5' })));
  await flush();
  assert.match(markers[0].popup, /Location: I-5.*Source attribution unavailable/);
});
