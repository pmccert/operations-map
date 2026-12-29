import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const start = html.indexOf('  let activeLocationSearchSuggestion = -1;');
const end = html.indexOf("  document.addEventListener('pointerdown'", start);
assert.ok(start >= 0 && end > start, 'Missing location-search keyboard handlers');

/** Provides the DOM operations used by the location-search handlers. */
class Element {
  constructor() {
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.hidden = false;
    this.value = '';
  }

  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(type, handler) { this.listeners.set(type, handler); }
  appendChild(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  querySelectorAll() { return this.children; }
  scrollIntoView() {}
}

/** Runs the actual suggestion handlers with a deterministic address source. */
function createHarness() {
  const input = new Element();
  const suggestions = new Element();
  const form = { submissions: 0, requestSubmit() { this.submissions++; } };
  vm.runInNewContext(html.slice(start, end), {
    locationSearchInput: input,
    locationSearchSuggestions: suggestions,
    locationSearchForm: form,
    getAddressSuggestions: () => ['123 First Drive', '456 Second Drive'],
    document: { createElement: () => new Element() }
  });
  return { input, suggestions, form };
}

/** Dispatches a keyboard event and returns its observable cancellation state. */
function press(input, key, shiftKey = false) {
  const event = {
    key, shiftKey, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }
  };
  input.listeners.get('keydown')(event);
  return event;
}

test('Tab and Shift+Tab close suggestions without cancelling focus navigation', () => {
  for (const shiftKey of [false, true]) {
    const { input, suggestions, form } = createHarness();
    input.value = 'first';
    input.listeners.get('input')();
    press(input, 'ArrowDown');
    assert.equal(input.getAttribute('aria-activedescendant'), 'location-search-suggestion-0');

    const event = press(input, 'Tab', shiftKey);
    assert.equal(event.defaultPrevented, false);
    assert.equal(suggestions.hidden, true);
    assert.equal(suggestions.children.length, 0);
    assert.equal(input.getAttribute('aria-expanded'), 'false');
    assert.equal(input.getAttribute('aria-activedescendant'), null);
    assert.equal(input.value, 'first');
    assert.equal(form.submissions, 0);

    input.listeners.get('input')();
    assert.equal(press(input, 'Enter').defaultPrevented, false);
    assert.equal(form.submissions, 0);
  }
});

test('arrow navigation and Enter still select and submit an address', () => {
  const { input, suggestions, form } = createHarness();
  input.listeners.get('input')();
  assert.equal(press(input, 'ArrowDown').defaultPrevented, true);
  assert.equal(press(input, 'ArrowDown').defaultPrevented, true);
  assert.equal(input.getAttribute('aria-activedescendant'), 'location-search-suggestion-1');
  assert.equal(press(input, 'Enter').defaultPrevented, true);
  assert.equal(input.value, '456 Second Drive');
  assert.equal(form.submissions, 1);
  assert.equal(suggestions.hidden, true);
});
