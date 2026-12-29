import {
  contentKey, isTransientRequestError, publishCatalog, PublishConflictError, PublishUnknownError, readCatalogForEditing,
  readDefaultsConfig, readJson, validateCatalog, verifyAdminAccess
} from '../assets/map-defaults.mjs';

const byId = id => document.getElementById(id);
const status = byId('access-status');
const editor = byId('editor');
const signIn = byId('sign-in');
const signOut = byId('sign-out');
const defaultMode = byId('default-mode');
const editMode = byId('edit-mode');
const sheetList = byId('sheet-list');
const editSheets = byId('edit-sheets');
const editorMapStatus = byId('editor-map-status');
const editorMap = byId('editor-map');
const baseLayer = byId('base-layer');
const overlaysKeep = byId('overlays-keep');
const overlaysSet = byId('overlays-set');
const overlayList = byId('overlay-list');
const review = byId('review');
const reviewDraft = byId('review-draft');
const publish = byId('publish');
const publishStatus = byId('publish-status');
// Publishing replaces the defaults file, which needs Drive write access; Drive still limits edits
// to accounts with edit permission on the file.
const driveScope = 'https://www.googleapis.com/auth/drive';
const editorReadyTimeoutMs = 20000; // Give the embedded map time to load presets and scripts.
const draft = new Map();
let generation = 0;
let expiryTimer;
let config;
let baseline;
let loadedCatalog;
let session;
let checking = false;
let publishing = false;
let mapEditor = null;
let editorReady = false;
let loadToken = 0;
let loadedSheetsExport = null;

/** Ends the current verified session and removes its draft, editor map, and controls. */
function closeEditor(message) {
  generation += 1;
  loadToken += 1;
  clearTimeout(expiryTimer);
  session = null;
  checking = false;
  publishing = false;
  loadedCatalog = null;
  mapEditor = null;
  editorReady = false;
  loadedSheetsExport = null;
  draft.clear();
  editorMap.removeAttribute('src');
  editorMap.hidden = true;
  editorMapStatus.textContent = '';
  [defaultMode, editMode, baseLayer, sheetList, overlayList, byId('review-list')].forEach(el => el.replaceChildren());
  editMode.disabled = false;
  byId('draft-status').textContent = '';
  reviewDraft.disabled = true;
  publish.disabled = true;
  publishStatus.textContent = '';
  editor.hidden = true;
  review.hidden = true;
  signOut.hidden = true;
  signIn.hidden = false;
  signIn.disabled = !config;
  status.textContent = message;
}

/** Returns the draft preset for the selected mode. */
function currentMode() {
  return draft.get(editMode.value);
}

/** Lists the selected preset's sheets so their names and URLs are visible without opening the dialog. */
function renderSheetList() {
  const sheets = currentMode().preset.sheets;
  if (sheets.length === 0) {
    const item = document.createElement('li');
    item.textContent = 'No sheets. This preset starts with a blank map.';
    sheetList.replaceChildren(item);
    return;
  }
  sheetList.replaceChildren(...sheets.map(sheet => {
    const item = document.createElement('li');
    const url = sheetUrl(sheet.rawUrl);
    if (url) {
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = sheet.name;
      item.append(link);
    } else {
      const note = document.createElement('span');
      note.className = 'note';
      note.textContent = 'No Google Sheet URL yet';
      item.append(sheet.name, ' ', note);
    }
    return item;
  }));
}

/** Returns `value` as an HTTPS URL string safe to link, or null for blank or non-HTTPS values. */
function sheetUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Shows the selected preset's basemap and overlay defaults; controls stay read-only without edit access. */
function renderDisplayControls() {
  const { preset } = currentMode();
  baseLayer.value = preset.baseLayer ?? '';
  const overlays = preset.enabledThirdPartyLayers;
  overlaysKeep.checked = !Array.isArray(overlays);
  overlaysSet.checked = Array.isArray(overlays);
  for (const box of overlayList.querySelectorAll('input')) {
    box.checked = Array.isArray(overlays) && overlays.includes(box.value);
    box.disabled = !session.canEdit || !Array.isArray(overlays);
  }
  overlayList.setAttribute('aria-disabled', String(!Array.isArray(overlays)));
  [baseLayer, overlaysKeep, overlaysSet].forEach(control => { control.disabled = !session.canEdit; });
}

