// Regenerates the stored Mil Potrero Highway segments: node scripts/build_highway_segments.mjs
// Saved reports and detours refer to segment IDs, so run this only to move or add break points.
import { readFile, writeFile } from 'node:fs/promises';
import { buildNetwork } from '../roads/network.mjs';

const SOURCE = 'https://storage.googleapis.com/pmc-cert-stac-catalog/kern-mil-potrero-highway/';
const OUTPUT = new URL('../assets/highway-segments.geojson', import.meta.url);
const DISCLAIMER = new URL('../assets/highway-disclaimer.txt', import.meta.url);

/** Fetches `url`, throwing for any unsuccessful response. */
async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) }); // One minute allows a cold start.
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
  return response;
}

const overlay = await readFile(new URL('../assets/snowplow-overlay.js', import.meta.url), 'utf8');
const feedUrl = /const FEED_URL = '([^']+)'/.exec(overlay)?.[1];
if (!feedUrl) throw new Error('The street feed address was not found.');

const [pmc, centerline, disclaimer] = await Promise.all([
  download(feedUrl).then(response => response.json()),
  download(`${SOURCE}mil-potrero-highway.geojson`).then(response => response.json()),
  download(`${SOURCE}disclaimer.txt`).then(response => response.text())
]);
const features = [...buildNetwork({ pmc, centerline }).segments.values()]
  .filter(segment => segment.network === 'mph')
  .map(({ id, name, miles, coords }) => ({
    type: 'Feature', properties: { id, name, miles }, geometry: { type: 'LineString', coordinates: coords }
  }));
if (!features.length) throw new Error('No highway segments were produced.');

const previous = await readFile(OUTPUT, 'utf8').then(JSON.parse, error => {
  if (error.code === 'ENOENT') return { features: [] };
  throw error;
});
const ids = new Set(features.map(feature => feature.properties.id));
const dropped = previous.features.filter(feature => !ids.has(feature.properties.id)).length;

const header = '{"type":"FeatureCollection",' +
  '"attribution":"Kern County Centerline Roads; see highway-disclaimer.txt","features":[\n';
await writeFile(OUTPUT, `${header}${features.map(feature => JSON.stringify(feature)).join(',\n')}\n]}\n`);
await writeFile(DISCLAIMER, disclaimer);
console.log(`Wrote ${features.length} segments; ${dropped} previous IDs no longer exist.`);
