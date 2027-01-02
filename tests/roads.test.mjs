import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildNetwork, detourFeatures, highwayFeatures, mergeHighwayFeatures, route } from '../roads/network.mjs';
import {
  EditConflictError, emptyConditions, emptyDetours, initialsFrom, parseControlPoints, readPublic, readRoadsConfig,
  rebaseDetour, saveShared, setConditions, setDetour, validateConditions
} from '../roads/store.mjs';

const line = (name, ...coords) => ({
  type: 'Feature', properties: { Street: name }, geometry: { type: 'LineString', coordinates: coords }
});
const collection = (...features) => ({ type: 'FeatureCollection', features });
const named = (network, name) => [...network.segments.values()].filter(segment => segment.name === name);
const report = { plowStatus: 'unknown', drivability: 'icy', cindered: true,
  updatedAt: '2027-01-01T00:00:00.000Z', updatedBy: 'JD' };
const legacyIcyReport = { condition: 'icy', cindered: true,
  updatedAt: '2027-01-01T00:00:00.000Z', updatedBy: 'JD' };

// A square block: Main runs along the bottom with a junction halfway.
const streets = collection(
  line('Main', [0, 0], [0.001, 0], [0.002, 0]),
  line('Side', [0.001, 0], [0.001, 0.001]),
  line('Loop', [0, 0], [0, 0.001], [0.001, 0.001])
);

test('roads split at junctions, and repeated geometry under an alias adds no splits', () => {
  const alias = collection(...streets.features, line('Main Alias', [0.002, 0], [0.001, 0], [0, 0]));
  const network = buildNetwork({ pmc: alias });
  assert.equal(named(network, 'Main').length, 2);
  assert.equal(network.segments.size, 4);
  const reversed = collection(line('Main', [0.002, 0], [0.001, 0], [0, 0]), ...streets.features.slice(1));
  assert.deepEqual(new Set(buildNetwork({ pmc: reversed }).segments.keys()), new Set(network.segments.keys()));
});

test('road segments retain independent drivability from either sheet header spelling', () => {
  for (const header of ['Driveability', 'Drivability']) {
    const main = line('Main', [0, 0], [0.001, 0], [0.002, 0]);
    main.properties.Status = 'Plowed';
    main.properties[header] = ' Icy ';
    const network = buildNetwork({ pmc: collection(main, streets.features[1]) });
    assert.ok(named(network, 'Main').every(segment =>
      segment.status === 'Plowed' && segment.drivability === 'icy'));
  }
});

test('only active detours are mapped, and missing roads are reported', () => {
  const network = buildNetwork({ pmc: streets });
  const [id] = network.segments.keys();
  const detour = (name, active, ...ids) => ({ name, active, segments: ids.map(step => ({ id: step })) });
  const result = detourFeatures(network, {
    detours: [detour('Off', false, id), detour('Partial', true, id, 'pmc-gone'), detour('Gone', true, 'pmc-gone')]
  });
  assert.deepEqual(result.features.map(feature => feature.properties.name), ['Partial']);
  assert.equal(result.features[0].geometry.coordinates.length, 1);
  assert.deepEqual(result.incomplete, ['Partial', 'Gone']);
});

test('a loose street end just short of another street joins it', () => {
  const gapped = collection(streets.features[0], line('Stub', [0.0005, 0.00002], [0.0005, 0.001]));
  const network = buildNetwork({ pmc: gapped });
  assert.equal(named(network, 'Main').length, 2);
  assert.equal(route(network, [named(network, 'Main')[0].id, named(network, 'Stub')[0].id]).length, 2);
});

test('the highway is cut into short pieces with miles measured from its east end', () => {
  const long = collection(line('Highway', [-0.018, 0], [0, 0]));
  const highway = [...buildNetwork({ pmc: collection(), centerline: long }).segments.values()];
  assert.equal(highway.length, 10);
  assert.ok(highway.every(segment => segment.length <= 250));
  assert.equal(highway.at(-1).miles[0], 0);
  assert.equal(highway[0].miles[1].toFixed(2), '1.25');
});