/** Builds basemap and overlay choices from the embedded map's own layer registries. */
function renderLayerChoices() {
  baseLayer.replaceChildren(new Option("Keep each user's current basemap", ''),
    ...mapEditor.baseLayerNames.map(name => new Option(name, name)));
  overlayList.replaceChildren(...mapEditor.thirdPartyLayerNames.map(name => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    label.className = 'inline';
    box.type = 'checkbox';
    box.value = name;
    box.addEventListener('change', () => {
      currentMode().preset.enabledThirdPartyLayers = [...overlayList.querySelectorAll('input:checked')].map(input => input.value);
      previewDisplay();
      markDraftChanged();
    });
    label.append(box, ` ${name}`);
    return label;
  }));
}

/** Shows the selected preset's basemap and overlays in the editor map, once it has loaded, without changing its sheets. */
function previewDisplay() {
  if (!mapEditor) return;
  const { preset } = currentMode();
  const runtime = {};
  if (preset.baseLayer) runtime.baseLayer = preset.baseLayer;
  if (Array.isArray(preset.enabledThirdPartyLayers)) runtime.enabledThirdPartyLayers = preset.enabledThirdPartyLayers;
  mapEditor.previewRuntime(runtime);
}

/**
 * Loads the selected draft preset into the editor map. The preset selector stays disabled until the
 * load settles (including on failure), because the embedded map cannot cancel a load in progress and
 * an older load would otherwise overwrite a newer preview. Its export is the comparison point for
 * later Manage Sheets saves. Closing the editor supersedes the load via `loadToken`.
 */
async function loadSelectedPreset() {
  const token = ++loadToken;
  loadedSheetsExport = null;
  editSheets.disabled = true;
  editMode.disabled = true;
  renderSheetList();
  renderDisplayControls();
  editorMapStatus.textContent = `Loading ${currentMode().label} sheets…`;
  let result;
  try {
    result = await mapEditor.loadPreset(structuredClone(currentMode().preset));
  } catch (error) {
    if (token === loadToken) editorMapStatus.textContent = `Could not show ${currentMode().label}: ${error.message}`;
    return;
  } finally {
    if (token === loadToken) editMode.disabled = false;
  }
  if (token !== loadToken) return;
  loadedSheetsExport = mapEditor.exportPreset();
  editSheets.disabled = !session.canEdit;
  editorMapStatus.textContent = result.success
    ? `Showing ${currentMode().label}.`
    : `Some ${currentMode().label} sheets could not load. Open Edit sheets to see details.`;
}

/** Adds sheet and geocoder changes saved in the embedded Manage Sheets dialog to the draft. */
function acceptSheetsSave() {
  if (!session?.canEdit || !loadedSheetsExport) return;
  const exported = mapEditor.exportPreset();
  if (contentKey(exported) === contentKey(loadedSheetsExport)) return;
  loadedSheetsExport = exported;
  Object.assign(currentMode().preset, structuredClone(exported));
  renderSheetList();
  markDraftChanged();
}

/** Waits for the embedded map to publish its preset editor API, rejecting on timeout. */
function waitForMapEditor(frameWindow) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The preset editor map did not finish loading.')), editorReadyTimeoutMs);
    const ready = () => {
      clearTimeout(timer);
      resolve(frameWindow.pmcPresetEditor);
    };
    if (frameWindow.pmcPresetEditor) ready();
    else frameWindow.addEventListener('pmc-preset-editor-ready', ready, { once: true });
  });
}

