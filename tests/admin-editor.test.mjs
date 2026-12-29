import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { contentKey, validateCatalog } from '../assets/map-defaults.mjs';

const source = readFileSync(new URL('../admin/admin.mjs', import.meta.url), 'utf8');
const baseline = JSON.parse(readFileSync(new URL('../assets/disaster-modes.json', import.meta.url), 'utf8'));

function declaration(name) {
  const match = source.match(new RegExp(`^(?:async )?function ${name}\\([^]*?^}`, 'm'));
  assert.ok(match, `Missing ${name}`);
  return match[0];
}

function harness(startMapEditor) {
  const nodes = new Map();
  const node = () => ({
    disabled: false, hidden: false, textContent: '', value: '',
    add() {}, replaceChildren() {}
  });
  const byId = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const context = vm.createContext({
    byId, baseline, contentKey, validateCatalog, structuredClone, setTimeout: () => 1,
    Option: class Option {}, draft: new Map(), generation: 1, session: null,
    loadedCatalog: null, mapEditor: null, editorReady: false, publishing: false,
    config: {}, defaultMode: node(), editMode: node(), editSheets: node(),
    reviewDraft: node(), publish: node(), publishStatus: node(), status: node(),
    editor: node(), signIn: node(), signOut: node(), editorMapStatus: node(), review: node(),
    verifyAdminAccess: async () => ({ canEdit: true }),
    readCatalogForEditing: async () => ({ catalog: structuredClone(baseline), etag: 'etag' }),
    renderSheetList() {}, renderDisplayControls() {}, startMapEditor,
    closeEditor() { throw new Error('Unexpected close'); },
    window: { confirm() { throw new Error('Unexpected confirmation'); } },
    publishCatalog() { throw new Error('Unexpected publish'); }
  });
  vm.runInContext(['openEditor', 'reviewDraftChanges', 'showDraftReview', 'publishDraft']
    .map(declaration).join('\n'), context);
  return context;
}

test('editor load failure disables review and publish and both handlers fail closed', async () => {
  let rejectLoad;
  const app = harness(() => new Promise((resolve, reject) => { rejectLoad = reject; }));
  const opening = app.openEditor({ access_token: 'token', expires_in: 60 }, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.reviewDraft.disabled, true);
  assert.equal(app.publish.disabled, true);
  rejectLoad(new Error('map failed'));
  await opening;
  assert.equal(app.reviewDraft.disabled, true);
  assert.equal(app.publish.disabled, true);
  assert.match(app.editorMapStatus.textContent, /Review and publishing are unavailable/);

  app.showDraftReview();
  assert.match(app.byId('draft-status').textContent, /unavailable/);
  await app.publishDraft();
  assert.match(app.byId('draft-status').textContent, /unavailable/);
});

test('an editor without layer registries cannot enable review or publish', async () => {
  const app = harness(async () => { app.mapEditor = {}; });
  await app.openEditor({ access_token: 'token', expires_in: 60 }, 1);
  assert.equal(app.reviewDraft.disabled, true);
  assert.equal(app.publish.disabled, true);
  assert.match(app.editorMapStatus.textContent, /layer registry/);
  await app.publishDraft();
  assert.match(app.byId('draft-status').textContent, /unavailable/);
});

test('review and publish require a ready registry and reject unknown layer names', async () => {
  const app = harness(async () => {
    app.mapEditor = { baseLayerNames: ['Streets'], thirdPartyLayerNames: ['Known overlay'] };
  });
  await app.openEditor({ access_token: 'token', expires_in: 60 }, 1);
  assert.equal(app.reviewDraft.disabled, false);
  assert.equal(app.publish.disabled, false);
  const mode = app.draft.values().next().value;
  mode.preset.baseLayer = 'Unknown basemap';
  app.showDraftReview();
  assert.match(app.byId('draft-status').textContent, /unknown basemap/);
  await app.publishDraft();
  assert.match(app.byId('draft-status').textContent, /unknown basemap/);

  delete mode.preset.baseLayer;
  mode.preset.enabledThirdPartyLayers = ['Unknown overlay'];
  app.showDraftReview();
  assert.match(app.byId('draft-status').textContent, /unknown overlay/);
  await app.publishDraft();
  assert.match(app.byId('draft-status').textContent, /unknown overlay/);

  app.mapEditor = null;
  app.showDraftReview();
  assert.match(app.byId('draft-status').textContent, /unavailable/);
  await app.publishDraft();
  assert.match(app.byId('draft-status').textContent, /unavailable/);
});
