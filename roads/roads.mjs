// Page behavior for highway condition reports and detour routes.
import { readJson } from '../assets/map-defaults.mjs';
import { STALE_MS, buildNetwork, route, segmentLabel } from './network.mjs';
import {
  EditConflictError, emptyConditions, emptyDetours, initialsFrom, needsDetour, parseControlPoints, readPublic,
  readRoadsConfig, readSigned, rebaseDetour, saveShared, setConditions, setDetour, validateConditions, validateDetours
} from './store.mjs';

const POLL_MS = 15000; // Shared files and control points refresh every 15 seconds.
const FEED_MS = 60000; // Street geometry and plow status refresh every minute.
const FETCH_TIMEOUT_MS = 30000; // The street feed can be slow on a cold start.
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const CENTER = [34.857, -119.155]; // Pine Mountain Club, in latitude/longitude.
const ZOOM = 13; // Town overview until roads load.
const CONDITION_STYLES = {
  plowed: { color: '#003b8e', weight: 6, dashArray: null },
  clear: { color: '#009e73', weight: 3, dashArray: null },
  unknown: { color: '#808080', weight: 3, dashArray: '12 6' }
};
const DRIVABILITY_STYLES = {
  icy: { color: '#8bdcf0', borderColor: '#003b8e', label: 'Icy', icon: '❄' },
  hazardous: { color: '#d55e00', borderColor: '#8b3800', label: 'Hazardous', icon: '⚠' }
};
const DRIVABILITY_BORDER_WEIGHT = 14; // Two-pixel border on each side of the ten-pixel drivability stroke.
const CINDER_DASH = '0 8'; // Round dots every eight pixels, so even a ten-pixel piece shows two.
const CINDER_STROKES = [
  { color: '#fff', weight: 6.5 }, // White ring one pixel wide around each dot.
  { color: '#5c3e3c', weight: 4.5 } // Four-and-a-half-pixel cinder dot.
];
const DOCS = {
  conditions: { validate: validateConditions, empty: emptyConditions, label: 'Road conditions' },
  detours: { validate: validateDetours, empty: emptyDetours, label: 'Detours' }
};
const PLOW_WARNINGS = /icy|hazard|unplowed|not servi/i;

const byId = id => document.getElementById(id);
const isPreview = location.pathname.includes('/preview/');
const state = {
  config: null, practice: true, token: null, email: '', initials: '', network: null, streets: null, highway: null,
  conditions: emptyConditions(), detours: emptyDetours(), points: [],
  loaded: { conditions: false, detours: false },
  tab: 'conditions',
  selected: new Map(), // Segment ID to the report time the user saw when selecting it.
  pending: new Map(), // Segment ID to an unsaved change: its report (null for unknown) and the time seen.
  saving: false,
  savingDetour: false,
  inspected: null, // Segment last clicked, shown in the card when nothing is pointed at.
  rove: null, // Strip segment reachable with Tab; arrow keys move between the rest.
  draft: null, // Detour being edited.
  shown: null, // Detour ID highlighted on the map.
  errors: new Map()
};

const map = L.map('map').setView(CENTER, ZOOM);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxNativeZoom: 19, // Highest native OpenStreetMap tile zoom.
  maxZoom: 20 // Allow one extra level of road detail through over-zoom.
}).addTo(map);
const roadLayer = L.layerGroup().addTo(map);
let fitted = false;
let renderedLists = '';
const revisions = { conditions: 0, detours: 0 }; // Counts this page's saves, to discard older reads.

const canEdit = () => state.practice || Boolean(state.token);

/** Creates an element with text-safe children. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== ''));
  return node;
}

/** Records or clears a named problem and shows all current problems in the status line. */
function report(source, message) {
  if (message) state.errors.set(source, message);
  else state.errors.delete(source);
  byId('status').textContent = [...state.errors.values()].join(' ') ||
    (state.network ? '' : 'Loading roads…');
}

const conditionOf = id => state.conditions.segments[id];
const isStale = entry => Date.now() - Date.parse(entry.updatedAt) > STALE_MS;

/** The condition to draw: an unsaved change when there is one, otherwise the saved report. */
function shownEntry(id) {
  const change = state.pending.get(id);
  if (!change) return conditionOf(id);
  return change.report ? { ...change.report, unsaved: true } : undefined;
}

/** Email addresses saved by earlier versions, and initials, are shown only to editors. */
const byLine = author => (state.token || state.practice ? `${author}, ` : '');

/** Describes a segment's unsaved change, or its report including age. */
function describeReport(id) {
  const entry = shownEntry(id);
  const plowStatus = entry?.plowStatus ?? 'unknown';
  const drivability = entry?.drivability ?? 'unknown';
  const drivabilityLabel = drivability === 'ok' ? 'OK'
    : drivability === 'unknown' ? '' : drivability[0].toUpperCase() + drivability.slice(1);
  const text = [
    plowStatus === 'unknown' ? 'Plow status unknown' : `Plow status ${plowStatus}`,
    drivabilityLabel ? `Drivability ${drivabilityLabel}` : '',
    entry?.cindered ? 'cindered' : ''
  ].filter(Boolean).join(', ');
  if (state.pending.has(id)) return `${text} · not saved yet`;
  if (!entry) return text;
  return `${text} · ${byLine(entry.updatedBy)}` +
    `${new Date(entry.updatedAt).toLocaleString()}${isStale(entry) ? ' · STALE' : ''}`;
}

