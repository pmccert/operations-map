const driveFilesUrl = 'https://www.googleapis.com/drive/v3/files/';
const requestTimeoutMs = 5000; // Bound the extra wait before startup can use the bundled catalog.
const driveIdPattern = /^[A-Za-z0-9_-]+$/;
const folderMimeType = 'application/vnd.google-apps.folder';
const driveV2FilesUrl = 'https://www.googleapis.com/drive/v2/files/';
const driveV2UploadUrl = 'https://www.googleapis.com/upload/drive/v2/files/';
const etagReadAttempts = 3; // Retry when another save lands between the etag and content reads.
const publishTimeoutMs = 30000; // Allow a slow upload; a timeout leaves the outcome unknown.

/** Raised when Drive rejects a publish because the file changed after the editor loaded it. */
export class PublishConflictError extends Error {
  constructor() {
    super('Someone else published map defaults after you loaded them. Your draft was not saved.');
    this.name = 'PublishConflictError';
  }
}

/** Raised when a publish request failed before a response arrived, so it may or may not have been saved. */
export class PublishUnknownError extends Error {
  constructor(cause) {
    super('The publish result is unknown because the connection failed. Reload the console to check the current defaults before publishing again.', { cause });
    this.name = 'PublishUnknownError';
  }
}

const text = value => typeof value === 'string';
const nonblank = value => text(value) && Boolean(value.trim());
const bool = value => typeof value === 'boolean';
const list = (validate) => value => Array.isArray(value) && value.every(validate);
const object = (required, optional = {}) => value =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.entries(required).every(([key, validate]) => Object.hasOwn(value, key) && validate(value[key])) &&
  Object.entries(value).every(([key, entry]) =>
    Object.hasOwn(required, key) || (Object.hasOwn(optional, key) && optional[key](entry)));
const range = (min, max) => value => Number.isFinite(value) && value >= min && value <= max;
/**
 * Reports whether a query parameter name may carry a credential, ignoring case and separators.
 * Covers API keys, OAuth tokens and secrets, and provider-prefixed signed-URL parameters
 * such as X-Goog-Signature, X-Amz-Credential, and X-Amz-Security-Token.
 */
const credentialParam = key => {
  const name = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /token|secret|password|passwd|signature|credential/.test(name) ||
    /(?:^|api|access|private|client)key$/.test(name) || /^(?:sig|auth|authorization)$/.test(name);
};
const httpsUrl = value => {
  if (!text(value)) return false;
  if (!value) return true;
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === 'https:' && !url.username && !url.password &&
    ![...url.searchParams.keys()].some(credentialParam);
};
const icon = object({ fa: nonblank, label: nonblank });
const color = value => text(value) && /^#[0-9a-f]{6}$/i.test(value);
const optionalColumn = value => value === null || nonblank(value);
const category = object({ value: nonblank }, {
  icon, color, visible: bool,
  colorMappingColumn: value => value === null || (Number.isInteger(value) && value >= 0),
  colorMappingColumnHeader: nonblank,
  colorMappings: list(object({ value: nonblank, color })),
  colorMappingScheme: value => value === 'palette' || value === 'monochromatic',
  colorMappingBaseColor: color
});
const sheet = object({ name: nonblank }, {
  id: nonblank, rawUrl: httpsUrl, headers: list(text),
  // `null` marks an optional column the map should leave disabled.
  columnHeaders: object({}, {
    address: nonblank, status: optionalColumn, label: optionalColumn, category: optionalColumn, severity: optionalColumn
  }),
  icon, color, closedColor: color, closedStatusValues: value => text(value) || list(nonblank)(value),
  categoryEnabled: bool, categorySource: value => value === 'sheet' || value === 'custom',
  categoryOptions: list(category), customCategoryOptions: list(category),
  severityEnabled: bool, severityLevels: list(object({ value: nonblank, position: range(0, 1) }))
});
const mode = object({ id: nonblank, label: nonblank, preset: object({ sheets: list(sheet) }, {
  geocoder: object({}, { url: httpsUrl, useLocalFile: bool }), baseLayer: nonblank,
  enabledThirdPartyLayers: list(nonblank), mapView: object({
    lat: range(-90, 90), lng: range(-180, 180), zoom: range(0, 24)
  })
}) }, { description: text, icon });
const catalog = object({ version: value => value === 1, defaultModeId: nonblank, modes: list(mode) });

/**
 * Validates a publishable catalog against the bundled mode IDs and, optionally, the map's layers.
 *
 * @param {object} value Candidate catalog.
 * @param {{modes: Array<{id: string}>}} baseline Bundled catalog whose mode IDs must all be kept.
 * @param {{baseLayers: string[], overlays: string[]}} [layerNames] Layer registry names; when given,
 *        every preset basemap and enabled overlay must name one of them.
 * @post Returns `value` unchanged. Sheet IDs are unique per preset after trimming (the runtime's
 *       canonical form), and at least one mode keeps an "Incidents" sheet for the field-team page.
 * @throws {Error} For unsupported, invalid, or unknown-layer data.
 */
