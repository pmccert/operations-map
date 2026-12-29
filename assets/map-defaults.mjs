const driveFilesUrl = 'https://www.googleapis.com/drive/v3/files/';
const requestTimeoutMs = 5000; // Bound the extra wait before startup can use the bundled catalog.
const driveIdPattern = /^[A-Za-z0-9_-]+$/;
const folderMimeType = 'application/vnd.google-apps.folder';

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
const httpsUrl = value => {
  if (!text(value)) return false;
  if (!value) return true;
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === 'https:' && !url.username && !url.password &&
    ![...url.searchParams.keys()].some(key => /^(?:key|api[_-]?key|access[_-]?token|token|password|secret|signature)$/i.test(key));
};
const icon = object({ fa: nonblank, label: nonblank });
const color = value => text(value) && /^#[0-9a-f]{6}$/i.test(value);
const category = object({ value: nonblank }, {
  icon, color, visible: bool,
  colorMappingColumn: value => value === null || (Number.isInteger(value) && value >= 0),
  colorMappings: list(object({ value: nonblank, color })),
  colorMappingScheme: value => value === 'palette' || value === 'monochromatic',
  colorMappingBaseColor: color
});
const sheet = object({ name: nonblank }, {
  id: nonblank, rawUrl: httpsUrl, headers: list(text),
  columnHeaders: object({}, { address: nonblank, status: nonblank, label: nonblank, category: nonblank, severity: nonblank }),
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
 * Validates a publishable catalog against the bundled mode IDs.
 * Returns the original object unchanged, or throws for unsupported or invalid data.
 */
export function validateCatalog(value, baseline) {
  if (!catalog(value)) throw new Error('Invalid defaults catalog: check preset fields and URLs.');
  const ids = new Set(value.modes.map(entry => entry.id));
  if (ids.size !== value.modes.length || ids.size !== baseline.modes.length ||
      !baseline.modes.every(entry => ids.has(entry.id)) || !ids.has(value.defaultModeId)) {
    throw new Error('Defaults must contain each existing mode once and select a valid default mode.');
  }
  for (const { preset } of value.modes) {
    const sheetIds = preset.sheets.map(entry => entry.id).filter(Boolean);
    if (new Set(sheetIds).size !== sheetIds.length) throw new Error('Preset sheet IDs must be unique.');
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

/** Fetches uncached JSON with a deadline; HTTP errors and invalid JSON reject. */
export async function readJson(url, headers) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'omit', headers, signal: AbortSignal.timeout(requestTimeoutMs) });
  if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
  return response.json();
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

/** Reads the canonical defaults file without OAuth or browser credentials and validates the catalog. */
export async function readPublishedCatalog(config, baseline) {
  const url = new URL(config.fileId, driveFilesUrl);
  url.searchParams.set('alt', 'media');
  url.searchParams.set('supportsAllDrives', 'true');
  if (config.browserApiKey) url.searchParams.set('key', config.browserApiKey);
  const headers = config.resourceKey
    ? { 'X-Goog-Drive-Resource-Keys': `${config.fileId}/${config.resourceKey}` }
    : undefined;
  return validateCatalog(await readJson(url, headers), baseline);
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