test('a street ending near the highway joins it', () => {
  const highway = collection(line('Highway', [-0.001, -0.001], [0.003, -0.001]));
  const network = buildNetwork({ pmc: collection(line('Spur', [0.001, -0.00095], [0.001, 0])), centerline: highway });
  const parts = [...network.segments.values()].filter(segment => segment.network === 'mph');
  assert.equal(parts.length, 4);
  const [spur] = named(network, 'Spur');
  assert.equal(route(network, [parts[1].id, spur.id]).length, 2);
});

test('stored highway segments keep their IDs when streets change, and flag streets they cannot join', () => {
  const stored = collection({
    type: 'Feature', properties: { id: 'mph-a', miles: [0, 0.1] },
    geometry: { type: 'LineString', coordinates: [[0, 0], [0.002, 0]] }
  });
  for (const pmc of [collection(), collection(line('New Road', [0.001, 0.00005], [0.001, 0.001]))]) {
    const network = buildNetwork({ pmc, mph: stored });
    assert.deepEqual([...network.segments.keys()].filter(id => id.startsWith('mph-')), ['mph-a']);
    assert.deepEqual(network.unjoined, pmc.features.length ? ['New Road'] : []);
  }
  assert.throws(() => buildNetwork({ pmc: collection(), mph: collection(line('No ID', [0, 0], [1, 0])) }), /segment data/);
});

test('routes are shortest, run both ways, and fail when roads do not connect', () => {
  const network = buildNetwork({ pmc: collection(...streets.features, line('Island', [1, 1], [1.001, 1])) });
  const [west, east] = named(network, 'Main').sort((a, b) => a.coords[0][0] - b.coords[0][0]);
  const [side] = named(network, 'Side');
  assert.deepEqual(route(network, [west.id, side.id]), [{ id: west.id }, { id: side.id }]);
  assert.deepEqual(route(network, [east.id, west.id]), [{ id: east.id }, { id: west.id }]);
  assert.throws(() => route(network, [west.id, named(network, 'Island')[0].id]), /No connected road/);
});

test('recorded initials come from the account name, never the whole name or address', () => {
  assert.equal(initialsFrom('jane q. doe', 'x@y.org'), 'JD');
  assert.equal(initialsFrom('Jane Doe (CERT)'), 'JD');
  assert.equal(initialsFrom('Élodie'), 'É');
  assert.equal(initialsFrom('', 'jdoe@example.com'), 'J');
  assert.equal(initialsFrom(undefined, ''), '');
});

test('reports merge across segments but not over unseen changes, and clear is never cindered', () => {
  const first = setConditions(emptyConditions(), { a: report }, { a: null });
  const plowed = { ...report, plowStatus: 'plowed', drivability: 'unknown' };
  const second = setConditions(first, { b: plowed }, { b: null });
  assert.deepEqual(Object.keys(second.segments), ['a', 'b']);
  assert.throws(() => setConditions(second, { a: null }, { a: null }), EditConflictError);
  assert.deepEqual(Object.keys(setConditions(second, { a: null }, null).segments), ['b']);
  assert.throws(() => validateConditions({ version: 1, segments: { a: { ...report, plowStatus: 'clear' } } }));
  assert.doesNotThrow(() => validateConditions({ version: 1, segments: { a: { ...report, updatedBy: 'a@b.com' } } }));
  assert.throws(() => validateConditions({ version: 1, segments: { a: { ...report, updatedBy: ' ' } } }));
});