/** Returns the reasons a route step may be unsafe. */
function hazards(steps) {
  const found = new Set();
  for (const { id } of steps) {
    const segment = state.network?.segments.get(id);
    if (!segment) found.add('Part of this route no longer matches the road map. Redraw it.');
    else if (segment.network === 'pmc') {
      if (PLOW_WARNINGS.test(segment.status)) found.add(`${segment.name} is reported ${segment.status}.`);
      if (['icy', 'hazardous'].includes(segment.drivability)) {
        found.add(`${segment.name} is reported ${segment.drivability}.`);
      }
    } else if (['icy', 'hazardous'].includes(conditionOf(id)?.drivability)) {
      found.add(`${segment.name} is reported ${conditionOf(id).drivability}.`);
    }
  }
  return [...found];
}

const latLngs = segment => segment.coords.map(([lng, lat]) => [lat, lng]);

/**
 * Create an accessible-map decorative warning triangle for drivability.
 * @pre `segment` belongs to the current road network and `drivability` is a warning state.
 * @post Returns a noninteractive marker with a built-in icy or hazardous symbol.
 */
function symbol(segment, drivability) {
  const points = latLngs(segment);
  const middle = Math.floor((points.length - 1) / 2);
  const [a, b] = [points[middle], points[middle + 1]];
  if (!DRIVABILITY_STYLES[drivability]) throw new Error(`Invalid highway drivability warning: ${drivability}`);
  const marker = window.SnowplowOverlay.warningShape(drivability);
  return L.marker([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], {
    interactive: false, keyboard: false,
    icon: L.divIcon({ className: `map-symbol ${drivability}`, iconSize: [20, 20],
      html: `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">${marker}</svg>` })
  });
}

/** Highlights a detour's roads. */
function drawRoute(steps) {
  for (const { id } of steps) {
    const segment = state.network.segments.get(id);
    if (!segment) continue;
    L.polyline(latLngs(segment), { color: '#a855f7', weight: 12, opacity: 0.55, interactive: false }).addTo(roadLayer);
  }
}

let clearHighlight = () => {};

/** Fills the corner card for a segment, or hides it when the segment does not exist. */
function showCard(id) {
  const segment = state.network?.segments.get(id);
  byId('segment-card').hidden = !segment;
  if (!segment) return;
  const detail = segment.network === 'mph' ? `Road Status: ${describeReport(id)}` : segment.status && `Plow status: ${segment.status}`;
  byId('segment-card').replaceChildren(
    el('strong', {}, segmentLabel(state.network, id)), detail ? el('span', {}, detail) : '');
}

/** Points out one segment on the map, on the strip, and in the card until `endPreview`. */
function preview(id) {
  endPreview();
  const segment = state.network.segments.get(id);
  const remove = window.SnowplowOverlay.highlightSegment(map, latLngs(segment));
  const cell = byId(`strip-${id}`);
  cell?.classList.add('hover');
  showCard(id);
  clearHighlight = () => {
    remove();
    cell?.classList.remove('hover');
  };
}

function endPreview() {
  clearHighlight();
  clearHighlight = () => {};
  showCard(state.inspected);
}

/** Records a clicked segment and, when `pickable`, selects it or adds it to the route. */
function choose(id, pickable) {
  state.inspected = id;
  if (pickable) pick(id);
  showCard(id);
}

/**
 * Draws the highway as one bar, west on the left, with a button per segment sized by its length.
 * @post Hidden outside the conditions tab or without highway data. Exactly one button is a Tab stop.
 */
function renderStrip() {
  const highway = [...(state.network?.segments.values() ?? [])].filter(segment => segment.network === 'mph')
    .sort((a, b) => b.miles[0] - a.miles[0]);
  const hidden = state.tab !== 'conditions' || !highway.length;
  if (byId('strip').hidden !== hidden) {
    byId('strip').hidden = hidden;
    map.invalidateSize();
  }
  if (hidden) return;
  if (!highway.some(segment => segment.id === state.rove)) state.rove = highway[0].id;
  byId('strip-west').textContent = `West end, mile ${highway[0].miles[1].toFixed(1)}`;
  byId('strip-cells').replaceChildren(...highway.map((segment, index) => {
    const { id } = segment;
    const entry = shownEntry(id);
    const selected = state.selected.has(id);
    const classes = [entry?.plowStatus ?? 'unknown',
      entry?.drivability && entry.drivability !== 'unknown' && `drivability-${entry.drivability}`,
      entry?.cindered && 'cindered',
      entry && !entry.unsaved && isStale(entry) && 'stale', state.pending.has(id) && 'pending',
      selected && 'selected'];
    const cell = el('button', {
      type: 'button', id: `strip-${id}`, className: classes.filter(Boolean).join(' '),
      tabIndex: id === state.rove ? 0 : -1,
      ariaLabel: `${segmentLabel(state.network, id)}: ${describeReport(id)}`
    }, DRIVABILITY_STYLES[entry?.drivability]?.icon ?? '');
    cell.dataset.segment = id;
    cell.style.flexGrow = segment.length;
    cell.setAttribute('aria-pressed', String(selected));
    cell.addEventListener('click', () => choose(id, true));
    cell.addEventListener('mouseenter', () => preview(id));
    cell.addEventListener('mouseleave', endPreview);
    cell.addEventListener('blur', endPreview);
    cell.addEventListener('focus', () => {
      byId(`strip-${state.rove}`).tabIndex = -1;
      cell.tabIndex = 0;
      state.rove = id;
      preview(id);
    });
    cell.addEventListener('keydown', event => {
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: highway.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      byId(`strip-${highway[next]?.id}`)?.focus();
    });
    return cell;
  }));
}

