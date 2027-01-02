// Road-condition and detour documents: validation, merging, cached public reads, and shared-drive persistence.
import { PublishConflictError, readJson, readVersionedJson, writeVersionedJson } from '../assets/map-defaults.mjs';

const LEGACY_CONDITIONS = new Set(['icy', 'plowed', 'clear']);
const PLOW_STATUSES = new Set(['plowed', 'clear', 'unknown']);
const DRIVABILITY_STATUSES = new Set(['ok', 'icy', 'hazardous', 'unknown']);
const SAVE_ATTEMPTS = 3; // Rebase and retry when another save lands first.
const HTTPS_DIRECTORY = /^https:\/\/[^?#]+\/$/; // File IDs are appended to the cache address.
const DRIVE_ID = /^[A-Za-z0-9_-]+$/;

/** Raised when another user changed an item after this user last saw it. */
export class EditConflictError extends Error {
  constructor(keys) {
    super('Someone else changed the same item.');
    this.name = 'EditConflictError';
    this.keys = keys;
  }
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const isStamp = value => isText(value) && !Number.isNaN(Date.parse(value));
/** Who made a change: initials, or an email address saved by an earlier version. */
const isAuthor = value => isText(value) && Boolean(value.trim()) && value.length <= 254; // Longest email address.

/**
 * Initials to record for a Google account, so that shared files never carry a name or address.
 * @post Returns the uppercased first letters of the first and last words of `displayName`, skipping words
 *       that do not start with a letter. Without such a word, returns the first letter of `email`,
 *       or '' when neither has one.
 */
export function initialsFrom(displayName, email = '') {
  const words = String(displayName ?? '').split(/\s+/).filter(word => /^\p{L}/u.test(word));
  const picked = words.length > 1 ? [words[0], words.at(-1)] : words;
  const letters = picked.length ? picked : [String(email).match(/\p{L}/u)?.[0] ?? ''];
  return letters.map(word => [...word][0] ?? '').join('').toUpperCase();
}

/**
 * Validate a version 1 conditions document and migrate legacy single-condition reports in memory.
 * @post Every returned report has separate `plowStatus` and `drivability` fields. Legacy icy reports
 *       become Icy drivability with unknown plow status; legacy plowed and clear reports keep that status.
 * @throws {Error} Unless the document and every report satisfy the version 1 contract.
 */
export function validateConditions(doc) {
  if (!isObject(doc) || doc.version !== 1 || !isObject(doc.segments)) {
    throw new Error('The road conditions file is not valid.');
  }
  const segments = {};
  for (const [id, entry] of Object.entries(doc.segments)) {
    if (!isObject(entry)) throw new Error('The road conditions file is not valid.');
    let report = entry;
    if (Object.hasOwn(entry, 'condition')) {
      if (!LEGACY_CONDITIONS.has(entry.condition) || Object.hasOwn(entry, 'plowStatus') ||
          Object.hasOwn(entry, 'drivability')) {
        throw new Error('The road conditions file is not valid.');
      }
      report = {
        ...entry,
        plowStatus: entry.condition === 'plowed' || entry.condition === 'clear' ? entry.condition : 'unknown',
        drivability: entry.condition === 'icy' ? 'icy' : 'unknown'
      };
      delete report.condition;
    }
    const valid = PLOW_STATUSES.has(report.plowStatus) && DRIVABILITY_STATUSES.has(report.drivability) &&
      typeof report.cindered === 'boolean' && !(report.plowStatus === 'clear' && report.cindered) &&
      isStamp(report.updatedAt) && isAuthor(report.updatedBy);
    if (!valid) throw new Error('The road conditions file is not valid.');
    segments[id] = report;
  }
  return { ...doc, segments };
}

/** @throws {Error} Unless `doc` is a version 1 detours document with unique IDs. */
export function validateDetours(doc) {
  const valid = isObject(doc) && doc.version === 1 && Array.isArray(doc.detours) &&
    doc.detours.every(entry => isObject(entry) && isText(entry.id) && entry.id &&
      isText(entry.name) && entry.name.trim() && isText(entry.tcpName) && isText(entry.notes) &&
      typeof entry.active === 'boolean' && isStamp(entry.updatedAt) && isAuthor(entry.updatedBy) &&
      Array.isArray(entry.segments) && entry.segments.length &&
      entry.segments.every(step => isText(step?.id))) &&
    new Set(doc.detours.map(entry => entry.id)).size === doc.detours.length;
  if (!valid) throw new Error('The detours file is not valid.');
  return doc;
}

export const emptyConditions = () => ({ version: 1, segments: {} });
export const emptyDetours = () => ({ version: 1, detours: [] });

/** Throws when a stored item differs from the version the user was looking at. */
function assertUnchanged(current, seen, keys) {
  const changed = keys.filter(key => {
    const item = current(key);
    const known = seen[key];
    if (isObject(known)) {
      return (item?.updatedAt ?? null) !== known.updatedAt || (item?.updatedBy ?? null) !== known.updatedBy;
    }
    return (item?.updatedAt ?? null) !== (known ?? null);
  });
  if (changed.length) throw new EditConflictError(changed);
}

/**
 * Returns a copy of `doc` with each listed segment given its report, or its report removed when null.
 * @param {Record<string, object|null>} changes Report per segment ID.
 * @param {Record<string, string|null>|null} seen `updatedAt` per segment as the user saw it; null overwrites.
 * @throws {EditConflictError} When a listed segment changed since the user saw it; nothing is applied.
 */
export function setConditions(doc, changes, seen) {
  if (seen) assertUnchanged(id => doc.segments[id], seen, Object.keys(changes));
  const segments = { ...validateConditions(doc).segments };
  for (const [id, report] of Object.entries(changes)) {
    if (report) segments[id] = { ...report };
    else delete segments[id];
  }
  return validateConditions({ ...doc, segments });
}

/**
 * Returns a copy of `doc` with the detour added or replaced, or removed when `detour` is null.
 * @param {Record<string, string|{updatedAt: string, updatedBy: string}|null>|null} seen
 *        Version per ID as the user saw it; null overwrites. String timestamps remain supported.
 * @throws {EditConflictError} When the detour changed since the user saw it.
 */
export function setDetour(doc, id, detour, seen) {
  if (seen) assertUnchanged(key => doc.detours.find(entry => entry.id === key), seen, [id]);
  const detours = doc.detours.filter(entry => entry.id !== id);
  if (detour) detours.push(detour);
  detours.sort((a, b) => a.name.localeCompare(b.name));
  return validateDetours({ ...doc, detours });
}

/**
 * Applies only the editor's changes since `original` to the latest saved detour.
 * @param {object|null} original Detour when editing began, or null for a new detour.
 * @param {object|null} latest Newest saved detour, or null if it was deleted.
 * @param {object} edit The editor's proposed detour.
 * @pre Non-null detours are valid and have the same ID.
 * @param {boolean} activationIntent Whether the editor explicitly requested activation.
 * @post Preserves latest untouched fields and activation state unless activationIntent is true.
 *       If deleted, returns the proposed detour.
 * @throws {Error} If the inputs are invalid or IDs differ.
 */
export function rebaseDetour(original, latest, edit, activationIntent = false) {
  for (const item of [original, latest, edit]) {
    if (item === null && item !== edit) continue;
    validateDetours({ version: 1, detours: [item] });
    if (item.id !== edit.id) throw new Error('Cannot merge different detours.');
  }
  if (!latest) return edit;
  const merged = { ...latest, updatedAt: edit.updatedAt, updatedBy: edit.updatedBy };
  for (const field of ['name', 'tcpName', 'notes', 'segments']) {
    if (!original || JSON.stringify(edit[field]) !== JSON.stringify(original[field])) merged[field] = edit[field];
  }
  if (activationIntent) {
    merged.active = true;
    merged.activatedAt = edit.activatedAt;
    merged.activatedBy = edit.activatedBy;
  }
  return validateDetours({ version: 1, detours: [merged] }).detours[0];
}

/**
 * Reads `assets/roads-config.json`. `configured` is false until both shared-drive files are set.
 * @throws {Error} For malformed IDs, or a `cacheUrl` that is not an HTTPS address ending in `/`.
 */
export async function readRoadsConfig() {
  const config = await readJson(new URL('../assets/roads-config.json', import.meta.url));
  const files = [config?.conditions, config?.detours];
  if (!isText(config?.cacheUrl) || !HTTPS_DIRECTORY.test(config.cacheUrl) ||
      files.some(file => [file?.fileId, file?.resourceKey].some(value => !isText(value) || (value && !DRIVE_ID.test(value))))) {
    throw new Error('The road page configuration is invalid.');
  }
  return { ...config, configured: files.every(file => file.fileId) };
}

/**
 * Reads a link-readable shared file without sign-in, through the file cache so that map viewers
 * do not use Drive API quota.
 *
 * @pre `cacheUrl` comes from `readRoadsConfig`, and the cache's allowlist includes `file.fileId`.
 * @post Resolves to the validated document, which can be up to about a minute behind Drive.
 * @throws {Error} When the cache cannot provide the file or the document is invalid.
 */
export function readPublic(file, cacheUrl, validate) {
  return readJson(new URL(file.fileId, cacheUrl)).then(validate);
}

/** Reads a shared file as the signed-in user. */
export async function readSigned(file, token, validate) {
  return validate((await readVersionedJson(file, token)).data);
}

/**
 * Applies `change` to the latest saved document and writes it back only if nothing else was saved
 * in between, so edits to different items are merged.
 *
 * @returns {Promise<object>} The saved document.
 * @throws {EditConflictError} From `change`, when the same item was changed by someone else.
 * @throws {Error} For invalid data, repeated write conflicts, or Drive failures.
 */
export async function saveShared(file, token, validate, change) {
  for (let attempt = 1; ; attempt += 1) {
    const { data, etag } = await readVersionedJson(file, token);
    const next = change(validate(data));
    try {
      await writeVersionedJson(file, token, next, etag);
      return next;
    } catch (error) {
      if (!(error instanceof PublishConflictError)) throw error;
      if (attempt >= SAVE_ATTEMPTS) throw new Error('The file kept changing. Try saving again.', { cause: error });
    }
  }
}

/** Parses RFC 4180 CSV into rows of fields. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Reads traffic control points from the sheet's CSV export.
 * @post Rows without a name are skipped.
 * @throws {Error} When the Name or Status column is missing.
 */
export function parseControlPoints(csv) {
  const [header = [], ...rows] = parseCsv(csv);
  const column = name => header.findIndex(value => value.trim().toLowerCase() === name);
  const [name, status, location] = [column('name'), column('status'), column('location')];
  if (name < 0 || status < 0) throw new Error('The Traffic Control Points sheet needs Name and Status columns.');
  return rows.filter(row => row[name]?.trim()).map(row => ({
    name: row[name].trim(),
    status: (row[status] ?? '').trim(),
    location: (row[location] ?? '').trim()
  }));
}

/** Returns true when a control point's status calls for considering a detour. */
export const needsDetour = status => ['slowdown', 'gridlock'].includes(status.trim().toLowerCase());