test('legacy icy reports migrate to drivability without implying a plow status', () => {
  const migrated = validateConditions({ version: 1, segments: { a: legacyIcyReport } });
  assert.deepEqual(migrated.segments.a, {
    plowStatus: 'unknown', drivability: 'icy', cindered: true,
    updatedAt: legacyIcyReport.updatedAt, updatedBy: legacyIcyReport.updatedBy
  });
  const oldPlowed = validateConditions({ version: 1, segments: { a: { ...legacyIcyReport, condition: 'plowed' } } });
  assert.equal(oldPlowed.segments.a.plowStatus, 'plowed');
  assert.equal(oldPlowed.segments.a.drivability, 'unknown');
  assert.ok(!Object.hasOwn(oldPlowed.segments.a, 'condition'));
});

test('one save applies different statuses together, or none when any segment changed unseen', () => {
  const before = setConditions(emptyConditions(), { old: report, taken: report }, null);
  const changes = { a: report, b: { ...report, plowStatus: 'plowed', drivability: 'unknown' }, old: null };
  const after = setConditions(before, changes, { a: null, b: null, old: report.updatedAt });
  assert.equal(after.segments.a.drivability, report.drivability);
  assert.equal(after.segments.b.plowStatus, 'plowed');
  assert.deepEqual(Object.keys(after.segments).sort(), ['a', 'b', 'taken']);
  assert.throws(() => setConditions(before, { a: report, taken: null }, { a: null, taken: null }), EditConflictError);
});

test('detour edits rebase onto the latest item and can force overwrite', () => {
  const original = {
    id: 'detour-a', name: 'Original name', tcpName: 'TCP A', notes: 'Original notes',
    active: false, updatedAt: '2027-01-01T00:00:00.000Z', updatedBy: 'EF',
    segments: [{ id: 'pmc-a' }]
  };
  const latest = {
    ...original, name: 'Latest name', notes: 'Latest notes',
    active: true, activatedAt: '2027-01-01T01:00:00.000Z', activatedBy: 'AB',
    updatedAt: '2027-01-01T02:00:00.000Z', updatedBy: 'AB',
    segments: [{ id: 'pmc-b' }]
  };
  const edit = {
    ...original, tcpName: 'TCP B', updatedAt: '2027-01-01T03:00:00.000Z', updatedBy: 'CD'
  };
  const rebased = rebaseDetour(original, latest, edit);
  assert.equal(rebased.name, 'Latest name');
  assert.equal(rebased.tcpName, 'TCP B');
  assert.equal(rebased.notes, 'Latest notes');
  assert.deepEqual(rebased.segments, [{ id: 'pmc-b' }]);
  assert.equal(rebased.active, true);
  assert.equal(rebased.activatedAt, latest.activatedAt);
  assert.equal(rebased.updatedBy, 'CD');
  const routeEdit = { ...edit, segments: [{ id: 'pmc-c' }] };
  assert.deepEqual(rebaseDetour(original, latest, routeEdit).segments, routeEdit.segments);
  assert.deepEqual(rebaseDetour(original, null, edit), edit);
  assert.throws(() => rebaseDetour(original, { ...latest, id: 'other' }, edit), /different detours/);

  const before = setDetour(emptyDetours(), latest.id, latest, null);
  assert.throws(() => setDetour(before, latest.id, edit, { [latest.id]: '2027-01-01T01:00:00.000Z' }), EditConflictError);
  assert.throws(() => setDetour(before, latest.id, edit, {
    [latest.id]: { updatedAt: latest.updatedAt, updatedBy: 'EF' }
  }), EditConflictError);
  assert.doesNotThrow(() => setDetour(before, latest.id, edit, {
    [latest.id]: { updatedAt: latest.updatedAt, updatedBy: latest.updatedBy }
  }));
  const overwritten = setDetour(before, latest.id, edit, null);
  assert.equal(overwritten.detours[0].name, 'Original name');
});

test('a save that loses the race is reapplied to the newer file', async t => {
  let doc = emptyConditions();
  let revision = 1;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    if (options.method === 'PUT') {
      if (revision === 1) {
        doc = setConditions(doc, { other: report }, null);
        revision = 2;
        return new Response('', { status: 412 });
      }
      doc = JSON.parse(options.body);
      return Response.json({ etag: 'saved' });
    }
    return Response.json(String(url).includes('fields=etag') ? { etag: `v${revision}` } : doc);
  });
  const saved = await saveShared({ fileId: 'f' }, 'token', validateConditions,
    current => setConditions(current, { mine: report }, { mine: null }));
  assert.deepEqual(Object.keys(saved.segments).sort(), ['mine', 'other']);
});