export function validateCatalog(value, baseline, layerNames) {
  if (!catalog(value)) throw new Error('Invalid defaults catalog: check preset fields and URLs.');
  const ids = new Set(value.modes.map(entry => entry.id));
  if (ids.size !== value.modes.length || ids.size !== baseline.modes.length ||
      !baseline.modes.every(entry => ids.has(entry.id)) || !ids.has(value.defaultModeId)) {
    throw new Error('Defaults must contain each existing mode once and select a valid default mode.');
  }
  for (const { label, preset } of value.modes) {
    const sheetIds = preset.sheets.map(entry => entry.id?.trim()).filter(Boolean);
    if (new Set(sheetIds).size !== sheetIds.length) throw new Error('Preset sheet IDs must be unique.');
    if (!layerNames) continue;
    if (preset.baseLayer && !layerNames.baseLayers.includes(preset.baseLayer)) {
      throw new Error(`${label} uses an unknown basemap: ${preset.baseLayer}.`);
    }
    const unknown = (preset.enabledThirdPartyLayers ?? []).find(name => !layerNames.overlays.includes(name));
    if (unknown) throw new Error(`${label} enables an unknown overlay: ${unknown}.`);
  }
  if (!value.modes.some(({ preset }) => preset.sheets.some(entry => entry.name.trim().toLowerCase() === 'incidents'))) {
    throw new Error('At least one mode must keep an "Incidents" sheet for the field-team page.');
  }
  return value;
}

