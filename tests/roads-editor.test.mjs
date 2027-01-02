import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { EditConflictError, rebaseDetour, setDetour, validateDetours } from '../roads/store.mjs';

const source = readFileSync(new URL('../roads/roads.mjs', import.meta.url), 'utf8');
const saveFunctions = ['save', 'saveChange'].map(name => {
  const match = source.match(new RegExp(`^async function ${name}\\([^]*?^}`, 'm'));
  assert.ok(match, `Missing ${name}`);
  return match[0];
}).join('\n');

const original = {
  id: 'route', name: 'Original', tcpName: '', notes: '', segments: [{ id: 'road-a' }],
  active: false, updatedAt: '2027-01-01T00:00:00.000Z', updatedBy: 'AB'
};
const latest = {
  ...original, name: 'Other editor', updatedAt: '2027-01-01T01:00:00.000Z', updatedBy: 'CD'
};
const edit = { ...original, notes: 'My notes', updatedAt: '2027-01-01T02:00:00.000Z', updatedBy: 'AB' };

function harness({ read, choice = 'review', saveShared } = {}) {
  const nodes = new Map();
  const messages = new Map();
  const state = {
    savingDetour: false, practice: false, token: 'token', config: { detours: {} },
    detours: { version: 1, detours: [original] }, loaded: { detours: true },
    draft: { original, segments: edit.segments, waypoints: ['road-a'] }
  };
  let dialogs = 0;
  const context = vm.createContext({
    state, EditConflictError, rebaseDetour, validateDetours,
    revisions: { detours: 0 }, DOCS: { detours: { validate: validateDetours } },
    readSigned: read ?? (async () => ({ version: 1, detours: [latest] })),
    saveShared: saveShared ?? (async () => { throw new EditConflictError(['route']); }),
    askDetourConflict: async () => { dialogs += 1; return choice; },
    byId(id) {
      if (!nodes.has(id)) nodes.set(id, { value: '', focus() {} });
      return nodes.get(id);
    },
    report(key, message) { messages.set(key, message); },
    render() {}, refreshDocs() {}, expireSession() {}, confirm() { throw new Error('Unexpected confirm'); }
  });
  vm.runInContext(saveFunctions, context);
  return { context, state, nodes, messages, dialogs: () => dialogs };
}

test('conflict review merges only edits onto a successfully loaded latest detour', async () => {
  const app = harness();
  assert.equal(await app.context.save('detours', () => {}, { route: original.updatedAt }, edit), false);
  assert.equal(app.state.draft.original, latest);
  assert.equal(app.nodes.get('detour-name').value, 'Other editor');
  assert.equal(app.nodes.get('detour-notes').value, 'My notes');
  assert.equal(app.state.savingDetour, false);
});

test('save-and-activate conflict review activates the rebased latest detour', () => {
  const toActivate = {
    ...edit,
    active: true,
    activatedAt: '2027-01-01T03:00:00.000Z',
    activatedBy: 'AB'
  };
  const latestInactive = {
    ...latest,
    active: false
  };
  assert.deepEqual(
    rebaseDetour(original, latestInactive, toActivate, true),
    {
      ...latestInactive,
      name: 'Other editor',
      updatedAt: toActivate.updatedAt,
      updatedBy: toActivate.updatedBy,
      notes: 'My notes',
      active: true,
      activatedAt: toActivate.activatedAt,
      activatedBy: toActivate.activatedBy
    }
  );
});

test('a failed conflict reload preserves the draft and never presents stale data as latest', async () => {
  const app = harness({ read: async () => { throw new Error('network unavailable'); } });
  assert.equal(await app.context.save('detours', () => {}, { route: original.updatedAt }, edit), false);
  assert.equal(app.dialogs(), 0);
  assert.equal(app.state.draft.original, original);
  assert.match(app.messages.get('save'), /latest detours could not be loaded: network unavailable/);
  assert.equal(app.state.savingDetour, false);
});

test('force overwrite reapplies the draft and the save lock prevents duplicate submissions', async () => {
  let resolveFirst;
  let writes = 0;
  const app = harness({
    choice: 'overwrite',
    saveShared: async (file, token, validate, change) => {
      writes += 1;
      if (writes === 1) {
        await new Promise(resolve => { resolveFirst = resolve; });
        throw new EditConflictError(['route']);
      }
      return change(validate({ version: 1, detours: [latest] }));
    }
  });
  const change = (doc, seen) => setDetour(doc, edit.id, edit, seen);
  const first = app.context.save('detours', change, { route: original.updatedAt }, edit);
  assert.equal(await app.context.save('detours', change, { route: original.updatedAt }, edit), false);
  resolveFirst();
  assert.equal(await first, true);
  assert.equal(writes, 2);
  assert.equal(app.state.detours.detours[0].name, original.name);
  assert.equal(app.state.savingDetour, false);
});

test('successive unsaved edits preserve the other staged road fields', () => {
  const state = { conditions: { segments: {} }, selected: new Map([['road-a', null]]), pending: new Map() };
  const nodes = { cindered: { checked: true }, 'apply-form': { reset() {} } };
  const context = vm.createContext({
    state, byId: id => nodes[id], conditionOf: id => state.conditions.segments[id], render() {}
  });
  for (const name of ['shownEntry', 'mark']) {
    const match = source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'));
    assert.ok(match, `Missing ${name}`);
    vm.runInContext(match[0], context);
  }
  context.mark('plowed', '');
  state.selected.set('road-a', null);
  context.mark('', 'icy');
  assert.deepEqual(JSON.parse(JSON.stringify(state.pending.get('road-a'))), {
    report: { plowStatus: 'plowed', drivability: 'icy', cindered: true }, seen: null
  });
});

test('detour warnings include independently reported street drivability', () => {
  const state = { network: { segments: new Map([
    ['road-a', { network: 'pmc', name: 'Main', status: 'Plowed', drivability: 'icy' }],
    ['road-b', { network: 'pmc', name: 'Side', status: 'Unplowed', drivability: 'hazardous' }]
  ]) } };
  const context = vm.createContext({ state, PLOW_WARNINGS: /icy|hazard|unplowed|not servi/i, conditionOf: () => null });
  const match = source.match(/^function hazards\([^]*?^}/m);
  assert.ok(match, 'Missing hazards');
  vm.runInContext(match[0], context);
  assert.deepEqual(Array.from(context.hazards([{ id: 'road-a' }, { id: 'road-b' }])),
    ['Main is reported icy.', 'Side is reported Unplowed.', 'Side is reported hazardous.']);
});
