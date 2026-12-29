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