let drag = null; // Strip drag in progress: pointer, first and current piece, and whether it selects.

/** Returns the strip piece under a horizontal position, clamped to the ends of the bar. */
function pieceAt(x) {
  const cells = [...byId('strip-cells').children];
  const index = cells.findIndex(cell => x <= cell.getBoundingClientRect().right);
  return index < 0 ? cells.length - 1 : index;
}

const inDrag = index => index >= Math.min(drag.from, drag.to) && index <= Math.max(drag.from, drag.to);

/** The selected segment IDs to draw, including what a drag in progress would select or clear. */
function shownSelection() {
  const ids = new Set(state.selected.keys());
  if (drag?.moved) {
    [...byId('strip-cells').children].forEach(({ dataset: { segment } }, index) => {
      if (!inDrag(index)) return;
      if (drag.add) ids.add(segment);
      else ids.delete(segment);
    });
  }
  return ids;
}

byId('strip-cells').addEventListener('pointerdown', event => {
  const cell = event.target.closest('button');
  if (!cell || !event.isPrimary || event.button !== 0) return;
  const from = [...byId('strip-cells').children].indexOf(cell);
  drag = { pointer: event.pointerId, from, to: from, moved: false, add: !state.selected.has(cell.dataset.segment) };
});

// While dragging, the strip and map show the pending selection; state changes once, on release.
window.addEventListener('pointermove', event => {
  if (event.pointerId !== drag?.pointer) return;
  const to = pieceAt(event.clientX);
  if (to === drag.to) return;
  drag.to = to;
  drag.moved = true;
  const selection = shownSelection();
  const cells = [...byId('strip-cells').children];
  for (const cell of cells) cell.classList.toggle('selected', selection.has(cell.dataset.segment));
  renderMap();
  preview(cells[to].dataset.segment);
});

window.addEventListener('pointerup', event => {
  if (event.pointerId !== drag?.pointer) return;
  if (drag.moved) {
    const cells = [...byId('strip-cells').children];
    for (const { dataset: { segment } } of cells.filter((cell, index) => inDrag(index))) {
      if (!drag.add) state.selected.delete(segment);
      else if (!state.selected.has(segment)) state.selected.set(segment, conditionOf(segment)?.updatedAt ?? null);
    }
    const last = cells[drag.to];
    state.inspected = last.dataset.segment;
    last.focus(); // render() keeps focus here, so the card shows where the drag ended.
    render();
  }
  drag = null;
});

window.addEventListener('pointercancel', event => {
  if (event.pointerId !== drag?.pointer) return;
  drag = null;
  render();
});

/** Redraws every road from current state. */
function renderMap() {
  endPreview();
  roadLayer.clearLayers();
  if (!state.network) return;
  if (state.tab === 'detours') {
    for (const detour of state.detours.detours) {
      if (!state.draft && (detour.active || detour.id === state.shown)) drawRoute(detour.segments);
    }
    if (state.draft) drawRoute(state.draft.segments);
  }
  const selection = shownSelection();
  for (const segment of state.network.segments.values()) {
    const highway = segment.network === 'mph';
    if (!highway && state.tab === 'conditions') continue; // Condition reports cover only the highway.
    const entry = shownEntry(segment.id);
    const stale = entry && !entry.unsaved && isStale(entry);
    const style = highway
      ? { ...CONDITION_STYLES[entry?.plowStatus ?? 'unknown'], opacity: stale ? 0.55 : 1 }
      : { color: segment.drivable ? '#64748b' : '#cbd5e1', weight: 3, dashArray: null, opacity: 0.8 };
    if (selection.has(segment.id) && state.tab === 'conditions') {
      L.polyline(latLngs(segment), { color: '#facc15', weight: 16, interactive: false }).addTo(roadLayer);
    }
    if (state.pending.has(segment.id) && state.tab === 'conditions') {
      L.polyline(latLngs(segment), { color: '#17202a', weight: 11, interactive: false }).addTo(roadLayer);
    }
    const driveStyle = DRIVABILITY_STYLES[entry?.drivability];
    if (highway && driveStyle) {
      L.polyline(latLngs(segment), { color: driveStyle.borderColor, weight: DRIVABILITY_BORDER_WEIGHT, opacity: stale ? 0.55 : 1,
        interactive: false }).addTo(roadLayer);
      L.polyline(latLngs(segment), { color: driveStyle.color, weight: 10, opacity: stale ? 0.55 : 1,
        interactive: false }).addTo(roadLayer);
    }
    L.polyline(latLngs(segment), { ...style, interactive: false }).addTo(roadLayer);
    if (highway && entry?.cindered) {
      for (const stroke of CINDER_STROKES) {
        L.polyline(latLngs(segment), { ...stroke, dashArray: CINDER_DASH, interactive: false }).addTo(roadLayer);
      }
    }
    if (highway && DRIVABILITY_STYLES[entry?.drivability]) {
      symbol(segment, entry.drivability).addTo(roadLayer);
    }
    const pickable = state.tab === 'conditions' ? highway : Boolean(state.draft) && canEdit() && segment.drivable;
    // A wide transparent line gives touch users a usable target.
    const target = L.polyline(latLngs(segment),
      { color: '#000', opacity: 0, weight: 18, bubblingMouseEvents: false }).addTo(roadLayer);
    target.on('mouseover', () => preview(segment.id));
    target.on('mouseout', endPreview);
    target.on('click', () => choose(segment.id, pickable));
  }
}

