import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mend, mendStrings, parseMended, libraryRepair, hasLibrary } from '../index.js';

// Each fault parses, and the ORDER of the repairs holds: the jsonrepair package runs last, because on
// 'sounds like "eye", and the h is silent' mendStrings keeps the quotation as text.
const CASES = [
  ['an unescaped quotation inside a string', '{"tip": "say "merci" here"}', { tip: 'say "merci" here' }],
  ['a quotation before a comma that is text', '{"tip": "sounds like "eye", and the h is silent"}', { tip: 'sounds like "eye", and the h is silent' }],
  ['a raw newline inside a string', '{"a": "one\ntwo"}', { a: 'one\ntwo' }],
  ['a trailing comma', '{"a": [1, 2,], "b": 3,}', { a: [1, 2], b: 3 }],
  ['single quotes', "{'a': 'b'}", { a: 'b' }],
  ['a comment', '{"a": 1 // the count\n}', { a: 1 }],
  ['Python literals', '{"a": True, "b": None}', { a: true, b: null }],
];
const NEEDS_LIBRARY = new Set(['a trailing comma', 'single quotes', 'a comment', 'Python literals']);

for (const [label, src, want] of CASES) {
  const needs = NEEDS_LIBRARY.has(label);
  test(`parseMended: ${label}`, { skip: needs && !hasLibrary() ? 'jsonrepair is not installed' : false }, () => {
    assert.deepEqual(parseMended(src), want);
  });
  if (needs) {
    test(`parseMended without jsonrepair refuses: ${label}`, { skip: hasLibrary() ? 'jsonrepair is installed' : false }, () => {
      assert.throws(() => parseMended(src), SyntaxError);
    });
  }
}

test('mendStrings leaves valid JSON alone', () => {
  const ok = '{"a": "x \\"q\\" y", "b": [1, {"c": null}]}';
  assert.equal(mendStrings(ok), ok);
  const pretty = JSON.stringify({ a: 'x, y', b: ['say: "hi"', { c: 'end}' }], d: 'tab\there' }, null, 2);
  assert.equal(mendStrings(pretty), pretty);
});

test('mend is mendStrings', () => {
  assert.equal(mend, mendStrings);
});

test('mendStrings escapes an inner quotation', () => {
  assert.equal(mendStrings('{"tip": "press "Save" to finish"}'), '{"tip": "press \\"Save\\" to finish"}');
});

test('mendStrings: a quote before a comma closes the string only when a value follows the comma', () => {
  const src = '{"note": "he said "no", and left", "n": 2}';
  assert.deepEqual(JSON.parse(mendStrings(src)), { note: 'he said "no", and left', n: 2 });
});

test('mendStrings escapes a raw newline and a raw tab, and drops a carriage return', () => {
  assert.equal(mendStrings('{"a": "one\r\ntwo\tthree"}'), '{"a": "one\\ntwo\\tthree"}');
});

test('mendStrings leaves line breaks between tokens alone', () => {
  const src = '{\r\n\t"a": 1\r\n}';
  assert.equal(mendStrings(src), src);
});

test('mendStrings keeps an escaped character as written', () => {
  const src = '{"a": "back\\\\slash and \\"quote\\""}';
  assert.equal(mendStrings(src), src);
});

test('parseMended throws the ORIGINAL error when nothing mends it', () => {
  let original;
  try { JSON.parse('not json at all {'); } catch (e) { original = e; }
  assert.throws(() => parseMended('not json at all {'), (e) => e instanceof SyntaxError && e.message === original.message);
});

test('parseMended tries extra repairs first, and skips one that returns null', () => {
  const seen = [];
  const value = parseMended('<<{"a": 1}>>', [
    (s) => { seen.push('first'); return null; },
    (s) => { seen.push('second'); return s.slice(2, -2); },
  ]);
  assert.deepEqual(value, { a: 1 });
  assert.deepEqual(seen, ['first', 'second']);
});

test('parseMended does not call a repair for JSON that parses', () => {
  let called = false;
  assert.deepEqual(parseMended('[1, 2]', [() => { called = true; return '[]'; }]), [1, 2]);
  assert.equal(called, false);
});

test('libraryRepair is null without the package, a string with it', () => {
  const out = libraryRepair("{'a': 'b'}");
  if (hasLibrary()) assert.deepEqual(JSON.parse(out), { a: 'b' });
  else assert.equal(out, null);
});