/** Starts the embedded map editor for the current session. */
async function startMapEditor(attempt) {
  editorMapStatus.textContent = 'Loading the preset editor map…';
  editorMap.hidden = false;
  await new Promise(resolve => {
    editorMap.addEventListener('load', resolve, { once: true });
    editorMap.src = new URL('../?preseteditor=1', import.meta.url).href;
  });
  const api = await waitForMapEditor(editorMap.contentWindow);
  if (attempt !== generation) return;
  mapEditor = api;
  editorMap.contentWindow.addEventListener('pmc-preset-sheets-saved', acceptSheetsSave);
  renderLayerChoices();
  await loadSelectedPreset();
}

/** Opens the editor only after the current OAuth attempt verifies the configured CERT shared folder. */
async function openEditor(response, attempt) {
  if (attempt !== generation) return;
  if (response.error || !response.access_token || !(Number(response.expires_in) > 0)) {
    closeEditor('Google sign-in did not complete. Try again.');
    return;
  }
  try {
    const token = response.access_token;
    expiryTimer = setTimeout(() => closeEditor('Google sign-in expired. Sign in again.'),
      Number(response.expires_in) * 1000);
    const access = await verifyAdminAccess(config, token);
    const { catalog, etag } = await readCatalogForEditing(config, baseline, token);
    if (attempt !== generation) return;
    session = { token, canEdit: access.canEdit, etag };
    loadedCatalog = catalog;
    for (const mode of catalog.modes) {
      defaultMode.add(new Option(mode.label, mode.id));
      editMode.add(new Option(mode.label, mode.id));
      draft.set(mode.id, structuredClone(mode));
    }
    defaultMode.value = catalog.defaultModeId;
    editMode.value = catalog.defaultModeId;
    defaultMode.disabled = !access.canEdit;
    reviewDraft.disabled = true;
    publish.disabled = true;
    publishStatus.textContent = access.canEdit
      ? 'Publishing replaces the defaults file in the CERT shared folder. If someone else publishes after you load, your publish is rejected and your draft is kept.'
      : 'This account can view defaults but cannot edit the defaults file.';
    status.textContent = `Verified access to ${access.folderName || 'the CERT shared folder'}.`;
    renderSheetList();
    renderDisplayControls();
    editor.hidden = false;
    signIn.hidden = true;
    signOut.hidden = false;
    await startMapEditor(attempt);
    if (attempt !== generation) return;
    if (!Array.isArray(mapEditor?.baseLayerNames) || !Array.isArray(mapEditor?.thirdPartyLayerNames)) {
      throw new Error('The preset editor map did not provide its layer registry.');
    }
    editorReady = true;
    reviewDraft.disabled = !access.canEdit;
    publish.disabled = !access.canEdit;
  } catch (error) {
    if (attempt !== generation) return;
    if (session) {
      mapEditor = null;
      editorReady = false;
      editSheets.disabled = true;
      reviewDraft.disabled = true;
      publish.disabled = true;
      editorMapStatus.textContent = `Could not load the preset editor map: ${error.message} Review and publishing are unavailable. Sign out and try again.`;
    } else closeEditor(`Could not open map defaults: ${error.message}`);
  }
}

/**
 * Validates the draft and lists its differences from the loaded catalog.
 * Returns `{ catalog, changes }`, where `catalog` shares mode objects with the draft.
 * @throws {Error} When the editor registry is unavailable, the draft is invalid, or it names an unknown layer.
 */
