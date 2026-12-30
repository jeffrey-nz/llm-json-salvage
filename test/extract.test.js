import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extract, parse, parseJson, extractJSON, extractJSONDetailed, extractBalanced, repair, hasLibrary,
} from '../index.js';

const clean = (value) => ({ ok: true, value, truncated: false, mended: false, error: null });
const mended = (value) => ({ ok: true, value, truncated: false, mended: true, error: null });

test('plain JSON', () => {
  assert.deepEqual(extract('{"a": 1}'), clean({ a: 1 }));
});

test('fenced JSON', () => {
  assert.deepEqual(extract('```json\n{"a": 1}\n```'), clean({ a: 1 }));
  assert.deepEqual(extract('```\n{"a": 1}\n```'), clean({ a: 1 }));
  assert.deepEqual(extract('```JSON\n[1, 2]\n```'), clean([1, 2]));
});

test('JSON after chat text, and before more of it', () => {
  assert.deepEqual(extract('Sure! Here is the result:\n\n{"a": 1}\n\nLet me know if you need anything else.'), clean({ a: 1 }));
});

test('a "JSON:" label in front', () => {
  assert.deepEqual(extract('JSON: {"a": 1}'), clean({ a: 1 }));
  assert.deepEqual(extract('json：[1]'), clean([1]));
});

test('fenced answer with an unescaped quote', () => {
  const text = 'Here you go:\n```json\n{"tip": "say "merci" here"}\n```\nAnything else?';
  assert.deepEqual(extractJSON(text), { tip: 'say "merci" here' });
  assert.deepEqual(extract(text), mended({ tip: 'say "merci" here' }));
});

test('preamble, fence, unescaped quote', () => {
  assert.deepEqual(parse('Sure!\n```json\n{"tip": "say "merci" here"}\n```'), { tip: 'say "merci" here' });
});

test('a quotation before a comma that is text', () => {
  assert.deepEqual(extract('{"tip": "sounds like "eye", and the h is silent"}'), mended({ tip: 'sounds like "eye", and the h is silent' }));
});

test('raw newlines inside strings', () => {
  assert.deepEqual(extract('{"a": "one\ntwo", "b": "three\r\nfour"}'), mended({ a: 'one\ntwo', b: 'three\nfour' }));
});

test('""doubled"" quotes', () => {
  assert.deepEqual(extract('{"a": ""quoted"" }'), mended({ a: '"quoted"' }));
});

test('trailing commas are removed without jsonrepair', () => {
  assert.deepEqual(extract('{"a": [1, 2,], "b": 3,}'), mended({ a: [1, 2], b: 3 }));
  assert.deepEqual(parse('{"a": [1, 2,],}'), { a: [1, 2] });
});

test('two JSON blocks: the first wins', () => {
  assert.deepEqual(extract('First: {"a": 1}\nSecond: {"b": 2}'), clean({ a: 1 }));
  assert.deepEqual(extract('```json\n[1]\n```\nor\n```json\n[2]\n```'), clean([1]));
});

test('an array at top level', () => {
  assert.deepEqual(extract('The list:\n[1, "two", {"three": 3}]'), clean([1, 'two', { three: 3 }]));
});

test('an array is found before an object that comes later', () => {
  assert.deepEqual(extract('[1] then {"a": 2}'), clean([1]));
});

test('deeply nested', () => {
  let deep = { leaf: ['x', { y: 'z } ] "q"' }] };
  for (let i = 0; i < 200; i++) deep = i % 2 ? [deep, i] : { level: i, child: deep };
  const text = 'Result:\n```json\n' + JSON.stringify(deep, null, 1) + '\n```\nDone.';
  assert.deepEqual(extract(text), clean(deep));
});

test('brackets and quotes inside strings do not end the JSON early', () => {
  const value = { a: 'closing } and ] and \\ and "quoted"', b: [1] };
  assert.deepEqual(extract('x ' + JSON.stringify(value) + ' y {"other": 1}'), clean(value));
});

test('truncated object: closed, and reported', () => {
  assert.deepEqual(extract('{"a": 1, "b": {"c": [1, 2'), { ok: true, value: { a: 1, b: { c: [1, 2] } }, truncated: true, mended: true, error: null });
});

