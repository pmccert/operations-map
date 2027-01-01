import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/** Load a named application function from the inline script for isolation. */
function declaration(name) {
  const match = html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app function ${name}`);
  return match[0];
}

test('changelog documents reject malformed entries and normalize valid entries', () => {
  const context = vm.createContext({ document: { createElement: () => ({}) } });
  vm.runInContext(declaration('validateChangelogDocument'), context);

  assert.deepEqual(JSON.parse(JSON.stringify(context.validateChangelogDocument({
    version: 1,
    entries: [{
      date: '2027-01-01',
      summary: '  Add changelog visibility  ',
      pullRequest: 233,
      mergeCommit: 'ABCDEF1234567'
    }]
  }))), [{
    date: '2027-01-01',
    summary: 'Add changelog visibility',
    pullRequest: 233,
    mergeCommit: 'abcdef1234567'
  }]);

  assert.throws(() => context.validateChangelogDocument({ version: 2, entries: [] }), /Invalid changelog/);
  assert.throws(() => context.validateChangelogDocument({
    version: 1,
    entries: [{ date: 'not-a-date', summary: 'Bad', pullRequest: null, mergeCommit: 'abc1234' }]
  }), /Invalid changelog/);
});

test('changelog renderer creates safe DOM text and repository links', () => {
  class Element {
    constructor(tagName = 'div') {
      this.tagName = tagName;
      this.children = [];
      this.className = '';
      this.textContent = '';
      this.attributes = new Map();
    }
    append(...children) { this.children.push(...children); }
    appendChild(child) { this.children.push(child); return child; }
    replaceChildren() { this.children = []; }
  }

  const document = {
    createElement: (tagName) => new Element(tagName),
    createTextNode: (text) => {
      const node = new Element('text');
      node.textContent = text;
      return node;
    }
  };
  const target = new Element();
  const context = vm.createContext({ document });
  vm.runInContext(declaration('renderChangelogEntries'), context);

  const count = context.renderChangelogEntries(target, [{
    date: '2027-01-01',
    summary: '<unsafe> but plain text',
    pullRequest: 233,
    mergeCommit: 'abcdef1234567'
  }]);
  assert.equal(count, 1);
  assert.equal(
    target.children[0].children[1].textContent,
    '<unsafe> but plain text'
  );
  assert.equal(target.children[0].children[1].children.length, 2);
  assert.equal(
    target.children[0].children[1].children[1].href,
    'https://github.com/phargogh/pmccert-map-data-from-google-sheet/pull/233'
  );
});
