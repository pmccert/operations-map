import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = [
  /^ {2}const STREET_ABBREVS = \{[^]*?^ {2}\};/m,
  ...['normaliseStreet', 'levenshtein', 'buildGeocoderIndex', 'parseAddress', 'geocodeStreet']
    .map(name => new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))
].map(pattern => html.match(pattern)[0]).join('\n');

const app = vm.createContext({});
vm.runInContext(`${source}
  var geocoderIndex = buildGeocoderIndex({
    'Azalea Drive': { lat: 1, lon: 2 },
    '12 Azalea Drive': { lat: 3, lon: 4 },
    'Saint Anton Drive': { lat: 5, lon: 6 },
    'North Saint John Street': { lat: 7, lon: 8 }
  });`, app);

test('a street name alone resolves to its centerpoint, tolerating abbreviations and typos', () => {
  for (const query of ['Azalea Drive', 'azalea dr.', 'Azaela Drive']) {
    const match = app.geocodeStreet(query);
    assert.deepEqual([match.lat, match.lon, match.canonical], [1, 2, 'Azalea Drive (street center)'], query);
  }
});

test('a leading St. matches Saint without changing the street suffix abbreviation', () => {
  const match = app.geocodeStreet('St. Anton Dr.');
  assert.deepEqual([match.lat, match.lon, match.canonical], [5, 6, 'Saint Anton Drive (street center)']);
  const directional = app.geocodeStreet('N St John St');
  assert.deepEqual([directional.lat, directional.lon, directional.canonical], [7, 8, 'North Saint John Street (street center)']);
});

test('numbered addresses and unknown streets are not street matches', () => {
  assert.equal(app.geocodeStreet('99 Azalea Drive'), null);
  assert.equal(app.geocodeStreet('Nesthorn Drive'), null);
});