test('public reads go through the file cache, never straight to Drive', async t => {
  const config = JSON.parse(await readFile(new URL('../assets/roads-config.json', import.meta.url), 'utf8'));
  const requested = [];
  t.mock.method(globalThis, 'fetch', async url => {
    requested.push(String(url));
    return Response.json(String(url).endsWith('roads-config.json') ? config : emptyConditions());
  });
  const loaded = await readRoadsConfig();
  await readPublic(loaded.conditions, loaded.cacheUrl, validateConditions);
  assert.equal(requested.at(-1),
    `https://us-central1-pmc-cert.cloudfunctions.net/sheets-cache/files/${loaded.conditions.fileId}`);
});

test('a road configuration without a usable cache address is rejected', async t => {
  const files = { conditions: { fileId: 'a', resourceKey: '' }, detours: { fileId: 'b', resourceKey: '' } };
  let cacheUrl;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...files, cacheUrl }));
  for (cacheUrl of [undefined, 'http://example.test/files/', 'https://example.test/files']) {
    await assert.rejects(readRoadsConfig(), /configuration is invalid/);
  }
});

test('highway reports become snowplow-style features, unreported pieces stay unknown', () => {
  const network = buildNetwork({ pmc: collection(), centerline: collection(line('Highway', [-0.008, 0], [0, 0])) });
  const [first] = network.segments.keys();
  const now = Date.parse(report.updatedAt);
  const [reported, other] = highwayFeatures(network, { version: 1, segments: { [first]: report } }, now).features;
  assert.equal(reported.properties.Status, 'Unknown');
  assert.equal(reported.properties.Drivability, 'Icy');
  assert.equal(reported.properties.Cindered, 'Yes');
  assert.doesNotMatch(reported.properties['Time updated'], /STALE/);
  assert.deepEqual([other.properties.Status, other.properties.Drivability, other.properties['Time updated']],
    ['Unknown', 'Unknown', '']);
  const later = highwayFeatures(network, { version: 1, segments: { [first]: report } }, now + 5 * 3600000);
  assert.match(later.features[0].properties['Time updated'], /STALE/);
});

test('adjacent highway pieces merge only across matching status, drivability, and cindered treatment', () => {
  const feature = (status, drivability, cindered, coords) => ({
    type: 'Feature',
    properties: { Street: 'piece', Status: status, Drivability: drivability, Cindered: cindered },
    geometry: { type: 'LineString', coordinates: coords }
  });
  const merged = mergeHighwayFeatures(collection(
    feature('Clear', 'Unknown', 'No', [[0, 0], [1, 0]]),
    feature('Clear', 'Unknown', 'No', [[1, 0], [2, 0]]),
    feature('Clear', 'Hazardous', 'No', [[2, 0], [3, 0]])
  ));
  assert.equal(merged.features.length, 2);
  assert.deepEqual(merged.features[0].geometry.coordinates, [[0, 0], [1, 0], [2, 0]]);
  assert.equal(merged.features[0].properties.Status, 'Clear');
  assert.deepEqual(merged.features[1].geometry.coordinates, [[2, 0], [3, 0]]);
  assert.equal(merged.features[1].properties.Status, 'Clear');
  assert.equal(merged.features[1].properties.Drivability, 'Hazardous');
});

test('control points are read from quoted CSV, skipping unnamed rows', () => {
  const csv = '"Name","Status","Location"\n"TCP ""A""","Gridlock","1 Main, PMC"\n"","",""\n';
  assert.deepEqual(parseControlPoints(csv), [{ name: 'TCP "A"', status: 'Gridlock', location: '1 Main, PMC' }]);
});