/** Returns a stable content key for a JSON value, ignoring object key order. */
export function contentKey(value) {
  if (Array.isArray(value)) return `[${value.map(contentKey).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${contentKey(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Fetches uncached JSON with a deadline; HTTP errors and invalid JSON reject.
 * @throws {Error} With a numeric `status` property when the server answers with an HTTP error.
 */
export async function readJson(url, headers) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'omit', headers, signal: AbortSignal.timeout(requestTimeoutMs) });
  if (!response.ok) throw Object.assign(new Error(`Request failed (HTTP ${response.status}).`), { status: response.status });
  return response.json();
}

/**
 * Returns true when `error`, or an error in its `cause` chain, is a temporary request failure that
 * may succeed on retry: a network failure, timeout, HTTP 408 (request timeout), HTTP 429 (rate
 * limit), or an HTTP 5xx server error. Other HTTP errors (such as 401, 403, or 404) and failed
 * folder/file checks are definitive and return false.
 */
export function isTransientRequestError(error) {
  for (let current = error; current; current = current.cause) {
    if (typeof current.status === 'number') {
      // 408 request timeout, 429 rate limited, 5xx server errors.
      return current.status === 408 || current.status === 429 || current.status >= 500;
    }
    if (current instanceof TypeError || current.name === 'TimeoutError' || current.name === 'AbortError') return true;
  }
  return false;
}

/** Reads site configuration; returns null only when deployment has not configured publication. */
export async function readDefaultsConfig() {
  const config = await readJson(new URL('./map-defaults-config.json', import.meta.url));
  if (config?.folderId === '' && config.fileId === '') return null;
  if (!nonblank(config?.folderId) || !driveIdPattern.test(config.folderId) ||
      !nonblank(config.fileId) || !driveIdPattern.test(config.fileId) ||
      ((config.resourceKey ?? '') !== '' && (!text(config.resourceKey) || !driveIdPattern.test(config.resourceKey))) ||
      !text(config.browserApiKey ?? '')) {
    throw new Error('The shared-folder defaults configuration is invalid.');
  }
  return config;
}

/**
 * Reads the canonical defaults file without OAuth or browser credentials and validates the catalog.
 * `layerNames` is passed to validateCatalog so a published catalog cannot name layers the map lacks.
 */
export async function readPublishedCatalog(config, baseline, layerNames) {
  const url = new URL(config.fileId, driveFilesUrl);
  url.searchParams.set('alt', 'media');
  url.searchParams.set('supportsAllDrives', 'true');
  if (config.browserApiKey) url.searchParams.set('key', config.browserApiKey);
  const headers = config.resourceKey
    ? { 'X-Goog-Drive-Resource-Keys': `${config.fileId}/${config.resourceKey}` }
    : undefined;
  return validateCatalog(await readJson(url, headers), baseline, layerNames);
}

/**
 * Verifies that the signed-in account can open the configured, non-trashed CERT shared folder
 * and that the canonical JSON defaults file sits directly inside it.
 * Returns the folder name and whether Drive grants this account edit access to the file.
 */
export async function verifyAdminAccess(config, token) {
  if (!nonblank(token)) throw new Error('Google sign-in is required.');
  const headers = { Authorization: `Bearer ${token}` };
  const metadata = (id, fields) => {
    const url = new URL(id, driveFilesUrl);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', fields);
    return readJson(url, headers);
  };
  let folder;
  try {
    folder = await metadata(config.folderId, 'id,name,mimeType,trashed');
  } catch (error) {
    throw new Error(`Could not open the configured CERT shared folder (${error.message}). ` +
      'Check that folderId is correct and that this account has access to the folder.', { cause: error });
  }
  if (folder?.id !== config.folderId || folder.mimeType !== folderMimeType || folder.trashed !== false) {
    throw new Error('The configured folderId is not an active Google Drive folder.');
  }
  let file;
  try {
    file = await metadata(config.fileId, 'id,parents,trashed,mimeType,capabilities(canEdit)');
  } catch (error) {
    throw new Error(`Could not open the configured defaults file (${error.message}).`, { cause: error });
  }
  if (file?.id !== config.fileId || file.trashed !== false || file.mimeType !== 'application/json' ||
      !Array.isArray(file.parents) || !file.parents.includes(folder.id)) {
    throw new Error('The defaults file must be a JSON file directly inside the configured CERT shared folder.');
  }
  return { folderName: folder.name, canEdit: file.capabilities?.canEdit === true };
}

/** Returns the request headers for a signed-in Drive call on the configured defaults file. */
function signedHeaders(config, token, extra = {}) {
  if (!nonblank(token)) throw new Error('Google sign-in is required.');
  return {
    Authorization: `Bearer ${token}`,
    ...(config.resourceKey ? { 'X-Goog-Drive-Resource-Keys': `${config.fileId}/${config.resourceKey}` } : {}),
    ...extra
  };
}

/** Reads the defaults file's current Drive v2 etag, which changes whenever the file changes. */
async function readEtag(config, token) {
  const url = new URL(config.fileId, driveV2FilesUrl);
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('fields', 'etag');
  const { etag } = await readJson(url, signedHeaders(config, token));
  if (!nonblank(etag)) throw new Error('Drive did not report a revision for the defaults file.');
  return etag;
}

/**
 * Reads the defaults file for editing and returns `{ catalog, etag }`.
 *
 * @post `etag` identifies exactly the version whose content is `catalog`: the etag is read before
 *       and after the content, and the read is retried when another save lands in between.
 *       Publishing with this etag therefore can never overwrite a version the editor did not load.
 * @throws When the file cannot be read, keeps changing, or holds an invalid catalog.
 */
export async function readCatalogForEditing(config, baseline, token) {
  const { data, etag } = await readVersionedJson(config, token);
  return { catalog: validateCatalog(data, baseline), etag };
}

/**
 * Reads any Drive JSON file for editing and returns `{ data, etag }` for the same version.
 * `config` needs `fileId` and optionally `resourceKey`. The caller must validate `data`.
 * @throws When the file cannot be read or keeps changing.
 */
export async function readVersionedJson(config, token) {
  const url = new URL(config.fileId, driveFilesUrl);
  url.searchParams.set('alt', 'media');
  url.searchParams.set('supportsAllDrives', 'true');
  for (let attempt = 0; attempt < etagReadAttempts; attempt += 1) {
    const etag = await readEtag(config, token);
    const data = await readJson(url, signedHeaders(config, token));
    if (await readEtag(config, token) === etag) return { data, etag };
  }
  throw new Error('The defaults file kept changing while it was loading. Try again in a moment.');
}

/**
 * Replaces the defaults file only if it is still the version identified by `etag`.
 *
 * @pre `catalog` passes validateCatalog against `baseline`; `etag` came from readCatalogForEditing
 *      or a previous publish.
 * @post Resolves to the new etag after Drive saves the catalog. Drive checks If-Match atomically,
 *       so two editors publishing from the same version cannot both succeed.
 * @throws {PublishConflictError} When the file changed after `etag` was read (HTTP 412); nothing is saved.
 * @throws {PublishUnknownError} When no response arrived; the save may or may not have happened.
 * @throws {Error} For an invalid catalog (before any request) or another HTTP failure.
 */
export async function publishCatalog(config, baseline, token, catalog, etag) {
  validateCatalog(catalog, baseline);
  return writeVersionedJson(config, token, catalog, etag);
}

/**
 * Replaces any Drive JSON file only if it is still at `etag`, and resolves to the new etag.
 * @pre The caller has validated `data`.
 * @throws {PublishConflictError|PublishUnknownError|Error} As documented on publishCatalog.
 */
export async function writeVersionedJson(config, token, data, etag) {
  if (!nonblank(etag)) throw new Error('Reload the console before publishing.');
  const url = new URL(config.fileId, driveV2UploadUrl);
  url.searchParams.set('uploadType', 'media');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('fields', 'etag');
  let response;
  try {
    response = await fetch(url, {
      method: 'PUT',
      cache: 'no-store',
      credentials: 'omit',
      headers: signedHeaders(config, token, { 'Content-Type': 'application/json', 'If-Match': etag }),
      body: `${JSON.stringify(data, null, 2)}\n`,
      signal: AbortSignal.timeout(publishTimeoutMs)
    });
  } catch (error) {
    throw new PublishUnknownError(error);
  }
  if (response.status === 412) throw new PublishConflictError();
  if (!response.ok) throw new Error(`Drive did not save the defaults (HTTP ${response.status}).`);
  let saved;
  try {
    saved = await response.json();
  } catch (error) {
    throw new PublishUnknownError(error);
  }
  if (!nonblank(saved?.etag)) throw new PublishUnknownError(new Error('Drive did not report the new revision.'));
  return saved.etag;
}