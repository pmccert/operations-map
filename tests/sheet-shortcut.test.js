import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = ['parseGoogleSheetDetails', 'getSheetBrowserUrl'].map(name => {
  const match = html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app declaration: ${name}`);
  return match[0];
});
const getSheetBrowserUrl = vm.runInNewContext(
  `${declarations.join('\n')}\ngetSheetBrowserUrl`, { URL }
);

test('opens the configured worksheet instead of downloading its CSV', () => {
  assert.equal(
    getSheetBrowserUrl('https://docs.google.com/spreadsheets/u/1/d/example/export?format=csv#gid=42'),
    'https://docs.google.com/spreadsheets/d/example/edit?gid=42'
  );
  assert.equal(
    getSheetBrowserUrl('https://drive.google.com/file/d/example/view?gid=7&resourcekey=abc'),
    'https://docs.google.com/spreadsheets/d/example/edit?gid=7&resourcekey=abc'
  );
});

test('opens published sheets in their published web view', () => {
  assert.equal(
    getSheetBrowserUrl('https://docs.google.com/spreadsheets/u/1/d/e/published/pub?output=csv&gid=8&single=true'),
    'https://docs.google.com/spreadsheets/d/e/published/pubhtml?gid=8&single=true'
  );
});

test('offers no shortcut for missing, unsupported or unsafe sources', () => {
  for (const source of [
    '', 'not a URL', '/example.csv', 'https://example.com/example.csv',
    'data:text/csv,header', 'javascript:void(0)',
    'https://docs.google.com.example.com/spreadsheets/d/example/edit',
    'https://docs.google.com/document/d/example/edit',
    'https://docs.google.com/spreadsheets/d/e//pub',
  ]) {
    assert.equal(getSheetBrowserUrl(source), null, source);
  }
});
