// Read-only Mil Potrero Highway conditions, drawn beside the snowplow streets on both public maps.
import { readJson } from '../assets/map-defaults.mjs';
import { buildNetwork, highwayFeatures } from './network.mjs';
import { readPublic, readRoadsConfig, readSigned, validateConditions } from './store.mjs';

const REFRESH_MS = 60000; // Highway reports are checked every minute, like street status.
const FETCH_TIMEOUT_MS = 30000; // The street feed can be slow on a cold start.

/**
 * Creates a controller that keeps the latest highway reports drawn in `group`.
 * @pre `window.SnowplowOverlay` is loaded and `group` is a Leaflet layer group or map.
 * @param {object} options `map` receives the county attribution while roads are drawn; `getToken`
 * returns the signed-in access token or null; `onStatus(message, problem)` reports each outcome.
 * @returns {{start: Function, stop: Function, refresh: Function}} `start` and `refresh` read now and
 * then every minute; `stop` cancels and removes the drawing. `refresh` does nothing while stopped.
 * @invariant A failed check keeps the last drawing and says so. Losing read access removes it.
 */
export function createHighwayLayer(group, { map, getToken = () => null, onStatus }) {
  let running = false;
  let timer = null;
  let generation = 0; // Discards the results of superseded checks.
  let network = null;
  let attribution = '';
  let layer = null;
  let drawn = '';

  function clear() {
    layer?.remove();
    layer = null;
    drawn = '';
    if (attribution) map.attributionControl.removeAttribution(attribution);
    attribution = '';
  }

  /**
   * Draws the stored highway segments, labeled by the cross streets in the current street feed.
   * @throws {Error} When either road source cannot be loaded.
   */
  async function loadNetwork(config) {
    const response = await fetch(window.SnowplowOverlay.feedUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Street feed HTTP ${response.status}`);
    const streets = await response.json();
    const source = new URL(config.highwaySegments, new URL('../assets/', import.meta.url));
    return { source, ...buildNetwork({ pmc: streets, mph: await readJson(source) }) };
  }

  async function refresh() {
    if (!running) return;
    clearTimeout(timer);
    const request = ++generation;
    try {
      const config = await readRoadsConfig();
      const token = getToken();
      if (!config.configured || (!token && !config.browserApiKey)) {
        if (request !== generation) return;
        clear();
        onStatus(config.configured
          ? 'Sign in with Google to view Mil Potrero Highway conditions.'
          : 'Mil Potrero Highway conditions are not yet available on this map.', true);
      } else {
        const conditions = token
          ? await readSigned(config.conditions, token, validateConditions)
          : await readPublic(config.conditions, config.browserApiKey, validateConditions);
        const roads = network ?? await loadNetwork(config);
        if (request !== generation) return;
        network = roads;
        const features = highwayFeatures(network, conditions);
        const signature = JSON.stringify(features);
        if (signature !== drawn) {
          const next = window.SnowplowOverlay.createPreview(features);
          layer?.remove();
          layer = next.addTo(group);
          drawn = signature;
        }
        if (!attribution) {
          const terms = document.createElement('a');
          terms.href = new URL('highway-disclaimer.txt', network.source).href;
          terms.textContent = 'terms and disclaimer';
          attribution = `Highway: Kern County Centerline Roads (${terms.outerHTML})`;
          map.attributionControl.addAttribution(attribution);
        }
        onStatus('Mil Potrero Highway conditions loaded.', false);
      }
    } catch (error) {
      if (request !== generation) return;
      console.error('Highway conditions could not be loaded.', error);
      onStatus(`Mil Potrero Highway conditions could not be loaded${layer ? '; showing the last copy' : ''}.`, true);
    }
    timer = setTimeout(refresh, REFRESH_MS);
  }

  return {
    start() {
      running = true;
      return refresh();
    },
    stop() {
      running = false;
      generation += 1;
      clearTimeout(timer);
      clear();
    },
    refresh
  };
}
