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
