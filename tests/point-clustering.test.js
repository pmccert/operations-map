import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const declarations = [
  'groupOverlappingMapPoints',
  'mapPointsIntersectingViewport',
  'mapPointSymbolRadius',
  'projectMapPointSymbol'
]
  .map(name => html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))[0]);
const point = (x, y, radius = 16) => ({ x, y, radius });

const clusterBackground = vm.runInNewContext(['normalizeHexColor', 'mapPointClusterBackground']
  .map(name => html.match(new RegExp(`^  function ${name}\\([^]*?^  }`, 'm'))[0])
  .join('\n') + '\nmapPointClusterBackground');

test('groups coincident symbols and visible overlaps, but not near misses', () => {
  const group = vm.runInNewContext(`${declarations[0]}\ngroupOverlappingMapPoints`);
  const points = [point(-1, 0), point(-1, 0), point(23, 0), point(48, 0), point(0, 40, 4), point(8, 40, 4)];
  assert.deepEqual(JSON.parse(JSON.stringify(group(points))), [[0, 1, 2]]);
});

test('finds transitive overlaps across grid cells and accounts for smaller symbols', () => {
  const group = vm.runInNewContext(`${declarations[0]}\ngroupOverlappingMapPoints`);
  const points = [point(30, 0), point(54, 0), point(78, 0), point(96, 0, 4), point(115, 0, 4)];
  assert.deepEqual(JSON.parse(JSON.stringify(group(points))), [[0, 1, 2, 3]]);
});

test('excludes offscreen points before grouping overlap chains', () => {
  const { group, visible } = vm.runInNewContext(`
    ${declarations[0]}
    ${declarations[1]}
    const points = [10, -14, -38, -62, -86].map(x => ({ x, y: 50, radius: 16 }));
    const visible = mapPointsIntersectingViewport(points, {
      left: 0, top: 0, right: 100, bottom: 100
    });
    ({ group: groupOverlappingMapPoints, visible });
  `);
  assert.deepEqual(JSON.parse(JSON.stringify(visible)), [point(10, 50), point(-14, 50)]);
  assert.deepEqual(JSON.parse(JSON.stringify(group(visible))), [[0, 1]]);
});

test('groups the visible body of a tip-anchored pin even when its tip is offscreen', () => {
  const L = { point: ([x, y]) => ({ x, y }) };
  const { group, visible, project } = vm.runInNewContext(
    `${declarations.join('\n')}\n({ group: groupOverlappingMapPoints, visible: mapPointsIntersectingViewport, project: projectMapPointSymbol })`,
    { L }
  );
  const icon = { options: { iconSize: [26, 32], iconAnchor: [13, 32] } };
  const anchor = { x: 50, y: 124 };
  const pin = project({ options: { icon } }, anchor, 16);
  const points = visible([point(50, 86), pin], { left: 0, top: 0, right: 100, bottom: 100 });
  assert.equal(pin.anchor, anchor);
  assert.deepEqual(JSON.parse(JSON.stringify(group(points))), [[0, 1]]);
});

test('clusters explicit pins and visible vector points but not line or polygon icons', () => {
  class Marker {
    constructor(options, geometry) {
      this.options = { icon: { options: { iconSize: [32, 32] } }, ...options };
      this.feature = geometry && { geometry: { type: geometry } };
    }
  }
  class CircleMarker {
    constructor(options) { this.options = options; }
    getRadius() { return this.options.radius; }
  }
  const L = { Marker, CircleMarker, point: ([x, y]) => ({ x, y }) };
  const bounds = vm.runInNewContext(`${declarations[2]}\nmapPointSymbolRadius`, { L });
  assert.equal(bounds(new Marker({ clusterPoint: true })), 16);
  assert.equal(bounds(new Marker({}, 'Point')), 16);
  assert.equal(bounds(new CircleMarker({ clusterPoint: true, radius: 5, stroke: true, weight: 2 })), 6);
  assert.equal(bounds(new Marker({ clusterPoint: false }, 'LineString')), 0);
  assert.equal(bounds(new Marker({ clusterPoint: false }, 'Polygon')), 0);
  assert.equal(bounds(new CircleMarker({ radius: 0 })), 0);
});

test('split badges show color shares with the same segment order regardless of member order', () => {
  const colors = ['#b51a00', '#11734b', '#1d4e89', '#B51A00', '#11734B'];
  const expected = 'conic-gradient(#11734B 0% 40%, #1D4E89 40% 60%, #B51A00 60% 100%)';
  assert.equal(clusterBackground(colors), expected);
  assert.equal(clusterBackground([...colors].reverse()), expected);
});

test('single-color badges use a solid fill and unstyled members count as neutral', () => {
  assert.equal(clusterBackground(['#abc', '#AABBCC']), '#AABBCC');
  assert.equal(clusterBackground([undefined, '#1d4e89']),
    'conic-gradient(#193952 0% 50%, #1D4E89 50% 100%)');
});
