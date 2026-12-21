import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/**
 * Loads an actual top-level app function, failing if its declaration is missing.
 * @param {string} name App function to extract.
 * @returns {string} The complete declaration, never a copied implementation.
 */
function declaration(name) {
  const match = html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app declaration: ${name}`);
  return match[0];
}

/**
 * Loads the category source helpers in an isolated JavaScript context.
 * @returns {object} VM context with the real category helpers.
 */
function harness() {
  const context = vm.createContext({
    Array, Map, Set, Math, Number, Object, String, Error,
    ICON_OPTIONS: [
      { fa: 'fa-solid fa-location-dot', label: 'Pin' },
      { fa: 'fa-solid fa-fire', label: 'Fire' }
    ],
    COLOR_PALETTE: ['#123456', '#abcdef'],
    normalizeHexColor: value => {
      const match = typeof value === 'string' && /^#[0-9a-f]{6}$/i.exec(value);
      return match ? match[0].toLowerCase() : null;
    }
  });
  vm.runInContext([
    'sheetsRgbToHex', 'sheetsCellCategoryColor', 'normalizeCategorySource',
    'parseGoogleSheetsBootstrap', 'parseGoogleSheetsColumnChipPalette',
    'parseGoogleSheetsChipPalette', 'updateCategoryOptions',
    'replaceCategoryOptionsFromSheet', 'setSheetCategorySource',
    'syncSheetSourcedCategories', 'getUniqueColumnValues', 'ensureCategoryOptionsFromRows'
  ].map(declaration).join('\n'), context);
  return context;
}

const icon = { fa: 'fa-solid fa-people-group', label: 'Field Teams' };

function dropdownValidation(values) {
  return {
    1: 24,
    2: values.map(([value]) => [[{ 1: 0, 5: [{ 1: 0 }, [2, value]] }]]),
    6: values.map(([value, packedColor]) => [
      [{ 2: [2, value] }],
      [2, packedColor],
      [2, 0]
    ])
  };
}

function bootstrapForColumn(columnIndex, validation, gid = 12) {
  const validationPath = [];
  validationPath[0] = [];
  validationPath[0][3] = [];
  validationPath[0][3][3] = [];
  validationPath[0][3][3][0] = [];
  validationPath[0][3][3][0][0] = [];
  validationPath[0][3][3][0][0][0] = validation;
  const column = [columnIndex, null, [validationPath]];
  const gridModel = [];
  gridModel[3] = [];
  gridModel[3][0] = [];
  gridModel[3][0][8] = [];
  gridModel[3][0][8][2] = [column];
  return {
    gridId: gid,
    changes: { topsnapshot: [[null, JSON.stringify(gridModel)]] }
  };
}

test('parses chip colors only for the requested tab, column, and dropdown values', () => {
  const app = harness();
  const validation = dropdownValidation([
    ['Responding', 0x11734b],
    ['Available', 0xd4edbc],
    ['Recalled', 0xd0da18]
  ]);
  const bootstrap = bootstrapForColumn(7, validation, 12);
  assert.deepEqual(
    Array.from(app.parseGoogleSheetsChipPalette(bootstrap, 12, 7).values),
    ['Responding', 'Available', 'Recalled']
  );
  assert.deepEqual(
    { ...app.parseGoogleSheetsChipPalette(bootstrap, 12, 7).colors },
    { responding: '#11734b', available: '#d4edbc', recalled: '#d0da18' }
  );
  assert.deepEqual({ ...app.parseGoogleSheetsChipPalette(bootstrap, 13, 7).colors }, {});
  assert.deepEqual({ ...app.parseGoogleSheetsChipPalette(bootstrap, 12, 6).colors }, {});
});

test('malformed editor bootstrap and ambiguous dropdown palettes fall back empty', () => {
  const app = harness();
  assert.equal(app.parseGoogleSheetsBootstrap('<html>not a sheet</html>'), null);
  assert.equal(app.parseGoogleSheetsBootstrap('var bootstrapData = {"broken": };</script>'), null);
  const twoValidations = [
    dropdownValidation([['One', 0x112233]]),
    dropdownValidation([['Two', 0x445566]])
  ];
  const gridModel = [];
  gridModel[3] = [];
  gridModel[3][0] = [];
  gridModel[3][0][8] = [];
  gridModel[3][0][8][2] = [[7, null, [twoValidations.map(validation => {
    const path = [];
    path[0] = [];
    path[0][3] = [];
    path[0][3][3] = [];
    path[0][3][3][0] = [];
    path[0][3][3][0][0] = [];
    path[0][3][3][0][0][0] = validation;
    return path;
  })]]];
  const bootstrap = {
    gridId: 12,
    changes: { topsnapshot: [[null, JSON.stringify(gridModel)]] }
  };
  assert.deepEqual({ ...app.parseGoogleSheetsChipPalette(bootstrap, 12, 7).colors }, {});
});

test('cell colors ignore the default white fill and malformed colors', () => {
  const app = harness();
  const cell = backgroundColor => ({ effectiveFormat: { backgroundColor } });
  assert.equal(app.sheetsCellCategoryColor(cell({ red: 1, green: 0.5, blue: 0 })), '#ff8000');
  assert.equal(app.sheetsCellCategoryColor(cell({ red: 1, green: 1, blue: 1 })), null);
  assert.equal(app.sheetsCellCategoryColor(cell({ red: 'nope', green: 0, blue: 0 })), null);
  assert.equal(app.sheetsCellCategoryColor(null), null);
});

test('sheet-sourced categories ignore predefined styles but keep runtime toggles', () => {
  const app = harness();
  const sheet = {
    icon,
    categorySource: 'sheet',
    categoryOptions: [
      { value: 'Deployed', icon: { fa: 'fa-solid fa-fire' }, color: '#609331', visible: false },
      { value: 'Recalled', icon: { fa: 'fa-solid fa-fire' }, color: '#c9df00', visible: true }
    ]
  };
  app.replaceCategoryOptionsFromSheet(sheet, ['deployed', 'Idle', 'Deployed', ' '], {
    deployed: '#00aa00'
  });
  // Recalled is no longer in the sheet, and Deployed's predefined color is replaced.
  assert.deepEqual(Array.from(sheet.categoryOptions, option => option.value), ['deployed', 'Idle']);
  assert.equal(sheet.categoryOptions[0].color, '#00aa00');
  assert.equal(sheet.categoryOptions[0].visible, false);
  assert.equal(sheet.categoryOptions[0].icon, icon);
  // No sheet color: deterministic palette default by position.
  assert.equal(sheet.categoryOptions[1].color, '#abcdef');
});

test('switching sources stashes and restores custom categories', () => {
  const app = harness();
  const custom = [{ value: 'Deployed', icon, color: '#609331', visible: true }];
  const sheet = { icon, categorySource: 'custom', categoryOptions: custom, customCategoryOptions: null };

  app.setSheetCategorySource(sheet, 'sheet');
  assert.equal(sheet.categoryOptions.length, 0);
  app.replaceCategoryOptionsFromSheet(sheet, ['Idle'], { idle: '#00aa00' });

  app.setSheetCategorySource(sheet, 'custom');
  assert.equal(sheet.categoryOptions, custom);
  assert.equal(sheet.customCategoryOptions, null);
  assert.throws(() => app.setSheetCategorySource(sheet, 'bogus'));
});

test('late sheet refresh does not replace styles after switching back to custom', async () => {
  const app = harness();
  let finishFetch;
  app.fetchSheetCategoryDropdown = () => new Promise(resolve => { finishFetch = resolve; });
  let replaced = false;
  app.replaceCategoryOptionsFromSheet = () => { replaced = true; };
  const sheet = {
    categoryEnabled: true,
    categorySource: 'sheet',
    columnMapping: { category: 2 }
  };

  const refresh = app.syncSheetSourcedCategories(sheet, [['Category'], ['Custom']]);
  sheet.categorySource = 'custom';
  finishFetch({ values: ['From sheet'], colors: {} });
  await refresh;

  assert.equal(replaced, false);
});

test('new custom dropdown categories use the sheet icon and keep predefined styles', () => {
  const app = harness();
  const existing = { value: 'Deployed', icon: { fa: 'fa-solid fa-fire' }, color: '#609331', visible: true };
  const sheet = { icon, categoryOptions: [existing] };
  app.updateCategoryOptions(sheet, ['deployed', 'Idle']);
  assert.deepEqual(Array.from(sheet.categoryOptions, option => option.value), ['Deployed', 'Idle']);
  assert.equal(sheet.categoryOptions[0], existing);
  assert.equal(sheet.categoryOptions[1].icon, icon);
  assert.equal(sheet.categoryOptions[1].color, '#abcdef');
});

test('map row discovery uses the current sheet icon only for new categories', () => {
  const app = harness();
  const sheet = { icon, categoryEnabled: true, columnMapping: { category: 0 }, categoryOptions: [] };
  assert.equal(app.ensureCategoryOptionsFromRows(sheet, [['Category'], ['Deployed']]), true);
  assert.equal(sheet.categoryOptions[0].icon, icon);

  sheet.icon = { fa: 'fa-solid fa-house', label: 'House' };
  assert.equal(app.ensureCategoryOptionsFromRows(sheet, [['Category'], ['Deployed'], ['Idle']]), true);
  assert.deepEqual(Array.from(sheet.categoryOptions, option => option.value), ['Deployed', 'Idle']);
  assert.equal(sheet.categoryOptions[0].icon, icon);
  assert.equal(sheet.categoryOptions[1].icon, sheet.icon);
  assert.equal(sheet.categoryOptions[1].color, '#abcdef');
});