/** Handles choosing a segment on the map. */
function pick(id) {
  if (state.tab === 'detours') {
    if (!state.savingDetour) addWaypoint(id);
    return;
  }
  if (state.selected.has(id)) state.selected.delete(id);
  else state.selected.set(id, conditionOf(id)?.updatedAt ?? null);
  render();
}

function addWaypoint(id) {
  if (!state.draft) return;
  const waypoints = [...state.draft.waypoints, id];
  try {
    state.draft.segments = route(state.network, waypoints);
    state.draft.waypoints = waypoints;
    report('route');
  } catch (error) {
    report('route', error.message);
  }
  render();
}

function renderReportForm() {
  const hasHighway = [...(state.network?.segments.values() ?? [])].some(segment => segment.network === 'mph');
  byId('highway-missing').hidden = !state.network || hasHighway;
  byId('report-form').hidden = !hasHighway;
}

function renderDetourList() {
  // Shown to everyone; without sign-in it stays focusable so that its tooltip can explain why it does nothing.
  byId('new-detour').hidden = Boolean(state.draft) || !state.network;
  byId('new-detour').setAttribute('aria-disabled', String(!canEdit() || state.savingDetour));
  const items = state.detours.detours.map(detour => {
    const point = state.points.find(entry => entry.name.toLowerCase() === detour.tcpName.toLowerCase());
    const tcp = !detour.tcpName ? 'No control point'
      : point ? `${point.name}: ${point.status || 'no status'}` : `${detour.tcpName}: not in the control points sheet`;
    const advice = point && needsDetour(point.status) && !detour.active ? `${point.status} reported. Consider activating.`
      : point && !needsDetour(point.status) && detour.active && point.status ? 'Traffic has recovered. Consider deactivating.'
        : '';
    const actions = el('div', { className: 'actions' });
    const button = (action, text, handler) => {
      const node = el('button', { type: 'button', id: `${action}-${detour.id}` }, text);
      if (action !== 'show') node.disabled = state.savingDetour;
      node.addEventListener('click', handler);
      actions.append(node);
    };
    button('show', state.shown === detour.id ? 'Hide' : 'Show', () => {
      state.shown = state.shown === detour.id ? null : detour.id;
      render();
    });
    if (canEdit()) {
      button('active', detour.active ? 'Deactivate' : 'Activate', () => toggleDetour(detour));
      button('edit', 'Edit', () => editDetour(detour));
      button('delete', 'Delete', () => {
        if (confirm(`Delete the detour "${detour.name}"?`)) {
          save('detours', (doc, seen) => setDetour(doc, detour.id, null, seen),
            { [detour.id]: { updatedAt: detour.updatedAt, updatedBy: detour.updatedBy } });
        }
      });
    }
    return el('li', {},
      el('strong', {}, detour.name), detour.active ? ' — ACTIVE' : '',
      el('span', { className: 'meta' }, tcp),
      detour.notes ? el('span', { className: 'meta' }, detour.notes) : null,
      el('span', { className: 'meta' }, `Updated ${byLine(detour.updatedBy)}${new Date(detour.updatedAt).toLocaleString()}`),
      advice ? el('span', { className: 'warning' }, advice) : null,
      ...hazards(detour.segments).map(text => el('span', { className: 'meta warning' }, text)),
      actions);
  });
  byId('detour-list').replaceChildren(...(items.length ? items : [el('li', {}, 'No detours saved.')]));
  const slow = state.points.filter(point => needsDetour(point.status));
  byId('tcp-status').textContent = slow.length
    ? `Slow traffic at: ${slow.map(point => `${point.name} (${point.status})`).join(', ')}.`
    : 'No control point reports a slowdown.';
  byId('tcp-names').replaceChildren(...state.points.map(point => el('option', { value: point.name })));
}

function renderDraft() {
  byId('detour-form').hidden = !state.draft || !canEdit();
  if (!state.draft) return;
  const { segments } = state.draft;
  const meters = segments.reduce((sum, step) => sum + (state.network.segments.get(step.id)?.length ?? 0), 0);
  byId('route-summary').textContent = segments.length
    ? `${segments.length} segment(s), ${(meters / 1609.34).toFixed(1)} miles. ${hazards(segments).join(' ')}`
    : 'No route yet.';
  byId('route-steps').replaceChildren(...segments.map(step => el('li', {}, segmentLabel(state.network, step.id))));
}

const chosenPlowStatus = () => byId('apply-form').elements.plowStatus.value; // Empty until one is picked.
const chosenDrivability = () => byId('apply-form').elements.drivability.value; // Empty until one is picked.

