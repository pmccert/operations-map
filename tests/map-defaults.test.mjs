import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  contentKey, isTransientRequestError, publishCatalog, PublishConflictError, PublishUnknownError, readCatalogForEditing,
  readPublishedCatalog, validateCatalog, verifyAdminAccess
} from '../assets/map-defaults.mjs';

const baseline = JSON.parse(await readFile(new URL('../assets/disaster-modes.json', import.meta.url)));
const config = { folderId: 'cert-folder', fileId: 'defaults-file' };

test('published defaults retain the bundled mode IDs and reject local map data or credentialed URLs', () => {
  assert.equal(validateCatalog(baseline, baseline), baseline);
  const duplicate = structuredClone(baseline);
  duplicate.modes[1].id = duplicate.modes[0].id;
  assert.throws(() => validateCatalog(duplicate, baseline), /each existing mode/);
  assert.throws(() => validateCatalog({ ...baseline, defaultModeId: 'missing' }, baseline), /valid default mode/);
  const changed = structuredClone(baseline);
  const sheet = changed.modes.find(mode => mode.preset.sheets.length).preset.sheets[0];
  sheet.rawUrl = 'https://example.com/data?access_token=private';
  assert.throws(() => validateCatalog(changed, baseline), /invalid defaults catalog/i);
  sheet.rawUrl = 'https://example.com/data';
  sheet.rows = [{ incident: 'private' }];
  assert.throws(() => validateCatalog(changed, baseline), /invalid defaults catalog/i);
  delete sheet.rows;
  for (const param of ['key', 'KEY', 'k%65y', 'client_secret', 'refresh_token', 'X-Goog-Signature', 'X-Amz-Security-Token', 'X-Amz-Credential']) {
    sheet.rawUrl = `https://example.com/data?${param}=private`;
    assert.throws(() => validateCatalog(changed, baseline), /invalid defaults catalog/i, param);
  }
  sheet.rawUrl = 'https://docs.google.com/spreadsheets/d/abc/gviz/tq?tqx=out:csv&sheet=Incidents&resourcekey=x';
  assert.equal(validateCatalog(changed, baseline), changed);
});

test('catalogs keep a field-team Incidents sheet, canonical sheet IDs, and known layers', () => {
  const noIncidents = structuredClone(baseline);
  for (const { preset } of noIncidents.modes) {
    for (const sheet of preset.sheets) if (sheet.name === 'Incidents') sheet.name = 'Calls';
  }
  assert.throws(() => validateCatalog(noIncidents, baseline), /Incidents/);

  const duplicateIds = structuredClone(baseline);
  const { sheets } = duplicateIds.modes.find(mode => mode.preset.sheets.length > 1).preset;
  sheets[0].id = 'incidents';
  sheets[1].id = ' incidents ';
  assert.throws(() => validateCatalog(duplicateIds, baseline), /sheet IDs must be unique/);

  const layerNames = { baseLayers: ['Streets'], overlays: ['CHP Incidents'] };
  const layered = structuredClone(baseline);
  for (const { preset } of layered.modes) {
    delete preset.baseLayer;
    delete preset.enabledThirdPartyLayers;
  }
  layered.modes[0].preset.enabledThirdPartyLayers = ['CHP Incidents'];
  assert.equal(validateCatalog(layered, baseline, layerNames), layered);
  layered.modes[0].preset.enabledThirdPartyLayers = ['CHP Incident'];
  assert.throws(() => validateCatalog(layered, baseline, layerNames), /unknown overlay: CHP Incident\./);
  layered.modes[0].preset.enabledThirdPartyLayers = [];
  layered.modes[0].preset.baseLayer = 'Satellite';
  assert.throws(() => validateCatalog(layered, baseline, layerNames), /unknown basemap: Satellite\./);
});

test('catalog identity ignores object key order but detects preset revisions', () => {
  const { version, ...rest } = baseline;
  assert.equal(contentKey({ ...rest, version }), contentKey(baseline));
  const edited = structuredClone(baseline);
  edited.modes[0].preset.sheets.push({ name: 'Incidents' });
  assert.notEqual(contentKey(edited), contentKey(baseline));
});

test('public readers fetch the pinned Drive file without OAuth or cookies', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(baseline));
  await readPublishedCatalog(config, baseline);
  const [[url, options]] = fetch.mock.calls.map(call => call.arguments);
  assert.equal(url.pathname, '/drive/v3/files/defaults-file');
  assert.equal(url.searchParams.get('alt'), 'media');
  assert.equal(url.searchParams.get('supportsAllDrives'), 'true');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.headers, undefined);
});

test('public file access alone cannot authorize opening the admin console', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(verifyAdminAccess(config, 'oauth-token'), /HTTP 404/);
  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(fetch.mock.calls[0].arguments[0].pathname, '/drive/v3/files/cert-folder');
});