function reviewDraftChanges() {
  if (!editorReady || !Array.isArray(mapEditor?.baseLayerNames) || !Array.isArray(mapEditor?.thirdPartyLayerNames)) {
    throw new Error('The preset editor map is unavailable. Sign out and try again before reviewing or publishing.');
  }
  const modes = loadedCatalog.modes.map(mode => draft.get(mode.id));
  const layerNames = { baseLayers: mapEditor.baseLayerNames, overlays: mapEditor.thirdPartyLayerNames };
  const catalog = validateCatalog({ ...loadedCatalog, modes, defaultModeId: defaultMode.value }, baseline, layerNames);
  const changes = catalog.modes.flatMap((mode, index) => {
    const before = loadedCatalog.modes[index].preset;
    const after = mode.preset;
    const items = [];
    if (contentKey(before.sheets) !== contentKey(after.sheets) || contentKey(before.geocoder) !== contentKey(after.geocoder)) {
      items.push(`${mode.label}: sheets (${after.sheets.map(sheet => sheet.name).join(', ') || 'none'})`);
    }
    if ((before.baseLayer ?? '') !== (after.baseLayer ?? '')) {
      items.push(`${mode.label}: basemap ${after.baseLayer || "keeps each user's current basemap"}`);
    }
    if (contentKey(before.enabledThirdPartyLayers ?? null) !== contentKey(after.enabledThirdPartyLayers ?? null)) {
      items.push(`${mode.label}: overlays ${Array.isArray(after.enabledThirdPartyLayers)
        ? after.enabledThirdPartyLayers.join(', ') || 'none'
        : "keep each user's current overlays"}`);
    }
    return items;
  });
  if (catalog.defaultModeId !== loadedCatalog.defaultModeId) {
    changes.push(`Default startup mode: ${catalog.modes.find(mode => mode.id === catalog.defaultModeId).label}`);
  }
  return { catalog, changes };
}

/** Validates the draft and summarizes differences without writing to Drive. */
function showDraftReview() {
  if (!session?.canEdit) return;
  review.hidden = true;
  const draftStatus = byId('draft-status');
  try {
    const { changes } = reviewDraftChanges();
    byId('review-list').replaceChildren(...changes.map(change => {
      const item = document.createElement('li');
      item.textContent = change;
      return item;
    }));
    review.hidden = changes.length === 0;
    draftStatus.textContent = changes.length ? 'Draft is valid. Nothing has been published.' : 'No changes to review.';
  } catch (error) {
    draftStatus.textContent = error.message;
  }
}

/**
 * Publishes the validated draft after confirmation, only if the defaults file is still the version
 * this console loaded. A conflict or unknown outcome keeps the draft and blocks further publishing
 * until the editor reloads the latest defaults by signing in again.
 */
async function publishDraft() {
  if (!session?.canEdit || publishing) return;
  const attempt = generation;
  const draftStatus = byId('draft-status');
  let snapshot;
  try {
    const { catalog, changes } = reviewDraftChanges();
    if (changes.length === 0) {
      draftStatus.textContent = 'No changes to publish.';
      return;
    }
    if (!window.confirm(`Publish these map defaults for all map users?\n\n${changes.join('\n')}`)) return;
    snapshot = structuredClone(catalog);
  } catch (error) {
    draftStatus.textContent = error.message;
    return;
  }
  publishing = true;
  publish.disabled = true;
  draftStatus.textContent = 'Publishing…';
  try {
    const etag = await publishCatalog(config, baseline, session.token, snapshot, session.etag);
    if (attempt !== generation) return;
    session.etag = etag;
    loadedCatalog = snapshot;
    review.hidden = true;
    const unpublished = reviewDraftChanges().changes.length > 0;
    draftStatus.textContent = unpublished
      ? 'Published. Edits made while publishing are still unpublished.'
      : 'Published. Open maps will offer the update within about a minute.';
    publish.disabled = false;
  } catch (error) {
    if (attempt !== generation) return;
    if (error instanceof PublishConflictError || error instanceof PublishUnknownError) {
      session.etag = null;
      draftStatus.textContent = `${error.message} Note your changes, then sign out and sign in again to load the latest defaults.`;
    } else {
      draftStatus.textContent = error.message;
      publish.disabled = false;
    }
  } finally {
    if (attempt === generation) publishing = false;
  }
}

/** Marks the review stale after any edit. */
function markDraftChanged() {
  review.hidden = true;
  byId('draft-status').textContent = 'Unpublished draft changes.';
}

