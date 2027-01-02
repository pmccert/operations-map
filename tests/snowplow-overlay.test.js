import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sharedScript = readFileSync(new URL('../assets/snowplow-overlay.js', import.meta.url), 'utf8');
const chpScript = readFileSync(new URL('../assets/chp-incidents-overlay.js', import.meta.url), 'utf8');
const publicScript = readFileSync(new URL('../public/snowplow/snowplow.js', import.meta.url), 'utf8');
const publicHtml = readFileSync(new URL('../public/snowplow/index.html', import.meta.url), 'utf8');

function street(status, name = 'Fixture Road', drivability = undefined) {
  return {
    type: 'Feature',
    properties: { Street: name, Status: status, ...(drivability === undefined ? {} : { Drivability: drivability }) },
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
  chpEmpty = false,
  reducedMotion = false
} = {}) {
  const requests = [];
  const timers = new Map();
  const errors = [];
  const legend = [];
  const fittedBounds = [];
  const oneTimeMapEvents = new Map();
  const legendElement = { append: item => legend.push(item) };
  const status = { textContent: 'Loading street status…' };
  const streetDetails = { children: [], replaceChildren(...children) { this.children = children; } };
  const element = () => ({ textContent: '', hidden: true, classList: { add() {}, remove() {} },
    addEventListener() {}, focus() {} });
  const missing = element();
  const missingSummary = element();
  const missingNames = element();
  const map = {
    setView() { return this; },
    fitBounds(bounds) { fittedBounds.push(bounds); },
    getSize: () => ({ x: 320 }),
    on() {},
    off() {},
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
  let mapOptions;
  const documentEvents = new Map();
  const document = {
    body: { insertAdjacentHTML() {} },
    activeElement: null,
    addEventListener(event, callback) { documentEvents.set(event, callback); },
    removeEventListener(event, callback) {
      if (documentEvents.get(event) === callback) documentEvents.delete(event);
    },
    getElementById: id => ({ 'snowplow-status': status, 'snowplow-legend': legendElement,
      'snowplow-streets': streetDetails, 'snowplow-missing': missing,
      'snowplow-missing-summary': missingSummary, 'snowplow-missing-names': missingNames })[id] ?? null,
    createElement(tag) {
      return { tag, children: [], attributes: {},
        append(...children) { this.children.push(...children); },
        prepend(...children) { this.children.unshift(...children); },
        setAttribute(name, value) { this.attributes[name] = value; }
      };
    }
  };
  const context = vm.createContext({
    AbortController,
    URL,
    matchMedia: () => ({ matches: reducedMotion }),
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
    document,
    L: {
      map: (id, options) => { mapOptions = options; return map; },
      tileLayer: () => ({ addTo() {} }),
      icon: options => options,
      marker: (position, options = {}) => ({ position, ...options, bindPopup() {} }),
      divIcon: options => options,
      featureGroup() {
        const items = [];
        const handlers = {};
        return {
          on(event, callback) { handlers[event] = callback; },
          // Stands in for Leaflet adding or removing the group from a map.
          emit(event, map) { this._map = map; handlers[event]({}); },
          getLayers: () => items.slice(),
          clearLayers: () => { items.length = 0; },
          addLayer: item => items.push(item)
        };
      },
      geoJSON(data, options = {}) {
        const makeLayer = feature => {
          if (options.pointToLayer) {
            const marker = options.pointToLayer(feature, feature.geometry.coordinates);
            marker.feature = feature;
            options.onEachFeature(feature, marker);
            return marker;
          }
          const road = {
            feature, style: options.style(feature),
            events: {},
            path: { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
              classList: { toggle(name, enabled) { this[name] = enabled; } },
              focus() { document.activeElement = this; } },
            bindPopup(markup) { this.popup = markup; },
            bindTooltip(markup, options) {
              this.tooltip = { markup, options, element: { style: {} },
                getElement() { return this.element; }, update() {} };
            },
            getTooltip() { return this.tooltip; },
            setTooltipContent(markup) { this.tooltip.markup = markup; },
            setPopupContent(markup) { this.popup = markup; },
            setStyle(style) { this.style = { ...this.style, ...style }; this.styleUpdates = (this.styleUpdates || 0) + 1; },
            bringToFront() {},
            bringToBack() { this.backCalls = (this.backCalls || 0) + 1; },
            on(event, callback) { this.events[event] = callback; },
            getElement() { return this.path; },
            openPopup() { this.popupOpen = true; },
            closePopup() { this.popupOpen = false; },
            closeTooltip() { this.tooltipClosed = true; }
          };
          road.toGeoJSON = () => feature;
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
          // Mirrors Leaflet, which omits child layers that lack toGeoJSON.
          toGeoJSON: () => ({ type: 'FeatureCollection', features: roads.filter(road => road.toGeoJSON).map(road => road.toGeoJSON()) }),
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
    return { map, layer: activeLayer, chpLayer, requests, timers, legend, status, fittedBounds, streetDetails, mapOptions,
      missing, missingSummary, missingNames, document };
  }
  const config = context.SnowplowOverlay.create(map, () => legend.push(config.showInLegend));
  return { config, map, layer: config.layer, requests, timers, errors, legend, document, documentEvents,
    snowplow: context.SnowplowOverlay };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('unplowed backing follows status refresh without duplicating exported streets', async () => {
  const { layer, requests, timers, snowplow } = harness();
  layer.events.add();
  requests[0].respond(collection(street('Plowed')));
  await flush();
  const road = layer.getLayers()[0];
  const { callback } = [...timers.values()][0];
  const unplowed = callback();
  requests[1].respond(collection(street('Unplowed')));
  await unplowed;
  const background = layer.getLayers().find(item => item.snowplowBackground);
  assert.equal(background.style.color, '#ff5757');
  assert.equal(background.style.weight, 6);
  assert.equal(road.style.weight, 5);
  assert.equal(layer.toGeoJSON().features.length, 1);
  assert.match(snowplow.legendSwatch(snowplow.legendItems().find(item => item.label === 'Unplowed')),
    /stroke="#ff5757"[\s\S]*stroke-width="6"/);
  const plowed = callback();
  requests[2].respond(collection(street('Plowed')));
  await plowed;
  assert.deepEqual(layer.getLayers(), [road]);
  assert.equal(road.style.dashOffset, null);
  assert.equal(road.style.dashArray, null);
});

test('unplowed backing remains above drivability outlines when created or refreshed', async () => {
  const { layer, requests, timers, snowplow } = harness();
  const preview = snowplow.createPreview(collection(street('Unplowed', 'Road', 'Icy')));
  const previewItems = preview.getLayers();
  const background = previewItems.findIndex(item => item.snowplowBackground);
  const outline = previewItems.findIndex(item => item.snowplowDrivabilityOutline);
  assert.ok(background >= 0 && background < outline, 'backing must be added before bring-to-back outlines');

  layer.events.add();
  requests[0].respond(collection(street('Plowed', 'Road', 'Icy')));
  await flush();
  const refresh = [...timers.values()][0].callback();
  requests[1].respond(collection(street('Unplowed', 'Road', 'Icy')));
  await refresh;
  assert.ok(layer.getLayers().filter(item => item.snowplowDrivabilityOutline)
    .every(item => item.backCalls === 1), 'outlines must be restacked after a new backing is added');
});

test('snowplow feed renders all mapped statuses and the legend uses the same styles', async () => {
  const { config, layer, requests } = harness();
  layer.events.add();
  assert.equal(requests[0].url,
    'https://us-central1-pmc-cert.cloudfunctions.net/sheet-to-streetname-geojson/' +
    '1rL5mpL36_uWzgFXcMfQU1D_7SmSXSo9ndKQ7uEwBKCs' +
    '?location_column=Street&sheet=Street%20Status&range=%27Street%20Status%27%21A1%3AG');
  const statuses = [' Clear ', 'Plowed', 'Unplowed', 'Plowed', 'Cindered', 'Not serviceable',
    'unrecognized'];
  const features = statuses.map(status => street(status, '<Fixture & Road>'));
  features[3].properties.Driveability = 'Icy';
  features[0].properties.Plowed = '2/18/2026';
  features[0].properties['Date Cindered'] = 'N/A';
  features[0].properties.Time = '15:30';
  features[1].geometry = { type: 'MultiLineString', coordinates: [features[1].geometry.coordinates] };
  const unmapped = street('Unplowed', ' <No Line & Road> ');
  unmapped.geometry = null;
  requests[0].respond(collection(...features, unmapped));
  await flush();
  const roads = layer.getLayers().slice(0, statuses.length);
  assert.deepEqual(roads.map(road => road.tooltip.markup.textContent), [
    '<Fixture & Road> - Clear - Drivability: Unknown - Cindered: Unknown',
    '<Fixture & Road> - Plowed - Drivability: Unknown - Cindered: Unknown',
    '<Fixture & Road> - Unplowed - Drivability: Unknown - Cindered: Unknown',
    '<Fixture & Road> - Plowed - Drivability: Icy - Cindered: Unknown',
    '<Fixture & Road> - Cindered - Drivability: Unknown - Cindered: Yes',
    '<Fixture & Road> - Not serviceable - Drivability: Unknown - Cindered: Unknown',
    '<Fixture & Road> - Unknown status - Drivability: Unknown - Cindered: Unknown'
  ]);
  assert.deepEqual(roads.map(road => road.style.label),
    ['Clear', 'Plowed', 'Unplowed', 'Plowed', 'Cindered', 'Not serviceable', 'Unknown status']);
  assert.equal(roads[5].style.color, '#000000');
  assert.equal(roads[5].style.className, 'snowplow-road snowplow-road-outline');
  assert.equal(roads[0].style.color, '#009e73');
  assert.equal(roads[1].style.color, '#003b8e');
  assert.equal(roads[2].style.color, '#8b0000');
  assert.equal(roads[2].style.weight, roads[1].style.weight);
  assert.equal(config.legendItems[2].weight, roads[2].style.weight);
  assert.ok(roads[2].style.weight > roads[0].style.weight, 'unplowed must be wider than clear');
  assert.equal(new Set(roads.slice(0, 3).map(road => road.style.color)).size, 3);
  assert.equal(roads[0].style.dashArray, null);
  assert.equal(roads[1].style.dashArray, null);
  assert.equal(roads[1].style.weight, 5);
  assert.ok(roads[1].style.weight > roads[0].style.weight, 'plowed must be wider than clear');
  assert.equal(roads[2].style.dashArray, '16 4');
  assert.equal(roads[2].style.dashOffset, '8');
  assert.equal(roads[2].style.lineCap, 'butt');
  assert.equal(config.legendItems[2].dashArray, '16 4');
  assert.equal(config.legendItems[2].dashOffset, '8');
  assert.equal(roads[1].style.color, roads[4].style.color);
  assert.equal(roads[4].style.dashArray, '1 8');
  assert.equal(roads[3].style.color, '#003b8e');
  assert.equal(roads[3].style.weight, 5);
  assert.equal(layer.getLayers().find(item => item.snowplowDrivabilityOutline).style.color, '#8bdcf0');
  assert.equal(roads[3].style.dashArray, null);
  assert.equal(roads[6].style.color, '#808080');
  assert.equal(roads[6].style.weight, 2);
  assert.equal(roads[6].style.dashArray, '12 6');
  assert.deepEqual(roads.map(road => road.style.color), roads.map(road => {
    const label = road.style.label === 'Cindered' ? 'Cindered (status only)' : road.style.label;
    return config.legendItems.find(item => item.label === label).color;
  }));
  const popupText = road => road.popup.children.flatMap(child =>
    typeof child === 'string' ? [child] : child.tag === 'strong' ? [child.textContent] : []);
  assert.deepEqual(popupText(roads[0]), [
    '<Fixture & Road>', 'Status:', ' Clear', 'Drivability:', ' Unknown', 'Cindered:', ' Unknown', 'Date plowed:', ' 2/18/2026',
    'Date cindered:', ' N/A', 'Time updated:', ' 15:30'
  ]);
  assert.deepEqual(popupText(roads[1]), ['<Fixture & Road>', 'Status:', ' Plowed', 'Drivability:', ' Unknown', 'Cindered:', ' Unknown']);
  assert.equal(config.legendNotice(), '');
  assert.equal(config.loadWarning.summary, 'Street geometry unavailable for 1 street.');
  assert.deepEqual(Array.from(config.loadWarning.unmappedStreets), ['<No Line & Road>']);
  assert.equal(config.showInLegend, true);
});

test('drivability is independent of plow status and renders separate icy and hazardous treatments', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  const ok = street('Plowed', 'OK Road', 'OK');
  const icy = street('Unplowed', 'Icy Road');
  icy.properties.Driveability = 'Icy';
  const hazardous = street('Clear', 'Hazard Road', 'Hazardous');
  requests[0].respond(collection(ok, icy, hazardous));
  await flush();

  const items = layer.getLayers();
  const roads = items.filter(item => item.feature && !item.snowplowDecorative);
  assert.deepEqual(roads.map(road => [road.style.label, road.style.color]),
    [['Plowed', '#003b8e'], ['Unplowed', '#8b0000'], ['Clear', '#009e73']]);
  const outlines = items.filter(item => item.snowplowDrivabilityOutline);
  assert.deepEqual(outlines.map(item => [item.feature.properties.Street, item.style.color, item.style.weight]),
    [['Icy Road', '#8bdcf0', 9], ['Hazard Road', '#d55e00', 9],
      ['Icy Road', '#003b8e', 13], ['Hazard Road', '#8b3800', 13]]);
  assert.equal(outlines.some(item => item.feature.properties.Street === 'OK Road'), false);
  const warnings = items.filter(item => item.snowplowDecorative && !item.feature && item.getLayers);
  assert.equal(warnings.length, 2);
  const map = { project: ([latitude, longitude]) => ({ x: longitude, y: latitude }),
    unproject: ([x, y]) => [y, x], on() {}, off() {} };
  warnings.forEach(warning => warning.emit('add', map));
  assert.match(warnings[0].getLayers()[0].icon.html, /fill="#003b8e" stroke="#003b8e"/);
  assert.match(warnings[0].getLayers()[0].icon.html, /y="18" fill="#ffffff" font-size="12"[^>]*>❄<\/text>/);
  assert.match(warnings[1].getLayers()[0].icon.html, /fill="#facc15"/);
  assert.equal(roads[0].tooltip.markup.textContent, 'OK Road - Plowed - Drivability: OK - Cindered: Unknown');
});

test('independent cindering decorates every road status without replacing its base stroke', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  const features = ['Clear', 'Plowed', 'Unplowed', 'Plowed', 'Not Servicable'].map(status => ({
    ...street(status), properties: { Street: 'Fixture Road', Status: status, Cindered: ' yes ',
      'Date Plowed': '12/28/2026', 'Date Cindered': '12/29/2026', Time: '09:57AM' }
  }));
  features[3].properties.Drivability = 'Hazardous';
  requests[0].respond(collection(...features));
  await flush();
  const roads = layer.getLayers();
  assert.ok(roads.slice(0, 5).every(road => road.tooltip.markup.textContent.endsWith('Cindered: Yes')));
  assert.deepEqual(roads.slice(0, 5).map(road => road.style.label),
    ['Clear', 'Plowed', 'Unplowed', 'Plowed', 'Not serviceable']);
  assert.deepEqual(roads.slice(0, 5).map(road => road.style.color),
    ['#009e73', '#003b8e', '#8b0000', '#003b8e', '#000000']);
  const background = roads.find(road => road.snowplowBackground);
  assert.equal(background.style.color, '#ff5757');
  assert.equal(background.style.weight, 6);
  roads.splice(roads.indexOf(background), 1);
  const border = roads.find(road => road.snowplowDrivabilityBorder);
  assert.equal(border.style.color, '#8b3800');
  roads.splice(roads.indexOf(border), 1);
  assert.equal(roads.length, 17);
  const [trail] = roads.splice(roads.findIndex(road => road.snowplowDecorative && !road.style), 1);
  assert.equal(trail.snowplowDecorative, true);
  assert.ok(roads.slice(6, 11).every(road => road.style.color === '#ffffff' && road.style.weight === 7
    && road.style.dashArray === '0 20' && road.style.dashOffset === '0'));
  assert.ok(roads.slice(11).every(road => road.style.color === '#5C3E3C' && road.style.weight === 4
    && road.style.dashArray === '0 20' && road.style.lineCap === 'round' && road.style.dashOffset === '0'));
  const unplowed = roads[2].style;
  const [dash, gap] = unplowed.dashArray.split(' ').map(Number);
  const cinder = roads[12].style;
  const repeat = Number(cinder.dashArray.split(' ')[1]);
  for (let index = 1; index <= 10; index++) {
    const dotPosition = index * repeat - Number(cinder.dashOffset);
    const dashCenter = index * (dash + gap) - Number(unplowed.dashOffset) + dash / 2;
    assert.equal(dotPosition, dashCenter, 'each cinder dot must stay centered on an unplowed dash');
  }
  assert.ok(roads.slice(5).every(road => !road.popup));
  const text = roads[0].popup.children.map(child => typeof child === 'string' ? child : child.textContent || '').join(' ');
  assert.match(text, /Cindered:  Yes/);
  assert.match(text, /Date plowed:  12\/28\/2026/);
  assert.match(text, /Date cindered:  12\/29\/2026/);
});

test('icy warning triangles are evenly spaced in pixels and respace after zoom', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  const long = street('Plowed', 'Fixture Road', 'Icy');
  long.geometry.coordinates = [[0, 0], [150, 0]];
  const short = street('Plowed', 'Fixture Road', 'Icy');
  short.geometry = { type: 'MultiLineString', coordinates: [[[0, 1], [4, 1]], [[10, 1], [20, 1]]] };
  requests[0].respond(collection(long, short));
  await flush();
  const trail = layer.getLayers().at(-1);
  let scale = 1;
  let onZoom = null;
  const map = {
    project: ([latitude, longitude]) => ({ x: longitude * scale, y: latitude * scale }),
    unproject: ([x, y]) => [y / scale, x / scale],
    on: (event, callback) => { onZoom = callback; },
    off: () => { onZoom = null; }
  };
  const positions = () => trail.getLayers().map(marker => Array.from(marker.position));
  trail.emit('add', map);
  assert.deepEqual(positions(), [[0, 25], [0, 75], [0, 125], [1, 15]]);
  scale = 0.5;
  onZoom();
  assert.deepEqual(positions(), [[0, 75], [1, 15]]);
  trail.emit('remove', map);
  assert.equal(onZoom, null);
});

test('decorated roads export one feature per street from the live layer', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  const treated = street('Plowed', 'Treated Road', 'Hazardous');
  treated.properties.Cindered = 'YES';
  requests[0].respond(collection(treated, street('Clear', 'Base Road')));
  await flush();
  assert.ok(layer.getLayers().length > 2);
  assert.deepEqual(Array.from(layer.toGeoJSON().features, feature => feature.properties.Street),
    ['Treated Road', 'Base Road']);
});

test('NO, missing and invalid cindering never acquire gritty dots from dates or a legacy status', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  const values = ['NO', '', 'maybe', undefined];
  const features = values.map(value => {
    const feature = street('Plowed');
    feature.properties['Date Cindered'] = '12/29/2026';
    if (value !== undefined) feature.properties.Cindered = value;
    return feature;
  });
  const legacy = street('Cindered');
  legacy.properties.Cindered = 'NO';
  requests[0].respond(collection(...features, legacy));
  await flush();
  const roads = layer.getLayers();
  assert.equal(roads.length, 5);
  assert.equal(roads[4].style.label, 'Unknown status');
  assert.deepEqual(roads.map(road => road.tooltip.markup.textContent.split('Cindered: ')[1]),
    ['No', 'Unknown', 'Unknown', 'Unknown', 'No']);
  assert.notEqual(roads[4].style.dashArray, '1 8');
  const treatments = roads.map(road => road.popup.children.findIndex(child => child.textContent === 'Cindered:'))
    .map((index, roadIndex) => roads[roadIndex].popup.children[index + 1]);
  assert.deepEqual(treatments, [' No', ' Unknown', ' Unknown', ' Unknown', ' No']);
});

test('refresh updates an icy and cindered road without replacing its geometry', async () => {
  const { config, layer, requests, timers, errors, document } = harness();
  layer.events.add();
  const icy = street('Plowed', 'Treated Road', 'Icy');
  icy.properties.Cindered = 'YES';
  requests[0].respond(collection(icy));
  await flush();
  const decorations = layer.getLayers().filter(road => road.snowplowDecorative);
  assert.ok(decorations.some(road => typeof road.getElement !== 'function'));
  assert.deepEqual(decorations.filter(road => road.snowplowDrivabilityOutline).map(road => road.style.color),
    ['#8bdcf0', '#003b8e']);
  const road = layer.getLayers()[0];
  assert.equal(road.tooltip.markup.textContent, 'Treated Road - Plowed - Drivability: Icy - Cindered: Yes');
  assert.equal(document.activeElement, null);

  const { callback } = [...timers.values()].find(timer => timer.interval === 60000);
  const changed = callback();
  requests[1].respond(collection(street('Plowed', 'Treated Road', 'Hazardous')));
  await changed;
  assert.deepEqual(layer.getLayers().filter(item => item.snowplowDrivabilityOutline).map(item => item.style.color),
    ['#d55e00', '#8b3800']);
  const refreshed = callback();
  requests[2].respond(collection(street('Clear', 'Treated Road')));
  await refreshed;

  assert.deepEqual(errors, []);
  assert.equal(config.loadWarning.summary, '');
  assert.equal(layer.getLayers().length, 1);
  assert.equal(layer.getLayers()[0], road);
  assert.equal(layer.getLayers()[0].style.label, 'Clear');
  assert.equal(road.tooltip.markup.textContent, 'Treated Road - Clear - Drivability: Unknown - Cindered: Unknown');
  assert.equal(document.activeElement, null);
});

test('a cindering-only refresh updates the tooltip without replacing the road', async () => {
  const { layer, requests, timers } = harness();
  layer.events.add();
  const original = street('Plowed', 'Updated Road');
  original.properties.Cindered = 'NO';
  requests[0].respond(collection(original));
  await flush();
  const road = layer.getLayers()[0];
  assert.equal(road.tooltip.markup.textContent, 'Updated Road - Plowed - Drivability: Unknown - Cindered: No');

  const { callback } = [...timers.values()][0];
  const refreshed = callback();
  const updated = street('Plowed', 'Updated Road');
  updated.properties.Cindered = 'YES';
  requests[1].respond(collection(updated));
  await refreshed;
  assert.equal(layer.getLayers()[0], road);
  assert.equal(road.tooltip.markup.textContent, 'Updated Road - Plowed - Drivability: Unknown - Cindered: Yes');
});

test('poll refresh preserves the focused road path', async () => {
  const { layer, requests, timers, document } = harness();
  layer.events.add();
  const feature = street('Unplowed', 'Focused Road');
  requests[0].respond(collection(feature));
  await flush();
  const oldRoad = layer.getLayers()[0];
  oldRoad.path.focus();
  assert.equal(document.activeElement, oldRoad.path);

  const { callback } = [...timers.values()].find(timer => timer.interval === 60000);
  const refreshed = callback();
  requests[1].respond(collection(street('Unplowed', 'Focused Road')));
  await refreshed;
  const newRoad = layer.getLayers()[0];
  assert.equal(newRoad, oldRoad);
  assert.equal(document.activeElement, newRoad.path);
});

test('refresh updates styles, details, and decorations while retaining geometry and reconciling streets', async () => {
  const { layer, requests, timers } = harness();
  layer.events.add();
  const original = street('Cindered', 'Kept Road');
  requests[0].respond(collection(original, street('Clear', 'Removed Road')));
  await flush();
  const road = layer.getLayers()[0];
  const originalGeometry = road.feature.geometry;
  road.events.add();
  const { callback } = [...timers.values()][0];
  const changed = street('Plowed', 'Kept Road', 'Icy');
  changed.geometry.coordinates = [[-119.2, 34.8], [-119.1, 34.9]];
  changed.properties.Cindered = 'YES';
  changed.properties.Time = '10:30';
  const refreshed = callback();
  requests[1].respond(collection(changed, street('Clear', 'New Road')));
  await refreshed;
  const layers = layer.getLayers();
  assert.equal(layers.find(item => item.feature?.properties.Street === 'Kept Road' && !item.snowplowDecorative), road);
  assert.equal(road.feature.geometry, originalGeometry);
  assert.equal(road.style.label, 'Plowed');
  assert.equal(road.style.dashArray, null);
  assert.match(road.path.attributes['aria-label'], /Time updated: 10:30/);
  assert.match(road.popup.children.map(item => typeof item === 'string' ? item : item.textContent || '').join(' '), /10:30/);
  assert.equal(layers.filter(item => item.snowplowDecorative && item.feature === road.feature &&
    !item.snowplowDrivabilityOutline).length, 2);
  assert.ok(layers.some(item => item.snowplowDecorative && !item.feature));
  assert.ok(layers.some(item => item.feature?.properties.Street === 'New Road'));
  assert.ok(!layers.some(item => item.feature?.properties.Street === 'Removed Road'));
  assert.equal(layer.toGeoJSON().features.find(feature => feature.properties.Street === 'Kept Road').geometry, originalGeometry);

  const unchanged = callback();
  requests[2].respond(collection(changed, street('Clear', 'New Road')));
  await unchanged;
  assert.equal(road.styleUpdates, 1);
  assert.deepEqual(layer.getLayers(), layers);

  const outline = callback();
  requests[3].respond(collection(street('Not serviceable', 'Kept Road')));
  await outline;
  assert.equal(road.path.classList['snowplow-road-outline'], true);
  assert.equal(layer.getLayers().length, 1);
  const clear = callback();
  requests[4].respond(collection(street('Clear', 'Kept Road')));
  await clear;
  assert.equal(road.path.classList['snowplow-road-outline'], false);
});

test('duplicate street names keep distinct road paths in feed order', async () => {
  const { layer, requests, timers } = harness();
  layer.events.add();
  requests[0].respond(collection(street('Clear', 'Same Road'), street('Plowed', 'Same Road')));
  await flush();
  const [first, second] = layer.getLayers();
  const { callback } = [...timers.values()][0];
  const refreshed = callback();
  requests[1].respond(collection(street('Unplowed', 'Same Road'), street('Clear', 'Same Road')));
  await refreshed;
  assert.deepEqual(layer.getLayers().filter(road => !road.snowplowDecorative), [first, second]);
  assert.equal(first.style.label, 'Unplowed');
  assert.equal(second.style.label, 'Clear');
});
test('roads expose textual details and open and close popups with the keyboard without trapping navigation', async () => {
  const { layer, requests, documentEvents, map } = harness();
  let mapWidth = 320;
  let resize;
  map.getSize = () => ({ x: mapWidth });
  map.on = (event, callback) => { if (event === 'resize') resize = callback; };
  map.off = (event, callback) => { if (event === 'resize' && resize === callback) resize = undefined; };
  layer.events.add();
  const feature = street('Unplowed', '<Test Road>');
  feature.properties.Cindered = 'YES';
  requests[0].respond(collection(feature));
  await flush();
  const road = layer.getLayers()[0];
  road._map = map;
  road.events.add();
  assert.equal(road.tooltip.markup.textContent, '<Test Road> - Unplowed - Drivability: Unknown - Cindered: Yes');
  assert.equal(road.tooltip.options.sticky, true);
  assert.notEqual(road.tooltip.options.permanent, true);
  road.events.tooltipopen();
  assert.equal(road.tooltip.element.style.maxWidth, '140px');
  mapWidth = 600;
  resize();
  assert.equal(road.tooltip.element.style.maxWidth, '280px');
  documentEvents.get('keydown')({ key: 'Tab' });
  assert.notEqual(road.tooltipClosed, true);
  documentEvents.get('keydown')({ key: 'Escape' });
  assert.equal(road.tooltipClosed, true);
  road.events.tooltipclose();
  assert.equal(documentEvents.has('keydown'), false);
  assert.equal(resize, undefined);
  road.tooltipClosed = false;
  assert.equal(road.path.attributes.tabindex, '0');
  assert.equal(road.path.attributes.role, 'button');
  assert.match(road.path.attributes['aria-label'],
    /<Test Road>\. Status: Unplowed\. Drivability: Unknown\. Cindered: Yes/);
  for (const key of ['Enter', ' ', 'Escape', 'Tab', 'ArrowRight']) {
    let prevented = false;
    let stopped = false;
    road.path.onkeydown({ key, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    assert.equal(prevented, ['Enter', ' ', 'Escape'].includes(key));
    assert.equal(stopped, prevented);
    if (key === 'Enter' || key === ' ') assert.equal(road.popupOpen, true);
    if (key === 'Escape') {
      assert.equal(road.popupOpen, false);
      assert.equal(road.tooltipClosed, true);
    }
  }
});

test('road styles distinguish clear and unknown patterns and meet graphical contrast on white backing', async () => {
  const { layer, requests } = harness();
  layer.events.add();
  requests[0].respond(collection(...['Clear', 'Plowed', 'Unplowed', 'Unknown'].map(status => street(status))));
  await flush();
  const roads = layer.getLayers().filter(road => !road.snowplowDecorative);
  assert.equal(new Set(roads.map(road => `${road.style.weight}:${road.style.dashArray || 'solid'}`)).size, 4);
  const luminances = new Map();
  const background = layer.getLayers().find(road => road.snowplowBackground);
  for (const road of [...roads, { style: { ...background.style, label: 'Unplowed background' } }]) {
    const rgb = road.style.color.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    luminances.set(road.style.label, luminance);
    assert.ok(1.05 / (luminance + 0.05) >= 3, `${road.style.label} must contrast at least 3:1 against its backing`);
    assert.match(road.style.className, /snowplow-road/);
  }
  const clear = luminances.get('Clear');
  const plowed = luminances.get('Plowed');
  assert.ok((Math.max(clear, plowed) + 0.05) / (Math.min(clear, plowed) + 0.05) >= 3,
    'Clear and Plowed must contrast at least 3:1 with each other');
  assert.ok((luminances.get('Unplowed background') + 0.05) / (luminances.get('Unplowed') + 0.05) >= 3,
    'Unplowed dashes must contrast at least 3:1 against their background');
});

test('public map links to source street data without creating a street table', async () => {
  const { requests, streetDetails } = harness({ publicPage: true });
  requests[0].respond(collection(street('Clear')));
  await flush();
  assert.equal(streetDetails.children.length, 0);
  assert.doesNotMatch(publicHtml, /id="snowplow-streets"/);
  assert.match(publicHtml, /View the source street status spreadsheet/);
});

test('public map honors reduced-motion preferences without disabling zoom controls', () => {
  const { mapOptions } = harness({ publicPage: true, reducedMotion: true });
  assert.equal(mapOptions.zoomAnimation, false);
  assert.equal(mapOptions.fadeAnimation, false);
  assert.equal(mapOptions.markerZoomAnimation, false);
  assert.notEqual(mapOptions.zoomControl, false);
});

test('prototype street table keeps drivability separate from plow status and cindering', () => {
  const { snowplow } = harness();
  const features = ['Plowed', 'Clear', 'Unplowed', 'Clear'].map((Status, index) => ({
    ...street(Status), properties: { Street: '<Fixture Road>', Status,
      Cindered: ['YES', 'NO', 'maybe', ''][index], 'Date Plowed': '12/29/2026' }
  }));
  features[3].properties.Driveability = 'Hazardous';
  const rows = snowplow.streetTable(collection(...features)).children[2].children;
  const plowed = rows[0].children[1];
  const cindered = rows[0].children[3];
  assert.equal(plowed.textContent, 'Plowed');
  assert.equal(plowed.children[0].className, 'fa-solid fa-snowplow');
  assert.equal(cindered.textContent, 'Yes');
  assert.equal(cindered.children[0].className, 'fa-solid fa-check');
  assert.equal(plowed.children[0].attributes['aria-hidden'], 'true');
  assert.equal(cindered.children[0].attributes['aria-hidden'], 'true');
  assert.equal(rows[1].children[1].textContent, 'Clear');
  assert.equal(rows[1].children[1].children[0].className, 'fa-solid fa-check');
  assert.equal(rows[1].children[1].children[0].attributes['aria-hidden'], 'true');
  assert.ok(rows.slice(1).every(row => !row.children[3].children.length));
  assert.equal(rows[2].children[1].children.length, 0);
  assert.equal(rows[3].children[1].textContent, 'Clear');
  assert.equal(rows[3].children[2].textContent, 'Hazardous');
  assert.equal(rows[3].children[2].children[0].className, 'fa-solid fa-triangle-exclamation');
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

test('snowplow polling follows the chosen interval, including off', async () => {
  const { config, layer, requests, timers } = harness();
  const intervals = () => [...timers.values()].map(timer => timer.interval);
  config.setRefreshInterval(0);
  assert.equal(requests.length, 0);
  layer.events.add();
  assert.equal(requests.length, 1);
  assert.deepEqual(intervals(), []);
  requests[0].respond(collection(street('Clear')));
  await flush();

  config.setRefreshInterval(15000);
  assert.equal(requests.length, 2);
  assert.deepEqual(intervals(), [15000]);
  requests[1].respond(collection(street('Plowed')));
  await flush();

  config.setRefreshInterval(30000);
  assert.equal(requests.length, 2);
  assert.deepEqual(intervals(), [30000]);
  config.setRefreshInterval(0);
  assert.deepEqual(intervals(), []);
  assert.throws(() => config.setRefreshInterval(-1), /Invalid snowplow refresh interval/);

  layer.events.remove();
  config.setRefreshInterval(15000);
  assert.deepEqual(intervals(), []);
  layer.events.add();
  assert.deepEqual(intervals(), [15000]);
});

test('public map polls every minute and keeps the road-style legend visible across feed states', async () => {
  const { layer, chpLayer, requests, timers, legend, status } = harness({ publicPage: true });
  const { callback, interval } = [...timers.values()].find(timer => timer.interval === 60000);
  assert.equal(timers.size, 2);
  assert.ok([...timers.values()].some(timer => timer.interval === 300000));
  assert.equal(interval, 60000);
  assert.equal(requests.length, 1);
  const feedUrl = new URL(requests[0].url);
  assert.equal(feedUrl.pathname, '/sheet-to-streetname-geojson/1rL5mpL36_uWzgFXcMfQU1D_7SmSXSo9ndKQ7uEwBKCs');
  assert.equal(feedUrl.searchParams.get('sheet'), 'Street Status');
  assert.equal(feedUrl.searchParams.get('range'), "'Street Status'!A1:G");
  assert.match(status.textContent, /Loading street status/);
  const labels = ['Clear', 'Plowed', 'Unplowed', 'Cindered (status only)',
    'Cindered (dots over any status)', 'Not serviceable', 'Unknown status', 'Icy', 'Hazardous'];
  assert.deepEqual(legend.slice(0, 9).map(item => item.children[0]), labels);
  assert.equal(legend[9].children[1], 'CHP incident');
  assert.match(legend[4].innerHTML, /stroke-dasharray="0 20"/);
  assert.match(legend[7].innerHTML, /fill="#003b8e" stroke="#003b8e"/);
  assert.match(legend[7].innerHTML, /y="18" fill="#ffffff" font-size="12"[^>]*>❄<\/text>/);
  assert.match(legend[8].innerHTML, /fill="#facc15"/);
  assert.match(legend[4].innerHTML, /stroke-linecap="round"/);
  assert.match(legend[4].innerHTML, /height="18"/);
  assert.match(legend[4].innerHTML, /stroke="#5C3E3C" stroke-width="4"/);
  assert.doesNotMatch(legend[4].innerHTML, /stroke="#5C3E3C" stroke-width="3"/);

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
  assert.deepEqual(legend.slice(0, 9).map(item => item.children[0]), labels);

  const recovered = callback();
  requests[2].respond(collection());
  await recovered;
  assert.equal(status.textContent, 'No streets reported.');
  assert.equal(layer.getLayers().length, 0);
  assert.deepEqual(legend.slice(0, 9).map(item => item.children[0]), labels);
});

test('public map lists unmapped street names apart from the status line until they resolve', async () => {
  const { requests, timers, status, missing, missingSummary, missingNames } = harness({ publicPage: true });
  const { callback } = [...timers.values()].find(timer => timer.interval === 60000);
  const unmapped = name => ({ ...street('Clear', name), geometry: null });

  requests[0].respond(collection(street('Clear'), unmapped('First Street'), unmapped('<Second> Street')));
  await flush();
  assert.equal(missing.hidden, false);
  assert.equal(missingSummary.textContent, 'Street geometry unavailable for 2 streets.');
  assert.equal(missingNames.textContent, 'First Street, <Second> Street');
  assert.doesNotMatch(status.textContent, /geometry unavailable/);

  const resolved = callback();
  requests[1].respond(collection(street('Clear')));
  await resolved;
  assert.equal(missing.hidden, true);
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
  assert.equal(legend.length, 10);
  assert.match(legend[7].innerHTML, /<path d="M12 3 22 21H2Z" fill="#003b8e"/);
  assert.match(legend[8].innerHTML, /<path d="M12 3 22 21H2Z" fill="#facc15"/);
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