test('admin access requires the configured folder and distinguishes readers from editors', async t => {
  const folder = { id: config.folderId, name: 'CERT', mimeType: 'application/vnd.google-apps.folder', trashed: false };
  const file = {
    id: config.fileId, parents: [config.folderId],
    trashed: false, mimeType: 'application/json', capabilities: { canEdit: false }
  };
  const fetch = t.mock.method(globalThis, 'fetch', async url => Response.json(
    url.pathname.endsWith(`/${config.folderId}`) ? folder : file
  ));
  assert.deepEqual(await verifyAdminAccess(config, 'oauth-token'), { folderName: 'CERT', canEdit: false });
  assert.equal(fetch.mock.calls[1].arguments[1].headers.Authorization, 'Bearer oauth-token');
  file.capabilities.canEdit = true;
  assert.equal((await verifyAdminAccess(config, 'oauth-token')).canEdit, true);
  file.parents = ['another-folder'];
  await assert.rejects(verifyAdminAccess(config, 'oauth-token'), /directly inside/);
  file.parents = [config.folderId];
  folder.mimeType = 'application/json';
  await assert.rejects(verifyAdminAccess(config, 'oauth-token'), /not an active Google Drive folder/);
});

test('access rechecks treat only temporary request failures as retryable', async t => {
  /** Returns the error verifyAdminAccess raises when fetch behaves as `respond`. */
  const failure = async respond => {
    t.mock.method(globalThis, 'fetch', respond);
    try {
      await verifyAdminAccess(config, 'oauth-token');
    } catch (error) {
      return error;
    } finally {
      t.mock.restoreAll();
    }
    assert.fail('verifyAdminAccess should have rejected');
  };
  for (const status of [401, 403, 404]) {
    assert.equal(isTransientRequestError(await failure(async () => new Response(null, { status }))), false);
  }
  for (const status of [408, 429, 500, 503]) {
    assert.equal(isTransientRequestError(await failure(async () => new Response(null, { status }))), true);
  }
  assert.equal(isTransientRequestError(await failure(async () => { throw new TypeError('Failed to fetch'); })), true);
  assert.equal(isTransientRequestError(await failure(async () => {
    throw new DOMException('The operation timed out.', 'TimeoutError');
  })), true);
  const wrongFolder = { id: config.folderId, mimeType: 'application/json', trashed: false };
  assert.equal(isTransientRequestError(await failure(async () => Response.json(wrongFolder))), false);
});

test('editors load an etag that never claims a newer version than the content they read', async t => {
  const etags = ['"v1"', '"v2"', '"v2"', '"v2"'];
  const fetch = t.mock.method(globalThis, 'fetch', async url =>
    Response.json(url.pathname.startsWith('/drive/v2/') ? { etag: etags.shift() } : baseline));
  const { catalog, etag } = await readCatalogForEditing(config, baseline, 'oauth-token');
  assert.equal(etag, '"v2"');
  assert.deepEqual(catalog, baseline);
  const calls = fetch.mock.calls.map(call => call.arguments);
  assert.deepEqual(calls.map(([url]) => url.pathname.split('/')[2]), ['v2', 'v3', 'v2', 'v2', 'v3', 'v2']);
  assert.ok(calls.every(([, options]) => options.headers.Authorization === 'Bearer oauth-token'));
});

test('publishing is conditional on the loaded etag and reports conflicts without saving', async t => {
  let status = 200;
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    status === 200 ? Response.json({ etag: '"v3"' }) : new Response(null, { status }));
  assert.equal(await publishCatalog(config, baseline, 'oauth-token', baseline, '"v2"'), '"v3"');
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href.split('?')[0], 'https://www.googleapis.com/upload/drive/v2/files/defaults-file');
  assert.equal(url.searchParams.get('uploadType'), 'media');
  assert.equal(options.method, 'PUT');
  assert.equal(options.headers['If-Match'], '"v2"');
  assert.deepEqual(JSON.parse(options.body), baseline);

  status = 412;
  await assert.rejects(publishCatalog(config, baseline, 'oauth-token', baseline, '"v2"'), PublishConflictError);
  fetch.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(publishCatalog(config, baseline, 'oauth-token', baseline, '"v2"'), PublishUnknownError);

  const calls = fetch.mock.calls.length;
  await assert.rejects(publishCatalog(config, baseline, 'oauth-token', { ...baseline, version: 2 }, '"v2"'), /invalid defaults catalog/i);
  await assert.rejects(publishCatalog(config, baseline, 'oauth-token', baseline, ''), /Reload/);
  assert.equal(fetch.mock.calls.length, calls);
});