/**
 * Rechecks the active account on return to the console. Closes the editor (discarding the draft)
 * only when access is definitively denied or changed; a temporary failure such as a timeout, being
 * offline, or a Drive 429/5xx keeps the session and draft and shows a warning. The next focus retries.
 */
async function recheckAccess() {
  if (!session || checking) return;
  const attempt = generation;
  checking = true;
  try {
    const access = await verifyAdminAccess(config, session.token);
    if (attempt !== generation) return;
    if (access.canEdit !== session.canEdit) {
      closeEditor('Your Drive access changed. Sign in again to reopen the console.');
    } else {
      status.textContent = `Verified access to ${access.folderName || 'the CERT shared folder'}.`;
    }
  } catch (error) {
    if (attempt !== generation) return;
    if (isTransientRequestError(error)) {
      status.textContent = `Could not recheck CERT shared-folder access: ${error.message} ` +
        'Your draft is kept. Return to this tab to try again.';
    } else {
      closeEditor(`Could not verify CERT shared-folder access: ${error.message}`);
    }
  } finally {
    if (attempt === generation) checking = false;
  }
}

signIn.addEventListener('click', () => {
  const oauth = window.google?.accounts?.oauth2;
  if (!oauth) {
    status.textContent = 'Google sign-in is unavailable. Reload the page and try again.';
    return;
  }
  const attempt = ++generation;
  signIn.disabled = true;
  status.textContent = 'Waiting for Google sign-in…';
  try {
    const client = oauth.initTokenClient({
      client_id: window.pmcGoogleOAuthClientId,
      scope: driveScope,
      callback: response => openEditor(response, attempt),
      error_callback: error => {
        if (attempt !== generation) return;
        closeEditor(error?.type === 'popup_failed_to_open'
          ? 'The Google sign-in window could not open. Allow pop-ups for this site and try again.'
          : 'The Google sign-in window closed before sign-in finished. If it was blank, open this page in Chrome or Edge and try again.');
      }
    });
    client.requestAccessToken({ prompt: 'select_account' });
  } catch (error) {
    closeEditor(`Could not start Google sign-in: ${error.message}`);
  }
});
signOut.addEventListener('click', () => closeEditor('Signed out. Sign in to verify CERT shared-folder access.'));
editMode.addEventListener('change', () => {
  if (mapEditor) {
    loadSelectedPreset();
  } else {
    renderSheetList();
    renderDisplayControls();
  }
});
editSheets.addEventListener('click', () => {
  editorMap.scrollIntoView({ behavior: 'smooth', block: 'start' });
  mapEditor.openSheets();
});
baseLayer.addEventListener('change', () => {
  const { preset } = currentMode();
  if (baseLayer.value) preset.baseLayer = baseLayer.value;
  else delete preset.baseLayer;
  previewDisplay();
  markDraftChanged();
});
for (const choice of [overlaysKeep, overlaysSet]) {
  choice.addEventListener('change', () => {
    const { preset } = currentMode();
    if (overlaysKeep.checked) delete preset.enabledThirdPartyLayers;
    else preset.enabledThirdPartyLayers = [];
    renderDisplayControls();
    previewDisplay();
    markDraftChanged();
  });
}
defaultMode.addEventListener('change', markDraftChanged);
reviewDraft.addEventListener('click', showDraftReview);
publish.addEventListener('click', publishDraft);
window.addEventListener('focus', recheckAccess);
window.addEventListener('pageshow', recheckAccess);

try {
  const deployment = await readDefaultsConfig();
  if (deployment) {
    baseline = await readJson(new URL('../assets/disaster-modes.json', import.meta.url));
    config = deployment;
    closeEditor('Sign in with a Google account that has access to the CERT shared folder.');
  } else {
    status.textContent = 'Map defaults administration has not been configured for this deployment.';
  }
} catch (error) {
  status.textContent = `Could not load admin configuration: ${error.message}`;
}
