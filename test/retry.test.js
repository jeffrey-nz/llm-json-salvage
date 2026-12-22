import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withRetry, retryPrompt } from '../index.js';

/** An ask() that returns the given answers in order and remembers its prompts. */
function scripted(...answers) {
  const prompts = [];
  const ask = async (prompt) => { prompts.push(prompt); return answers[prompts.length - 1]; };
  return { ask, prompts };
}

const needsThree = (v) => (Array.isArray(v.items) && v.items.length === 3 ? [] : ['items must be a list of exactly 3']);

test('accepted first time: one call', async () => {
  const { ask, prompts } = scripted('```json\n{"items": [1, 2, 3]}\n```');
  const r = await withRetry(ask, { prompt: 'Three numbers as {"items": [...]}', validate: needsThree });
  assert.deepEqual(r.value, { items: [1, 2, 3] });
  assert.equal(r.calls, 1);
  assert.equal(r.mended, false);
  assert.equal(r.truncated, false);
  assert.equal(r.text, '```json\n{"items": [1, 2, 3]}\n```');
  assert.deepEqual(prompts, ['Three numbers as {"items": [...]}']);
});

test('validator fails once then passes: the second prompt lists the problems and the previous answer', async () => {
  const { ask, prompts } = scripted('{"items": [1, 2]}', 'Corrected:\n{"items": [1, 2, 3]}');
  const r = await withRetry(ask, { prompt: 'Three numbers.', validate: needsThree });
  assert.deepEqual(r.value, { items: [1, 2, 3] });
  assert.equal(r.calls, 2);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1], retryPrompt('Three numbers.', ['items must be a list of exactly 3'], '{"items": [1, 2]}'));
  assert.match(prompts[1], /^Three numbers\.\n\nYour previous answer was refused by the program that reads it:\n- items must be a list of exactly 3\n\nPrevious answer:\n\{"items": \[1, 2\]\}\n\n/);
  assert.deepEqual(r.replies, ['{"items": [1, 2]}', 'Corrected:\n{"items": [1, 2, 3]}']);
});

test('fails twice: an error carrying the problems, and no third call', async () => {
  const { ask, prompts } = scripted('{"items": []}', '{"items": [1]}', '{"items": [1, 2, 3]}');
  await assert.rejects(withRetry(ask, { prompt: 'Three numbers.', validate: needsThree }), (e) => {
    assert.equal(e.message, 'the answer failed its checks twice: items must be a list of exactly 3');
    assert.deepEqual(e.problems, ['items must be a list of exactly 3']);
    assert.equal(e.calls, 2);
    assert.equal(e.text, '{"items": [1]}');
    assert.deepEqual(e.replies, ['{"items": []}', '{"items": [1]}']);
    return true;
  });
  assert.equal(prompts.length, 2);
});

test('several problems are all listed', async () => {
  const { ask, prompts } = scripted('{}', '{}');
  await assert.rejects(withRetry(ask, { prompt: 'p', validate: () => ['no title', 'no body'] }), (e) => {
    assert.deepEqual(e.problems, ['no title', 'no body']);
    assert.equal(e.message, 'the answer failed its checks twice: no title; no body');
    return true;
  });
  assert.match(prompts[1], /\n- no title\n- no body\n/);
});

test('an answer with no JSON is a problem, and is asked again', async () => {
  const { ask, prompts } = scripted('I am not sure what you mean.', '{"items": [1, 2, 3]}');
  const r = await withRetry(ask, { prompt: 'Three numbers.', validate: needsThree });
  assert.equal(r.calls, 2);
  assert.match(prompts[1], /\n- no JSON object or array in the text\n/);
});

test('no JSON twice', async () => {
  const { ask } = scripted('No.', 'Still no.');
  await assert.rejects(withRetry(ask, { prompt: 'p' }), (e) => {
    assert.deepEqual(e.problems, ['no JSON object or array in the text']);
    return true;
  });
});

test('a cut-off answer is asked again by default', async () => {
  const { ask, prompts } = scripted('{"items": [1, 2, 3', '{"items": [1, 2, 3]}');
  const r = await withRetry(ask, { prompt: 'Three numbers.', validate: needsThree });
  assert.equal(r.calls, 2);
  assert.equal(r.truncated, false);
  assert.match(prompts[1], /\n- the JSON was cut off before it ended\n/);
});

test('allowTruncated accepts the salvaged answer and says so', async () => {
  const { ask } = scripted('{"items": [1, 2, 3');
  const r = await withRetry(ask, { prompt: 'Three numbers.', validate: needsThree, allowTruncated: true });
  assert.deepEqual(r.value, { items: [1, 2, 3] });
  assert.equal(r.calls, 1);
  assert.equal(r.truncated, true);
  assert.equal(r.mended, true);
});

test('a mended answer is accepted and flagged', async () => {
  const { ask } = scripted('{"tip": "press "Save" to finish"}');
  const r = await withRetry(ask, { prompt: 'A tip.' });
  assert.deepEqual(r.value, { tip: 'press "Save" to finish' });
  assert.equal(r.mended, true);
  assert.equal(r.calls, 1);
});

test('ask may resolve an object with text; replies keeps the objects', async () => {
  const a = { text: '{"n": 1}', cost: 0.25 };
  const b = { text: '{"n": 2}', cost: 0.5 };
  const { ask } = scripted(a, b);
  const r = await withRetry(ask, { prompt: 'p', validate: (v) => (v.n === 2 ? [] : ['n must be 2']) });
  assert.deepEqual(r.value, { n: 2 });
  assert.deepEqual(r.replies, [a, b]);
  assert.equal(r.replies.reduce((sum, x) => sum + x.cost, 0), 0.75);
});

test('ask may be synchronous, validate may be async, and no validate accepts anything parseable', async () => {
  const r = await withRetry(() => '[1]', { prompt: 'p', validate: async () => [] });
  assert.deepEqual(r.value, [1]);
  const s = await withRetry(() => '[2]', { prompt: 'p' });
  assert.deepEqual(s.value, [2]);
  const t = await withRetry(() => '[3]', { prompt: 'p', validate: () => undefined });
  assert.deepEqual(t.value, [3]);
});

test('a custom reask builds the second prompt', async () => {
  const { ask, prompts } = scripted('{"n": 1}', '{"n": 2}');
  await withRetry(ask, {
    prompt: 'p',
    validate: (v) => (v.n === 2 ? [] : ['n must be 2']),
    reask: (prompt, problems, previous) => `${prompt} | ${problems.join(',')} | ${previous}`,
  });
  assert.equal(prompts[1], 'p | n must be 2 | {"n": 1}');
});

test('the previous answer is cut to 20,000 characters in the second prompt', () => {
  const p = retryPrompt('q', ['bad'], 'x'.repeat(30000));
  assert.equal(p.includes('x'.repeat(20000)), true);
  assert.equal(p.includes('x'.repeat(20001)), false);
  assert.equal(p.endsWith('Answer again with ONE corrected JSON object and nothing else.'), true);
});

test('an error from ask is passed through', async () => {
  await assert.rejects(withRetry(async () => { throw new Error('network down'); }, { prompt: 'p' }), { message: 'network down' });
});

test('bad arguments', async () => {
  await assert.rejects(withRetry('nope', { prompt: 'p' }), TypeError);
  await assert.rejects(withRetry(async () => '{}', {}), TypeError);
  await assert.rejects(withRetry(async () => '{}'), TypeError);
});