test('truncated string: closed where it stopped, and reported', () => {
  const r = extract('{"title": "Report", "sections": ["Intro", "Meth');
  assert.deepEqual(r, { ok: true, value: { title: 'Report', sections: ['Intro', 'Meth'] }, truncated: true, mended: true, error: null });
});

test('truncated array', () => {
  assert.deepEqual(extract('[{"id": 1}, {"id": 2}, {"id": 3'), { ok: true, value: [{ id: 1 }, { id: 2 }, { id: 3 }], truncated: true, mended: true, error: null });
});

test('truncated after a comma: the dangling comma is dropped', () => {
  assert.deepEqual(extract('```json\n{"a": 1, "b": 2,'), { ok: true, value: { a: 1, b: 2 }, truncated: true, mended: true, error: null });
});

test('truncated deep inside', () => {
  let deep = ['end'];
  for (let i = 0; i < 50; i++) deep = { k: [i, deep] };
  const whole = JSON.stringify(deep);
  const r = extract(whole.slice(0, whole.length - 60));
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true);
  assert.equal(JSON.stringify(r.value).startsWith(whole.slice(0, 100)), true);
});

test('truncated after a key: beyond the built-in repairs, still reported as truncated', () => {
  const r = extract('{"a": 1, "b":');
  assert.equal(r.truncated, true);
  if (hasLibrary()) {
    assert.deepEqual(r.value, { a: 1, b: null });
  } else {
    assert.equal(r.ok, false);
    assert.equal(r.value, null);
    assert.equal(typeof r.error, 'string');
  }
});

test('non-JSON text is refused, not guessed', () => {
  for (const text of ['I could not find any results for that query.', 'The answer is 42.', '', '   ', 'yes', 'null', '42', '"just a string"', 'true']) {
    assert.deepEqual(extract(text), { ok: false, value: null, truncated: false, mended: false, error: 'no JSON object or array in the text' }, JSON.stringify(text));
    assert.equal(extractJSON(text), null);
  }
});

test('text with a bracket that is not JSON is refused', () => {
  const r = extract('See note [a] for details');
  if (!hasLibrary()) assert.equal(r.ok, false);
  assert.deepEqual(extractBalanced('See note [a] for details'), { jsonStr: '[a]', truncated: false });
});

test('a bracketed word in an introduction is not the answer', () => {
  assert.deepEqual(extract('Use {braces} like this: {"a": 1}'), clean({ a: 1 }));
  assert.deepEqual(parse('Use {braces} like this: {"a": 1}'), { a: 1 });
  assert.deepEqual(extract('See [note] for an example: [1, 2]'), clean([1, 2]));
  assert.equal(extract('Use {braces} like this: {"items": [1,').truncated, true);
});

test('a valid, damaged or unfinished first answer still wins', () => {
  for (const value of [true, false, null]) {
    assert.deepEqual(extract(`Here [${value}] is the first answer: [1]`), clean([value]));
  }
  for (const first of ['{broken}', '{"a":}', '[1, nope]', '{bad: 1}']) {
    assert.equal(extractBalanced(`${first} then {"b":2}`).jsonStr, first);
  }
  assert.equal(extractBalanced('Result {"a": [1] then {"b":2}').truncated, true);
});

test('null and undefined', () => {
  assert.deepEqual(extract(null), { ok: false, value: null, truncated: false, mended: false, error: 'no text' });
  assert.deepEqual(extract(undefined), { ok: false, value: null, truncated: false, mended: false, error: 'no text' });
  assert.deepEqual(extractJSONDetailed(null), { data: null, truncated: false });
});

test('an object or array is passed through untouched', () => {
  const o = { a: 1 };
  assert.equal(extract(o).value, o);
  assert.equal(extract(o).ok, true);
  assert.equal(extractJSON(o), o);
  const a = [1];
  assert.equal(extractJSONDetailed(a).data, a);
});

test('other values are read as their text', () => {
  assert.equal(extract(42).ok, false);
  assert.equal(extractJSON(true), null);
});

test('Markdown inside a JSON string is data, not an answer fence', () => {
  assert.deepEqual(extract('{"code": "```js\\nlet x\\n```"}'), clean({ code: '```js\nlet x\n```' }));
});

