import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/**
 * Extract an actual top-level app function.
 * @param {string} name Function name to extract.
 * @returns {string} The production function declaration.
 */
function declaration(name) {
  const match = html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app declaration: ${name}`);
  return match[0];
}

const abbreviations = html.match(/^  const STREET_ABBREVS = \{[^]*?^  \};/m);
assert.ok(abbreviations, 'Missing app street abbreviations');

/**
 * Loads the real address parsing, matching, and suggestion functions.
 * @returns {object} VM context with geocoderIndex and getAddressSuggestions.
 */
function harness() {
  const context = vm.createContext({
    Map,
    Set,
    Object,
    Math,
    Number,
    Array,
  });
  vm.runInContext(
    [
      abbreviations[0],
      declaration('normaliseStreet'),
      declaration('levenshtein'),
      declaration('boundedStreetPrefixDistance'),
      declaration('parseAddress'),
      declaration('buildGeocoderIndex'),
      declaration('geocode'),
      declaration('geocodeStreet'),
      declaration('getAddressSuggestions'),
    ].join('\n'),
    context,
  );
  context.addressesData = {
    '1234 Nesthorn Drive': { lat: 34.857, lon: -119.155 },
    '1235 Nesthorn Drive': { lat: 34.858, lon: -119.156 },
    '1240 Foothill Road': { lat: 34.859, lon: -119.157 },
    '15400 Nesthorn Way': { lat: 34.860, lon: -119.158 },
    '15400 North Pine Drive': { lat: 34.861, lon: -119.159 },
    '15400 Foothill Road': { lat: 34.862, lon: -119.160 },
    '15400 Pine Road': { lat: 34.863, lon: -119.161 },
    '15400 Forth Street': { lat: 34.864, lon: -119.162 },
    'Saint Bernard Drive': { lat: 34.865, lon: -119.163 },
    '2125 Saint Bernard Drive': { lat: 34.865, lon: -119.163 },
    '2126 Saint Bernard Drive': { lat: 34.866, lon: -119.164 },
    '10 North Saint John Street': { lat: 34.867, lon: -119.165 },
  };
  vm.runInContext('geocoderIndex = buildGeocoderIndex(addressesData)', context);
  return context;
}

test('address suggestions prefer exact addresses and normalize abbreviations', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("1234 Nesthorn Dr", 8)',
    context,
  );
  assert.equal(matches[0], '1234 Nesthorn Drive');
});

test('saint abbreviations match street-only and numbered suggestions', () => {
  const context = harness();
  for (const query of ['st bernard', 'st. bern', '2125 st bernard', '2125 st. bernard dr']) {
    const matches = context.getAddressSuggestions(query);
    assert.ok(matches.includes('2125 Saint Bernard Drive'), query);
  }
  assert.ok(context.getAddressSuggestions('10 N St John St').includes('10 North Saint John Street'));
});

test('geocoding expands saint prefixes while preserving street suffixes', () => {
  const context = harness();
  assert.equal(context.geocode('2125 St. Bernard Dr').canonical, '2125 Saint Bernard Drive');
  assert.equal(context.geocodeStreet('St Bernard Dr').canonical, 'Saint Bernard Drive (street center)');
  assert.equal(context.geocode('15400 Forth St').canonical, '15400 Forth Street');
  assert.equal(context.geocode('10 N St John St').canonical, '10 North Saint John Street');
});

test('address suggestions include bounded fuzzy matches for misspelled streets', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("1234 Nesthron Drive", 8)',
    context,
  );
  assert.ok(matches.includes('1234 Nesthorn Drive'));
});

test('address suggestions preserve an unfinished directional abbreviation', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("15400 N", 8)',
    context,
  );
  assert.ok(matches.includes('15400 Nesthorn Way'));
  assert.ok(matches.includes('15400 North Pine Drive'));
  assert.ok(!matches.includes('15400 Foothill Road'));
  assert.ok(!matches.includes('15400 Pine Road'));
  assert.ok(!matches.includes('15400 Forth Street'));
});

test('short street-only prefixes do not fuzzy-match unrelated addresses', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("Ne", 8)',
    context,
  );
  assert.ok(matches.includes('15400 Nesthorn Way'));
  assert.ok(!matches.includes('15400 Foothill Road'));
});

test('address suggestions fuzzy-match misspelled numbered street prefixes', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("15400 Nestorn", 8)',
    context,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(matches)), ['15400 Nesthorn Way']);
});

test('address suggestions fuzzy-match misspelled street-only prefixes', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("Nestorn", 8)',
    context,
  );
  assert.ok(matches.includes('15400 Nesthorn Way'));
});

test('fuzzy comparisons are cached per street and skip incompatible house numbers', () => {
  const context = harness();
  vm.runInContext(`
    geocoderIndex = buildGeocoderIndex({
      '15400 Nesthorn Way': { lat: 1, lon: 1 },
      '15401 Nesthorn Way': { lat: 1, lon: 1 },
      '15402 Nesthorn Way': { lat: 1, lon: 1 },
      '15500 Nesthorn Way': { lat: 1, lon: 1 },
      '99999 Skipped Lane': { lat: 1, lon: 1 }
    });
    var distanceCalls = [];
    var originalDistance = boundedStreetPrefixDistance;
    boundedStreetPrefixDistance = (input, known, maxEdits) => {
      distanceCalls.push([input, known]);
      return originalDistance(input, known, maxEdits);
    };
  `, context);

  const matches = vm.runInContext('getAddressSuggestions("154 Nestorn")', context);
  assert.deepEqual(Array.from(matches), [
    '15400 Nesthorn Way', '15401 Nesthorn Way', '15402 Nesthorn Way',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(context.distanceCalls)), [['nestorn', 'nesthorn way']]);

  vm.runInContext('distanceCalls = []', context);
  const streetMatches = vm.runInContext('getAddressSuggestions("Nestorn")', context);
  assert.deepEqual(Array.from(streetMatches), [
    '15400 Nesthorn Way', '15401 Nesthorn Way', '15402 Nesthorn Way', '15500 Nesthorn Way',
  ]);
  const calls = JSON.parse(JSON.stringify(context.distanceCalls));
  assert.equal(calls.filter(([input, street]) => input === 'nestorn' && street === 'nesthorn way').length, 1);
  assert.equal(calls.filter(([input, street]) => input === 'nestorn' && street === 'skipped lane').length, 1);
});

test('fuzzy distance caching distinguishes normalized and unfinished street tokens', () => {
  const context = harness();
  vm.runInContext(`
    geocoderIndex = buildGeocoderIndex({
      '15400 Pina Nore Road': { lat: 1, lon: 1 },
      '154001 Pina Nore Road': { lat: 1, lon: 1 }
    });
    var distanceCalls = [];
    var originalDistance = boundedStreetPrefixDistance;
    boundedStreetPrefixDistance = (input, known, maxEdits) => {
      distanceCalls.push([input, known]);
      return originalDistance(input, known, maxEdits);
    };
  `, context);

  const matches = vm.runInContext('getAddressSuggestions("15400 Pine n")', context);
  assert.deepEqual(Array.from(matches), ['15400 Pina Nore Road', '154001 Pina Nore Road']);
  assert.deepEqual(JSON.parse(JSON.stringify(context.distanceCalls)), [
    ['pine north', 'pina nore road'], ['pine n', 'pina nore road'],
  ]);
});

test('address suggestions support street-only partial text and exclude unrelated addresses', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("Foothill", 8)',
    context,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(matches)), ['1240 Foothill Road', '15400 Foothill Road']);
});

test('address suggestions honor the limit', () => {
  const context = harness();
  const matches = vm.runInContext(
    'getAddressSuggestions("123", 1)',
    context,
  );
  assert.equal(matches.length, 1);
});
