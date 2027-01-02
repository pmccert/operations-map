// Pure road-network logic: split road lines into selectable segments and route between them.

export const STALE_MS = 4 * 60 * 60 * 1000; // Reports older than four hours are flagged as stale.
const NODE_DECIMALS = 6; // About 0.1 m; vertices that round alike are the same junction.
const HIGHWAY_TOLERANCE_M = 15; // A street end this close to the highway is treated as joining it.
const STREET_TOLERANCE_M = 5; // Smaller for streets, so nearby parallel roads are not connected.
const HIGHWAY_PIECE_M = 250; // Longest highway segment, so a condition report stays local.
const METERS_PER_MILE = 1609.34;
const METERS_PER_DEGREE = 111320; // Length of one degree of latitude.
const NON_DRIVABLE = new Set(['mil potrero fire rd.']); // Closed to motor vehicles.

const keyOf = ([lng, lat]) => `${lng.toFixed(NODE_DECIMALS)},${lat.toFixed(NODE_DECIMALS)}`;

/** Approximate distance in meters between two [lng, lat] positions a few kilometers apart. */
function distance(a, b) {
  const scale = Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * scale, b[1] - a[1]) * METERS_PER_DEGREE;
}

/** 32-bit FNV-1a hash as base-36 text. */
function hash(value) {
  let result = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    result = Math.imul(result ^ value.charCodeAt(index), 0x01000193);
  }
  return (result >>> 0).toString(36);
}

/**
 * Flattens a road FeatureCollection into named lines.
 * @throws {Error} When the input is not a FeatureCollection or a line has invalid WGS84 positions.
 */
function readLines(collection, network, defaultName) {
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error(`The ${network} road data is not a GeoJSON FeatureCollection.`);
  }
  return collection.features.flatMap(feature => {
    const { geometry, properties } = feature;
    if (geometry === null) return [];
    const parts = geometry?.type === 'LineString' ? [geometry.coordinates]
      : geometry?.type === 'MultiLineString' ? geometry.coordinates : null;
    const name = String(properties?.Street ?? properties?.name ?? defaultName).trim() || defaultName;
    const valid = parts?.every(part => Array.isArray(part) && part.length >= 2 && part.every(position =>
      Array.isArray(position) && Number.isFinite(position[0]) && Number.isFinite(position[1]) &&
      Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90));
    if (!valid) throw new Error(`Invalid ${network} road geometry for ${name}.`);
    return parts.map(part => ({
      network, name, status: properties?.Status ?? '',
      drivability: typeof (properties?.Driveability ?? properties?.Drivability) === 'string'
        ? (properties.Driveability ?? properties.Drivability).trim().toLowerCase() : '',
      coords: part.map(p => [p[0], p[1]]),
      id: properties?.id, miles: properties?.miles
    }));
  });
}

/**
 * Reads the stored highway segments, whose IDs saved reports and detours refer to.
 * @throws {Error} Unless every line has a unique "mph-" ID and a two-number mile range.
 */
function readSegments(collection) {
  const lines = readLines(collection, 'mph', 'Mil Potrero Highway');
  const valid = lines.every(line => typeof line.id === 'string' && line.id.startsWith('mph-') &&
    Array.isArray(line.miles) && line.miles.length === 2 && line.miles.every(Number.isFinite));
  if (!valid || new Set(lines.map(line => line.id)).size !== lines.length) {
    throw new Error('The highway segment data is not valid.');
  }
  return lines;
}