/** Enables Apply when a selected segment has at least one chosen field to update. */
function updateApply() {
  const plowStatus = chosenPlowStatus();
  byId('apply-report').disabled = !state.selected.size || (!plowStatus && !chosenDrivability());
  byId('cindered').disabled = plowStatus !== 'plowed';
}

/** Redraws the map and panel, keeping keyboard focus on rebuilt controls. */
function render() {
  for (const tab of ['conditions', 'detours']) byId(tab).hidden = state.tab !== tab;
  byId('mode-name').textContent = state.tab === 'detours' ? 'PMC Detours' : 'MPH Conditions';
  document.title = `Road Segment Status Editor: ${byId('mode-name').textContent}`;
  renderSaveNotes();
  byId('sign-in').hidden = Boolean(state.token) || state.practice;
  byId('sign-out').hidden = !state.token;
  byId('sign-out').disabled = state.savingDetour;
  byId('signed-in').hidden = !state.token;
  byId('signed-in').textContent = state.email ? `Signed in as ${state.email}` : 'Signed in';
  byId('selection-count').textContent = `${state.selected.size} segment(s) selected.`;
  updateApply();
  const unsaved = state.pending.size;
  byId('pending-count').textContent = `${unsaved} unsaved change(s).` +
    (unsaved && !canEdit() ? ' Sign in to save.' : '');
  byId('save-report').disabled = !canEdit() || !unsaved || state.saving;
  byId('discard-report').disabled = !unsaved;
  const focused = document.activeElement?.id;
  renderReportForm();
  renderDetourList();
  renderDraft();
  for (const control of byId('detour-form').querySelectorAll('input, textarea, button')) {
    control.disabled = state.savingDetour;
  }
  renderStrip();
  renderMap();
  if (focused) byId(focused)?.focus();
}

/** Rerenders only when polled data changed, so refreshes do not disturb the user. */
function renderIfChanged() {
  const signature = JSON.stringify([state.conditions, state.detours, state.points,
    Object.values(state.conditions.segments).filter(isStale).length]);
  if (signature === renderedLists) return;
  renderedLists = signature;
  render();
}

/** Tells editors what each save puts in the shared files, which anyone with the link can read. */
function renderSaveNotes() {
  const who = state.initials ? `your initials (${state.initials})` : 'your initials';
  const note = text => (state.practice ? 'Practice mode: nothing is saved.'
    : `${text} Anyone with the file link can read it.`);
  byId('report-save-note').textContent = note(
    `Saving records each changed piece's status, whether it is cindered, the time, and ${who}. ` +
    'A report is removed only when both statuses are Unknown and it is not cindered.');
  byId('detour-save-note').textContent = note(
    `Saving records the name, control point, notes, route, whether it is active, the time, and ${who}.`);
  byId('toggle-save-note').textContent = note(`Activating or deactivating a detour records the time and ${who}.`);
  byId('toggle-save-note').hidden = !canEdit() || !state.detours.detours.length;
}

/**
 * Returns who to record on a change: the signed-in user's initials, or a placeholder in practice mode.
 * @post Returns null, and says why, when signed in before the account is known; nothing may be saved then.
 */
function author() {
  if (state.practice) return 'practice';
  if (!state.initials) {
    report('author', 'Not saved: your initials are not known yet. Wait a moment, or sign out and sign in again.');
    return null;
  }
  report('author');
  return state.initials;
}

/**
 * Prompts for a detour conflict resolution.
 * @param {object|null} latest The newest saved detour, or null if it was deleted.
 * @pre The detour conflict dialog exists in the page.
 * @post Returns 'review', 'overwrite', 'cancel', or '' after the dialog closes.
 * @returns {Promise<string>} The user's chosen conflict resolution.
 */
function askDetourConflict(latest) {
  const dialog = byId('detour-conflict-dialog');
  byId('detour-conflict-detail').textContent = latest
    ? `It is now saved by ${latest.updatedBy} at ${new Date(latest.updatedAt).toLocaleString()}. ` +
      'Load the latest version and review your edits before saving, or force your version over it.'
    : 'The detour was deleted after you opened it. Load the latest file and apply your edits for review, ' +
      'force your version to recreate it, or cancel.';
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
  });
}

/**
 * Applies an edit locally in practice mode, otherwise to the shared file.
 * @param {(doc: object, seen: object|null) => object} change Pure document edit.
 * @param {object|null} conflictEdit Detour draft to rebase when this detour edit conflicts.
 * @param {boolean} activationIntent Whether the draft explicitly requested activation.
 * @returns {Promise<boolean>} Whether the edit was saved.
 */
async function save(kind, change, seen, conflictEdit = null, activationIntent = false) {
  if (kind !== 'detours') return saveChange(kind, change, seen, conflictEdit);
  if (state.savingDetour) return false;
  state.savingDetour = true;
  render();
  try {
    return await saveChange(kind, change, seen, conflictEdit, activationIntent);
  } finally {
    state.savingDetour = false;
    render();
  }
}

/**
 * Saves one change, resolving conflicts without releasing the detour save lock.
 * @pre Detour saves hold the lock in `save`; `change` validates the resulting document.
 * @post Returns true only after a successful save; failed or cancelled drafts remain unsaved.
 * @param {string} kind Document kind to save.
 * @param {Function} change Applies the proposed change to the latest document.
 * @param {object|null} seen Versions seen for conflict detection.
 * @param {object|null} conflictEdit Detour draft to rebase when this detour edit conflicts.
 * @param {boolean} activationIntent Whether the draft explicitly requested activation.
 * @returns {Promise<boolean>} Whether the edit was saved.
 */
