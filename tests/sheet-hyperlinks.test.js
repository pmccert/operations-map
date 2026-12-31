import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

/** Load the real application function into the isolated test context. */
function declaration(name) {
  const match = html.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  }`, 'm'));
  assert.ok(match, `Missing app function ${name}`);
  return match[0];
}

test('Sheets grid loading preserves formatted text and individual hyperlink ranges', async () => {
  let requestUrl;
  const context = vm.createContext({
    URL,
    fetchGoogleSheetMetadata: async () => ({ sheets: [{ properties: { sheetId: 7, title: "Bob's Sheet" } }] }),
    fetch: async (url, options) => {
      requestUrl = url;
      assert.equal(options.headers.Authorization, 'Bearer token');
      return { ok: true, json: async () => ({
        sheets: [{ data: [{ rowData: [
          { values: [{ formattedValue: 'Location' }, { formattedValue: 'Links' }] },
          { values: [
            { formattedValue: '34,-119' },
            { formattedValue: 'one and two', textFormatRuns: [
              { startIndex: 0, format: { link: { uri: 'https://one.test/a' } } },
              { startIndex: 3, format: {} },
              { startIndex: 8, format: { link: { uri: 'https://two.test/b' } } }
            ] },
            { formattedValue: 'document', hyperlink: 'https://docs.test/' }
          ] }
        ] }] }]
      }) };
    }
  });
  vm.runInContext(['getGoogleSheetTitle', 'fetchGoogleSheetRows'].map(declaration).join('\n'), context);
  const rows = await context.fetchGoogleSheetRows('id', 7, 'token');
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [['Location', 'Links'], ['34,-119', 'one and two', 'document']]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows.rowLinks[1][1])), [
    { start: 0, end: 3, uri: 'https://one.test/a' },
    { start: 8, end: 11, uri: 'https://two.test/b' }
  ]);
  assert.equal(rows.rowLinks[1][2][0].uri, 'https://docs.test/');
  const url = new URL(requestUrl);
  assert.equal(url.searchParams.get('ranges'), "'Bob''s Sheet'!A:ZZ");
  assert.match(url.searchParams.get('fields'), /textFormatRuns/);
});

test('field links preserve labels and plain URLs while rejecting unsafe or malformed targets', () => {
  const context = vm.createContext({ URL });
  vm.runInContext(['escHtml', 'renderSheetFieldValue'].map(declaration).join('\n'), context);
  const htmlValue = context.renderSheetFieldValue('one and two <unsafe> https://plain.test/path.', [
    { start: 0, end: 3, uri: 'https://one.test/?x=1&y=2' },
    { start: 8, end: 11, uri: 'https://two.test/' }
  ]);
  assert.match(htmlValue, /href="https:\/\/one\.test\/\?x=1&amp;y=2"[^>]*>one<\/a>/);
  assert.match(htmlValue, /href="https:\/\/two\.test\/"[^>]*>two<\/a>/);
  assert.match(htmlValue, /&lt;unsafe&gt; <a href="https:\/\/plain\.test\/path"[^>]*>https:\/\/plain\.test\/path<\/a>\./);
  assert.match(htmlValue, /target="_blank" rel="noopener noreferrer"/);
  assert.equal(context.renderSheetFieldValue('<unsafe>', [{ start: 0, end: 8, uri: 'javascript:alert(1)' }]), '&lt;unsafe&gt;');
  assert.equal(context.renderSheetFieldValue('label', [{ start: -1, end: 100, uri: 'https://example.test' }]), 'label');
  assert.equal(context.renderSheetFieldValue('label', [{ start: 0, end: 5, uri: 'https://user:pass@example.test' }]), 'label');
  assert.match(context.renderSheetFieldValue('(https://example.test/a_(b))'), /href="https:\/\/example\.test\/a_\(b\)"/);
});

test('field-team details render the same safe links as marker popups', () => {
  const element = () => ({
    children: [], classList: { toggle() {}, add() {} },
    appendChild(child) { this.children.push(child); },
    replaceChildren() { this.children = []; }, setAttribute() {}
  });
  const fields = element();
  const context = vm.createContext({
    URL,
    document: { createElement: element },
    fieldTeamDetailsTitle: element(), fieldTeamDetailsMeta: element(), fieldTeamDetailsFields: fields,
    fieldTeamDetailsActions: element(), fieldTeamDetailsNavigationChoices: element(),
    fieldTeamDetailsNavigate: element(), renderFieldTeamDetailsMap() {}
  });
  vm.runInContext(['escHtml', 'renderSheetFieldValue', 'renderFieldTeamIncidentDetails'].map(declaration).join('\n'), context);
  context.renderFieldTeamIncidentDetails({
    label: 'Incident', fieldTeams: [], isOpen: true,
    fields: [{ name: 'Link', value: 'Open', links: [{ start: 0, end: 4, uri: 'https://example.test/' }] }]
  });
  assert.match(fields.children[0].children[1].innerHTML, /href="https:\/\/example\.test\/"[^>]*>Open<\/a>/);
});