/** Drops lines that repeat another line's geometry, so aliases do not split roads at every vertex. */
function uniqueLines(lines) {
  const seen = new Set();
  return lines.filter(line => {
    const forward = line.coords.map(keyOf).join(';');
    const backward = line.coords.map(keyOf).reverse().join(';');
    const key = forward < backward ? forward : backward;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Joins loose street ends that nearly touch another road, since source lines need not share vertices.
 * @post Mutates `lines`: a matched line gains the junction vertex and the street is extended onto it.
 */
function joinLooseEnds(lines) {
  const uses = new Map();
  for (const line of lines) {
    for (const position of line.coords) uses.set(keyOf(position), (uses.get(keyOf(position)) ?? 0) + 1);
  }
  for (const street of lines.filter(line => line.network === 'pmc')) {
    for (const atStart of [true, false]) {
      const end = street.coords[atStart ? 0 : street.coords.length - 1];
      if (uses.get(keyOf(end)) > 1) continue;
      const scale = Math.cos((end[1] * Math.PI) / 180);
      let best = null;
      for (const line of lines) {
        if (line === street) continue;
        const tolerance = line.network === 'mph' ? HIGHWAY_TOLERANCE_M : STREET_TOLERANCE_M;
        for (let index = 1; index < line.coords.length; index += 1) {
          const a = line.coords[index - 1];
          const b = line.coords[index];
          const dx = (b[0] - a[0]) * scale;
          const dy = b[1] - a[1];
          const length = dx * dx + dy * dy;
          const t = length ? Math.max(0, Math.min(1, ((end[0] - a[0]) * scale * dx + (end[1] - a[1]) * dy) / length)) : 0;
          const point = [a[0] + (b[0] - a[0]) * t, a[1] + dy * t];
          const gap = distance(end, point);
          if (gap <= tolerance && (!best || gap < best.gap)) best = { gap, line, index, point, a, b };
        }
      }
      if (!best) continue;
      const nearVertex = [best.a, best.b].find(vertex => distance(vertex, best.point) < 1);
      const junction = nearVertex ?? best.point;
      if (!nearVertex) best.line.coords.splice(best.index, 0, junction);
      uses.set(keyOf(junction), (uses.get(keyOf(junction)) ?? 0) + 2);
      if (keyOf(junction) === keyOf(end)) continue;
      if (atStart) street.coords.unshift(junction);
      else street.coords.push(junction);
    }
  }
}

const pathLength = coords => coords.slice(1).reduce((sum, position, i) => sum + distance(coords[i], position), 0);

/** Cuts a path into an even number of equal-length parts no longer than `longest` meters. */
function cut(coords, longest) {
  const total = pathLength(coords);
  const count = 2 * Math.max(1, Math.ceil(total / (2 * longest)));
  const parts = [];
  let part = [coords[0]];
  let travelled = 0;
  for (let index = 1; index < coords.length; index += 1) {
    const [a, b] = [coords[index - 1], coords[index]];
    const step = distance(a, b);
    while (parts.length < count - 1 && travelled + step >= ((parts.length + 1) * total) / count) {
      const t = (((parts.length + 1) * total) / count - travelled) / step;
      const point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      parts.push([...part, point]);
      part = [point];
    }
    travelled += step;
    part.push(b);
  }
  return [...parts, part];
}

/**
 * Builds the selectable road network from street and highway GeoJSON.
 *
 * @param {{pmc: object, mph?: object|null, centerline?: object|null}} sources FeatureCollections of road
 *       lines in WGS84. `mph` holds the stored highway segments. `centerline` is the uncut highway, used
 *       only to generate those segments.
 * @post Streets are split junction to junction. A stored highway segment is kept whole with its ID and
 *       `miles`, its distance range from the line's eastern end, whatever the streets do. An uncut highway
 *       is split at junctions, then into at least two equal parts of at most 250 m. Other segment IDs
 *       depend only on network and geometry, so they are stable across reloads and direction reversals,
 *       and change when the road is redrawn. `unjoined` names streets that meet a stored segment away
 *       from its ends; routes cannot turn there until the segments are regenerated.
 * @returns {{segments: Map<string, object>, nodes: Map<string, string[]>, unjoined: string[]}}
 * @throws {Error} For invalid input data.
 */
export function buildNetwork({ pmc, mph = null, centerline = null }) {
  const lines = uniqueLines([
    ...readLines(pmc, 'pmc', 'Unnamed road'),
    ...(mph ? readSegments(mph) : []),
    ...(centerline ? readLines(centerline, 'mph', 'Mil Potrero Highway').map(line => ({ ...line, id: undefined })) : [])
  ]);
  joinLooseEnds(lines);
  const uses = new Map();
  const streetAt = new Map();
  for (const line of lines) {
    for (const position of line.coords) {
      uses.set(keyOf(position), (uses.get(keyOf(position)) ?? 0) + 1);
      if (line.network === 'pmc') streetAt.set(keyOf(position), line.name);
    }
  }
  const segments = new Map();
  const nodes = new Map();
  const unjoined = new Set();
  const add = segment => {
    segments.set(segment.id, segment);
    for (const node of new Set([segment.from, segment.to])) {
      if (!nodes.has(node)) nodes.set(node, []);
      nodes.get(node).push(segment.id);
    }
  };
  const describe = (line, id, coords) => ({
    id, network: line.network, name: line.name, status: line.status, drivability: line.drivability,
    coords, length: pathLength(coords),
    from: keyOf(coords[0]), to: keyOf(coords[coords.length - 1]),
    drivable: !NON_DRIVABLE.has(line.name.toLowerCase())
  });
  for (const line of lines) {
    if (line.network === 'mph' && line.id) {
      for (const position of line.coords.slice(1, -1)) {
        const street = streetAt.get(keyOf(position));
        if (street) unjoined.add(street);
      }
      add({ ...describe(line, line.id, line.coords), miles: line.miles });
      continue;
    }
    let start = 0;
    let travelled = 0;
    const total = pathLength(line.coords);
    const fromEast = line.coords[0][0] >= line.coords.at(-1)[0];
    for (let index = 1; index < line.coords.length; index += 1) {
      if (index < line.coords.length - 1 && uses.get(keyOf(line.coords[index])) < 2) continue;
      const slice = line.coords.slice(start, index + 1);
      start = index;
      for (const coords of line.network === 'mph' ? cut(slice, HIGHWAY_PIECE_M) : [slice]) {
        const length = pathLength(coords);
        const begin = travelled;
        travelled += length;
        if (length === 0) continue;
        const keys = coords.map(keyOf);
        const forward = keys.join(';');
        const backward = [...keys].reverse().join(';');
        const id = `${line.network}-${hash(forward < backward ? forward : backward)}`;
        if (segments.has(id)) continue;
        const segment = describe(line, id, coords);
        if (line.network === 'mph') {
          const east = Math.max(0, fromEast ? begin : total - travelled);
          segment.miles = [east / METERS_PER_MILE, (east + length) / METERS_PER_MILE];
        }
        add(segment);
      }
    }
  }
  return { segments, nodes, unjoined: [...unjoined] };
}

/** Describes a segment by the cross roads at its ends, for lists and screen readers. */
export function segmentLabel(network, id) {
  const segment = network.segments.get(id);
  if (!segment) return 'Unknown segment';
  const cross = node => [...new Set(network.nodes.get(node).map(other => network.segments.get(other).name))]
    .filter(name => name !== segment.name)[0];
  const ends = [cross(segment.from), cross(segment.to)];
  const where = ends[0] && ends[1] ? `between ${ends[0]} and ${ends[1]}`
    : ends[0] || ends[1] ? `at ${ends[0] || ends[1]}` : '';
  const distanceText = segment.miles
    ? `mile ${segment.miles[0].toFixed(2)}–${segment.miles[1].toFixed(2)}` : `${Math.round(segment.length)} m`;
  return `${segment.name} ${where} (${distanceText})`.replace('  ', ' ');
}

/**
 * Merges adjacent pieces with the same plow status, drivability, and cindered treatment.
 * @param {object} collection A validated highway FeatureCollection.
 * @pre Features have LineString geometry and a Status and Cindered property.
 * @post Returns a FeatureCollection whose contiguous equal-treatment pieces share one feature;
 *       pieces separated by a status, drivability, or cindered change remain separate. Underlying segment IDs
 *       and geometry are not changed, because this is display-only.
 * @returns {object} The merged highway FeatureCollection.
 * @throws {Error} If feature geometry is not a LineString.
 */
export function mergeHighwayFeatures(collection) {
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error('Highway features must be a GeoJSON FeatureCollection.');
  }
  const positionKey = position => `${position[0].toFixed(NODE_DECIMALS)},${position[1].toFixed(NODE_DECIMALS)}`;
  const reverse = coords => [...coords].reverse();
  const chains = new Map();
  for (const feature of collection.features) {
    if (feature?.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) {
      throw new Error('A highway feature must have LineString geometry.');
    }
    const coords = feature.geometry.coordinates;
    if (coords.length < 2) throw new Error('A highway line needs at least two positions.');
    const properties = feature.properties ?? {};
    const key = `${properties.Status ?? 'Unknown'}\n${properties.Drivability ?? 'Unknown'}\n${properties.Cindered ?? ''}`;
    const groups = chains.get(key) ?? [];
    let joined = null;
    for (const chain of groups) {
      if (positionKey(chain.coords.at(-1)) === positionKey(coords[0])) {
        chain.coords.push(...coords.slice(1));
        joined = chain;
        break;
      }
      if (positionKey(chain.coords[0]) === positionKey(coords.at(-1))) {
        chain.coords.unshift(...reverse(coords).slice(1));
        joined = chain;
        break;
      }
      if (positionKey(chain.coords.at(-1)) === positionKey(coords.at(-1))) {
        chain.coords.push(...reverse(coords).slice(1));
        joined = chain;
        break;
      }
      if (positionKey(chain.coords[0]) === positionKey(coords[0])) {
        chain.coords = [...reverse(coords), ...chain.coords.slice(1)];
        joined = chain;
        break;
      }
    }
    if (!joined) groups.push({ coords: [...coords], properties });
    chains.set(key, groups);
  }
  const features = [];
  for (const groups of chains.values()) {
    for (const chain of groups) {
      features.push({
        type: 'Feature',
        properties: {
          ...chain.properties,
          Street: 'Mil Potrero Highway'
        },
        geometry: { type: 'LineString', coordinates: chain.coords }
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Converts highway segments and their reports into the snowplow feed's GeoJSON shape for display.
 * @param {{segments: Record<string, object>}} conditions A validated road conditions document.
 * @post Unreported segments have Unknown status; reports older than `staleMs` are marked as stale.
 */
export function highwayFeatures(network, conditions, now = Date.now(), staleMs = STALE_MS) {
  const plowStatusLabels = { plowed: 'Plowed', clear: 'Clear' };
  const drivabilityLabels = { ok: 'OK', icy: 'Icy', hazardous: 'Hazardous' };
  const features = [...network.segments.values()].filter(segment => segment.network === 'mph').map(segment => {
    const report = conditions.segments[segment.id];
    const time = report && new Date(report.updatedAt);
    return {
      type: 'Feature',
      properties: {
        Street: segmentLabel(network, segment.id),
        Status: plowStatusLabels[report?.plowStatus] ?? 'Unknown',
        Drivability: drivabilityLabels[report?.drivability] ?? 'Unknown',
        Cindered: report ? (report.cindered ? 'Yes' : 'No') : '',
        'Time updated': report ? `${time.toLocaleString()}${now - time > staleMs ? ' (STALE)' : ''}` : ''
      },
      geometry: { type: 'LineString', coordinates: segment.coords }
    };
  });
  return mergeHighwayFeatures({ type: 'FeatureCollection', features });
}

/**
 * Converts the active detours into one GeoJSON MultiLineString each.
 * @param {{detours: object[]}} doc A validated detours document.
 * @post Segments missing from the network are left out and their detour is named in `incomplete`.
 */
export function detourFeatures(network, doc) {
  const features = [];
  const incomplete = [];
  for (const { active, name, tcpName, notes, segments } of doc.detours) {
    if (!active) continue;
    const found = segments.map(step => network.segments.get(step.id)).filter(Boolean);
    if (found.length < segments.length) incomplete.push(name);
    if (!found.length) continue;
    features.push({
      type: 'Feature',
      properties: { name, tcpName, notes },
      geometry: { type: 'MultiLineString', coordinates: found.map(segment => segment.coords) }
    });
  }
  return { type: 'FeatureCollection', features, incomplete };
}

/**
 * Finds the shortest chain of drivable segments between two segments, including both.
 * @returns {string[]|null} Segment IDs in travel order, or null when no chain exists.
 */
function shortestChain(network, startId, endId) {
  if (startId === endId) return [startId];
  const start = network.segments.get(startId);
  const end = network.segments.get(endId);
  const best = new Map([[start.from, 0], [start.to, 0]]);
  const previous = new Map();
  const queue = [start.from, start.to];
  while (queue.length) {
    queue.sort((a, b) => best.get(a) - best.get(b));
    const node = queue.shift();
    if (node === end.from || node === end.to) {
      const path = [];
      for (let current = node; previous.has(current); current = previous.get(current).node) {
        path.unshift(previous.get(current).id);
      }
      return [startId, ...path, endId];
    }
    for (const id of network.nodes.get(node)) {
      const segment = network.segments.get(id);
      if (id === startId || id === endId || !segment.drivable) continue;
      const next = segment.from === node ? segment.to : segment.from;
      const cost = best.get(node) + segment.length;
      if (cost >= (best.get(next) ?? Infinity)) continue;
      best.set(next, cost);
      previous.set(next, { node, id });
      if (!queue.includes(next)) queue.push(next);
    }
  }
  return null;
}

/**
 * Routes through the chosen segments in order, using only drivable roads. Routes run both ways,
 * so no travel direction is recorded.
 *
 * @param {string[]} waypoints Segment IDs the route must visit, from either end.
 * @returns {Array<{id: string}>} The route from the first waypoint to the last.
 * @throws {Error} For unknown or undrivable waypoints, or when two waypoints are not connected.
 */
export function route(network, waypoints) {
  for (const id of waypoints) {
    if (!network.segments.get(id)?.drivable) throw new Error('That road segment cannot be used in this route.');
  }
  let ids = waypoints.slice(0, 1);
  for (let index = 1; index < waypoints.length; index += 1) {
    const chain = shortestChain(network, waypoints[index - 1], waypoints[index]);
    if (!chain) throw new Error('No connected road joins those two points.');
    ids = ids.concat(chain.slice(1));
  }
  return ids.map(id => ({ id }));
}
