// Read-only Mil Potrero Highway conditions on the public snowplow map.
import { createHighwayLayer } from '../../roads/highway-layer.mjs';

const map = window.publicSnowplowMap;
const status = document.getElementById('highway-status');

if (map && window.SnowplowOverlay) {
  createHighwayLayer(map, { map, onStatus: message => { status.textContent = message; } }).start();
} else {
  status.textContent = 'Mil Potrero Highway conditions could not be loaded.';
}