test('outer fences can be closed or left open around strings containing fences', () => {
  const value = ['"quoted" ```JSON\n{"key": true}\n```', '```'];
  const answer = 'Here you go:\n```json\n' + JSON.stringify(value);
  assert.deepEqual(extract(answer + '\n```'), clean(value));
  assert.deepEqual(extract(answer), clean(value));
});

test('a closing fence after a cut-off array is not part of the repair', () => {
  assert.deepEqual(extract('```json\n["```", 2,\n```'), { ...mended(['```', 2]), truncated: true });
});

test('a fenced answer with an unescaped quote in it is still repaired', () => {
  const inch = '{"size": "5" pipe"}';
  assert.deepEqual(extract('```json\n' + inch + '\n```').value, extract(inch).value);
  assert.deepEqual(extract('```json ' + inch + ' ```').value, { size: '5" pipe' });
});

test('an answer cut off inside a string, with the fence closed after it, is still repaired', () => {
  assert.deepEqual(extract('```json\n{"a": "hello\n```'), { ...mended({ a: 'hello' }), truncated: true });
});

test('a code block in one value survives the repair of another', () => {
  const answer = '```json\n{"code": "```js\\nlet x\\n```", "size": "5" pipe"}\n```';
  assert.deepEqual(extract(answer).value, { code: '```js\nlet x\n```', size: '5" pipe' });
});

test('extractJSONDetailed and extractJSON', () => {
  assert.deepEqual(extractJSONDetailed('ok: {"a": [1, 2'), { data: { a: [1, 2] }, truncated: true });
  assert.deepEqual(extractJSONDetailed('ok: {"a": [1, 2]}'), { data: { a: [1, 2] }, truncated: false });
  assert.deepEqual(extractJSON('ok: {"a": [1, 2'), { a: [1, 2] });
  assert.deepEqual(extractJSONDetailed('nothing here'), { data: null, truncated: false });
});

test('extractBalanced', () => {
  assert.deepEqual(extractBalanced('say {"a": "}"} and more'), { jsonStr: '{"a": "}"}', truncated: false });
  assert.deepEqual(extractBalanced('say [1, {"a": 2'), { jsonStr: '[1, {"a": 2', truncated: true });
  assert.deepEqual(extractBalanced('no brackets'), { jsonStr: null, truncated: false });
});

test('repair', () => {
  assert.equal(repair('{"a": [1, 2,], }'), '{"a": [1, 2]}');
  assert.equal(repair('{"a": ""q""}'), '{"a": "\\"q\\""}');
  assert.equal(repair('{"a": [1, "tw', true), '{"a": [1, "tw"]}');
  assert.equal(repair('{"a": [1, "tw', false), '{"a": [1, "tw');
  assert.equal(repair('{"a": 1, ', true), '{"a": 1}');
});

test('parse returns the value', () => {
  assert.deepEqual(parse('```json\n{"a": 1}\n```'), { a: 1 });
});

test('parse throws when there is no JSON', () => {
  assert.throws(() => parse('Sorry, I cannot help with that.'), { message: 'no JSON object or array in the text' });
});

test('parse throws when the JSON cannot be mended', () => {
  assert.throws(() => parse('{braces} then {"a": 1}'), /^Error: not parseable JSON \(/);
});

test('parse throws on a cut-off answer unless told to accept it', () => {
  const text = '{"items": [1, 2, 3';
  assert.throws(() => parse(text), (e) => {
    assert.equal(e.message, 'the JSON was cut off before it ended');
    assert.equal(e.truncated, true);
    assert.deepEqual(e.value, { items: [1, 2, 3] });
    return true;
  });
  assert.deepEqual(parse(text, { allowTruncated: true }), { items: [1, 2, 3] });
});

test('parseJson: the plain reader', () => {
  assert.deepEqual(parseJson('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(parseJson('[1, 2]'), [1, 2]);
  assert.deepEqual(parseJson('Here: {"a": {"b": 2}} done'), { a: { b: 2 } });
  assert.throws(() => parseJson('nothing'), { message: 'no JSON object in the answer' });
  assert.throws(() => parseJson('{"tip": "say "hi" now"}'), SyntaxError);
  assert.throws(() => parseJson('First: {"a": 1}\nSecond: {"b": 2}'), SyntaxError);
});