async function saveChange(kind, change, seen, conflictEdit, activationIntent = false) {
  try {
    if (state.practice) {
      state[kind] = change(state[kind], seen);
    } else {
      if (!state.token) throw new Error('Sign in to save.');
      report('save', 'Saving…');
      state[kind] = await saveShared(state.config[kind], state.token, DOCS[kind].validate, doc => change(doc, seen));
      revisions[kind] += 1;
    }
    report('save');
    render();
    return true;
  } catch (error) {
    if (error instanceof EditConflictError) {
      report('save');
      if (kind === 'detours' && conflictEdit) {
        let doc;
        try {
          doc = state.practice ? state.detours : await readSigned(state.config.detours, state.token, validateDetours);
        } catch (loadError) {
          if (loadError.status === 401) expireSession();
          report('save', `Not saved: the latest detours could not be loaded: ${loadError.message}`);
          return false;
        }
        revisions.detours += 1;
        state.detours = doc;
        state.loaded.detours = true;
        report('detours');
        const latest = doc.detours.find(detour => detour.id === conflictEdit.id) ?? null;
        const choice = await askDetourConflict(latest);
        if (choice === 'review' && conflictEdit) {
          const merged = rebaseDetour(state.draft.original, latest, conflictEdit, activationIntent);
          state.draft.original = latest;
          state.draft.segments = merged.segments;
          state.draft.waypoints = merged.segments.map(step => step.id);
          byId('detour-name').value = merged.name;
          byId('detour-tcp').value = merged.tcpName;
          byId('detour-notes').value = merged.notes;
          report('save', 'Latest detour loaded. Review your changes, then save again.');
          render();
          byId('detour-name').focus();
          return false;
        }
        if (choice === 'overwrite') return saveChange(kind, change, null, conflictEdit);
        report('save', 'Not saved. Your detour draft is still open.');
        render();
        return false;
      }
      if (confirm('Someone else changed the same item after you selected it. Replace their change with yours?')) {
        return saveChange(kind, change, null, conflictEdit);
      }
      report('save', kind === 'conditions'
        ? 'Not saved. Your changes are still marked here; discard them to see the latest.'
        : 'Not saved. The latest version is shown.');
      await refreshDocs();
      return false;
    }
    if (error.status === 401) expireSession();
    report('save', `Not saved: ${error.message}`);
    return false;
  }
}

/**
 * Stage selected plow-status and drivability changes without saving them.
 * @param {'plowed'|'clear'|'unknown'|''} plowStatus Empty preserves the existing plow status.
 * @param {'ok'|'icy'|'hazardous'|'unknown'|''} drivability Empty preserves existing drivability.
 * @pre At least one field is selected and every selected segment has a seen report version.
 * @post Reports retain unchanged fields; fully unknown, uncindered reports are removed.
 */
function mark(plowStatus, drivability) {
  if (!plowStatus && !drivability) throw new Error('Choose plow status or drivability before applying.');
  if ((plowStatus && !['plowed', 'clear', 'unknown'].includes(plowStatus)) ||
      (drivability && !['ok', 'icy', 'hazardous', 'unknown'].includes(drivability))) {
    throw new Error('Choose a supported plow status and drivability value.');
  }
  for (const [id, seen] of state.selected) {
    const current = shownEntry(id) ?? { plowStatus: 'unknown', drivability: 'unknown', cindered: false };
    const next = {
      plowStatus: plowStatus || current.plowStatus,
      drivability: drivability || current.drivability,
      cindered: plowStatus === 'plowed' ? byId('cindered').checked
        : plowStatus === 'clear' ? false : current.cindered
    };
    const report = next.plowStatus === 'unknown' && next.drivability === 'unknown' && !next.cindered ? null : next;
    if (!report && !conditionOf(id)) state.pending.delete(id); // Already unknown: nothing to save.
    // Keep what was seen when first staged, even "no report", so later reports still count as conflicts.
    else state.pending.set(id, { report, seen: state.pending.has(id) ? state.pending.get(id).seen : seen });
  }
  state.selected.clear();
  byId('apply-form').reset(); // The next selection starts without a status.
  render();
}

/** Writes all staged conditions in one save; they stay staged when the save does not happen. */
async function savePending() {
  const by = author();
  if (!by || !state.pending.size || state.saving) return;
  const batch = [...state.pending];
  const updatedAt = new Date().toISOString();
  const changes = Object.fromEntries(batch.map(([id, { report }]) =>
    [id, report && { ...report, updatedAt, updatedBy: by }]));
  const seen = Object.fromEntries(batch.map(([id, change]) => [id, change.seen]));
  state.saving = true;
  render();
  const saved = await save('conditions', (doc, known) => setConditions(doc, changes, known), seen);
  state.saving = false;
  // Changes staged while the save was running are kept.
  if (saved) {
    for (const [id, change] of batch) {
      const later = state.pending.get(id);
      if (later === change) state.pending.delete(id);
      else if (later) later.seen = changes[id]?.updatedAt ?? null; // This save is not someone else's change.
    }
  }
  render();
}

