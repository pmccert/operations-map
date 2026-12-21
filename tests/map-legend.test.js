import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const resize = html.match(/^  function resizeMapControlLists\(\) \{[^]*?^  }/m)[0];

/**
 * Model a Leaflet stack whose rendered height changes with both scroll caps.
 * Returns the list elements, credits position, and the real sizing function.
 */
function layout(legendNatural, layersNatural) {
  const list = naturalHeight => ({
    naturalHeight,
    style: {},
    removeAttribute() { delete this.tabIndex; },
    getBoundingClientRect() {
      return { height: Math.min(this.naturalHeight, parseFloat(this.style.maxHeight ?? 'Infinity')) };
    }
  });
  const legend = list(legendNatural);
  const layers = list(layersNatural);
  const credits = { top: 300 };
  const height = el => el.getBoundingClientRect().height;
  const layersBottom = () => 70 + height(layers);
  const legendBottom = () => layersBottom() + 50 + height(legend);
  const bounds = bottom => ({
    open: true,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ bottom: bottom() })
  });
  const context = vm.createContext({
    legendDetails: bounds(legendBottom),
    mapLayersControl: { getContainer: () => bounds(layersBottom) },
    thirdPartyDetails: { open: true },
    legendScroll: legend,
    thirdPartyScroll: layers,
    mapAttribution: { getBoundingClientRect: () => credits },
    legendContent: { getBoundingClientRect: () => ({ height: legend.naturalHeight }) },
    thirdPartyScrollContent: { getBoundingClientRect: () => ({ height: layers.naturalHeight }) }
  });
  return { legend, layers, credits, height, legendBottom, resize: () => vm.runInContext(`${resize}\nresizeMapControlLists();`, context) };
}

test('gives the legend more space and leaves both overflowing lists keyboard-scrollable above the credits', () => {
  const ui = layout(500, 300);
  ui.resize();
  assert.ok(ui.height(ui.legend) > ui.height(ui.layers));
  assert.ok(ui.height(ui.layers) > 0);
  assert.equal(ui.legend.tabIndex, 0);
  assert.equal(ui.layers.tabIndex, 0);
  assert.ok(ui.legendBottom() < ui.credits.top);

  const previousHeight = ui.height(ui.legend);
  ui.credits.top -= 20;
  ui.resize();
  assert.ok(ui.height(ui.legend) < previousHeight);
  assert.ok(ui.legendBottom() < ui.credits.top);
});

test('lets the longer list use space a short list does not need', () => {
  for (const [legendNatural, layersNatural] of [[500, 30], [30, 500]]) {
    const ui = layout(legendNatural, layersNatural);
    ui.resize();
    const [short, long] = legendNatural < layersNatural ? [ui.legend, ui.layers] : [ui.layers, ui.legend];
    assert.equal(ui.height(short), 30);
    assert.equal(short.tabIndex, undefined);
    assert.equal(long.tabIndex, 0);
    assert.ok(ui.credits.top - ui.legendBottom() <= 10);
  }
});

test('expands a short legend without clipping before the next resize', () => {
  const ui = layout(40, 50);
  ui.resize();

  ui.legend.naturalHeight = 100;
  assert.equal(ui.height(ui.legend), 100);
  assert.equal(ui.legend.tabIndex, undefined);
  assert.ok(ui.legendBottom() < ui.credits.top);

  ui.legend.naturalHeight = 200;
  ui.resize();
  assert.ok(ui.height(ui.legend) < ui.legend.naturalHeight);
  assert.equal(ui.legend.tabIndex, 0);
  assert.ok(ui.legendBottom() < ui.credits.top);
});
