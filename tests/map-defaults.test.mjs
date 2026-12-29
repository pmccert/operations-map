import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { contentKey, readPublishedCatalog, validateCatalog, verifyAdminAccess } from '../assets/map-defaults.mjs';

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