function toggleDetour(detour) {
  const by = author();
  if (!by) return;
  const now = new Date().toISOString();
  const next = { ...detour, active: !detour.active, updatedAt: now, updatedBy: by };
  next.activatedAt = next.active ? now : null;
  next.activatedBy = next.active ? by : null;
  save('detours', (doc, seen) => setDetour(doc, detour.id, next, seen),
    { [detour.id]: { updatedAt: detour.updatedAt, updatedBy: detour.updatedBy } });
}

function editDetour(detour) {
  state.draft = {
    original: detour, id: detour?.id ?? crypto.randomUUID(),
    // Adjacent segments route back to themselves, so a saved route can be extended or stepped back.
    segments: detour?.segments ?? [], waypoints: detour?.segments.map(step => step.id) ?? []
  };
  byId('detour-form').reset();
  byId('detour-form-title').textContent = detour ? `Edit ${detour.name}` : 'New detour';
  byId('detour-name').value = detour?.name ?? '';
  byId('detour-tcp').value = detour?.tcpName ?? '';
  byId('detour-notes').value = detour?.notes ?? '';
  byId('route-details').open = false;
  render();
  byId('detour-name').focus();
}

function closeDraft() {
  state.draft = null;
  report('route');
  render();
}

/** Loads the shared files: signed in directly from Drive as the user, otherwise through the file cache. */
async function refreshDocs() {
  if (state.practice) return;
  const { config, token } = state;
  await Promise.all(Object.entries(DOCS).map(async ([kind, { validate, label }]) => {
    const revision = revisions[kind];
    try {
      const doc = token ? await readSigned(config[kind], token, validate)
        : await readPublic(config[kind], config.cacheUrl, validate);
      if (revision !== revisions[kind]) return; // A save finished meanwhile; this copy may predate it.
      state[kind] = doc;
      state.loaded[kind] = true;
      report(kind);
    } catch (error) {
      if (error.status === 401 && token === state.token) expireSession();
      report(kind, `${label} could not be loaded${state.loaded[kind] ? '; showing the last copy' : ''}: ${error.message}`);
    }
  }));
}

async function loadControlPoints() {
  try {
    const modes = await readJson(new URL('../assets/disaster-modes.json', import.meta.url));
    const sheet = modes.modes.flatMap(mode => mode.preset.sheets).find(entry => entry.name === 'Traffic');
    const sheetId = /\/d\/([A-Za-z0-9_-]+)/.exec(sheet?.rawUrl ?? '')?.[1];
    if (!sheetId) throw new Error('No "Traffic" sheet is configured.');
    const response = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv`,
      { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.points = parseControlPoints(await response.text());
    report('points');
  } catch (error) {
    report('points', `Traffic control points could not be loaded: ${error.message}`);
  }
}

async function loadNetwork() {
  try {
    const url = window.SnowplowOverlay?.feedUrl;
    if (!url) throw new Error('The street feed address is unavailable.');
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const streets = await response.json();
    if (state.config?.highwaySegments && !state.highway) {
      try {
        const source = new URL(state.config.highwaySegments, new URL('../assets/', import.meta.url));
        state.highway = await readJson(source);
        // The county's terms require attribution and its disclaimer wherever the data is shown.
        const terms = el('a', { href: new URL('highway-disclaimer.txt', source).href }, 'terms and disclaimer');
        map.attributionControl.addAttribution(`Highway: Kern County Centerline Roads (${terms.outerHTML})`);
        report('highway');
      } catch (error) {
        report('highway', `Highway geometry could not be loaded: ${error.message}`);
      }
    }
    const signature = JSON.stringify([streets.features, Boolean(state.highway)]);
    if (signature === state.streets) return;
    state.network = buildNetwork({ pmc: streets, mph: state.highway });
    state.streets = signature;
    report('network');
    report('junctions', state.network.unjoined.length
      ? `Routes cannot turn between the highway and ${state.network.unjoined.join(', ')}; ` +
        'the highway segments need regenerating.'
      : '');
    render();
    if (!fitted && state.network.segments.size) {
      fitted = true;
      map.fitBounds(L.latLngBounds([...state.network.segments.values()].flatMap(latLngs)));
    }
  } catch (error) {
    report('network', `Roads could not be loaded: ${error.message}`);
  }
}

function signOut() {
  state.selected.clear();
  state.draft = null;
  expireSession();
  report('auth');
}

/** Drops a rejected token but keeps unfinished edits, so signing in again resumes them. */
function expireSession() {
  state.token = null;
  state.email = '';
  state.initials = '';
  report('auth', 'Your sign-in expired. Sign in again; unsaved work is kept.');
  render();
}

/**
 * Looks up which account signed in, using Drive so no extra permission is requested.
 * @pre `token` is an access token with the Drive scope.
 * @post Sets `state.email` for display and `state.initials` for recording, unless signed out or signed
 *       in again meanwhile. Failure is reported and leaves the page signed in without either.
 */
async function showAccount(token) {
  try {
    const response = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
      { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { displayName, emailAddress: email } = (await response.json()).user ?? {};
    if (!email) throw new Error('Google returned no address.');
    if (state.token !== token) return;
    state.email = email;
    state.initials = initialsFrom(displayName, email);
    report('account');
    render();
  } catch (error) {
    if (state.token === token) report('account', `Your account could not be read: ${error.message}`);
  }
}

byId('sign-in').addEventListener('click', () => {
  const oauth = window.google?.accounts?.oauth2;
  if (!oauth) {
    report('auth', 'Google sign-in is unavailable. Reload the page and try again.');
    return;
  }
  oauth.initTokenClient({
    client_id: window.pmcGoogleOAuthClientId,
    scope: DRIVE_SCOPE,
    callback: async response => {
      if (response.error || !response.access_token) {
        report('auth', 'Google sign-in failed.');
        return;
      }
      report('auth');
      state.token = response.access_token;
      state.email = '';
      state.initials = '';
      render();
      showAccount(state.token);
      const unseen = !state.loaded.conditions;
      await refreshDocs();
      // Reports that were never shown before sign-in are now on screen, so they count as seen.
      if (unseen) {
        for (const id of state.selected.keys()) state.selected.set(id, conditionOf(id)?.updatedAt ?? null);
        for (const [id, change] of state.pending) change.seen = conditionOf(id)?.updatedAt ?? null;
      }
      render();
    },
    error_callback: () => report('auth', 'The Google sign-in window closed before sign-in finished.')
  }).requestAccessToken({ prompt: 'select_account' });
});
byId('sign-out').addEventListener('click', signOut);

function showTab(tab) {
  state.tab = tab;
  render();
}
const startDialog = byId('start-dialog');
startDialog.addEventListener('close', () => {
  if (startDialog.returnValue) showTab(startDialog.returnValue); // Empty when dismissed.
});
function chooseMode() {
  startDialog.returnValue = ''; // Escape would otherwise keep the previous choice.
  startDialog.showModal();
}
byId('change-mode').addEventListener('click', chooseMode);
chooseMode();
byId('save-report').addEventListener('click', savePending);
byId('apply-form').addEventListener('change', updateApply);
// Enter in the form also clicks Apply, as its submit button.
byId('apply-report').addEventListener('click', event => {
  event.preventDefault();
  mark(chosenPlowStatus(), chosenDrivability());
  // Applying disables the button, so keyboard users go back to the strip.
  if (!event.detail) byId(`strip-${state.rove}`)?.focus();
});
byId('discard-report').addEventListener('click', () => {
  state.pending.clear();
  render();
});
window.addEventListener('beforeunload', event => {
  if (state.pending.size) event.preventDefault();
});
byId('deselect').addEventListener('click', () => {
  state.selected.clear();
  render();
});
byId('new-detour').addEventListener('click', event => {
  if (canEdit() && !state.savingDetour) editDetour(null);
  else event.currentTarget.focus(); // Taps do not focus buttons in every browser; focus shows the tooltip.
});
byId('cancel-detour').addEventListener('click', closeDraft);
byId('undo-point').addEventListener('click', () => {
  const waypoints = state.draft.waypoints.slice(0, -1);
  try {
    state.draft.segments = route(state.network, waypoints);
    state.draft.waypoints = waypoints;
    report('route');
  } catch (error) {
    report('route', `${error.message} Use Clear route to redraw it.`);
  }
  render();
});
byId('clear-route').addEventListener('click', () => {
  Object.assign(state.draft, { waypoints: [], segments: [] });
  render();
});
byId('detour-form').addEventListener('submit', async event => {
  event.preventDefault();
  const by = author();
  if (!by) return;
  const { draft } = state;
  const name = byId('detour-name').value.trim();
  if (!draft.segments.length || !name) {
    report('route', 'A detour needs a name and a route.');
    return;
  }
  report('route');
  const activate = event.submitter?.value === 'activate';
  const now = new Date().toISOString();
  const detour = {
    active: false, ...draft.original, id: draft.id, name,
    tcpName: byId('detour-tcp').value.trim(), notes: byId('detour-notes').value.trim(),
    segments: draft.segments, updatedAt: now, updatedBy: by
  };
  if (activate) {
    detour.active = true;
    detour.activatedAt = now;
    detour.activatedBy = by;
  }
  const seen = { [draft.id]: draft.original
    ? { updatedAt: draft.original.updatedAt, updatedBy: draft.original.updatedBy }
    : null };
  if (await save('detours', (doc, known) => setDetour(doc, draft.id, detour, known), seen, detour, activate)) {
    state.shown = draft.id;
    closeDraft();
  }
});

map.on('click', () => {
  state.inspected = null;
  endPreview();
});
try {
  state.config = await readRoadsConfig();
  state.practice = !state.config.configured || isPreview;
} catch (error) {
  report('config', `Configuration could not be loaded, so nothing will be saved: ${error.message}`);
}
if (state.practice) {
  byId('mode-notice').textContent = isPreview
    ? 'Preview site: nothing you enter here is saved.'
    : 'Practice mode: shared drive storage is not set up, so changes are lost when you close this page.';
  byId('mode-notice').hidden = false;
}
render();
await Promise.all([loadNetwork(), loadControlPoints(), refreshDocs()]);
render();

setInterval(async () => {
  if (document.hidden) return;
  await Promise.all([loadControlPoints(), refreshDocs()]);
  renderIfChanged();
}, POLL_MS);
setInterval(() => { if (!document.hidden) loadNetwork(); }, FEED_MS);
