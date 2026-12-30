# llm-json-salvage

**Get the JSON out of a language model's answer, and know what had to be done to it.**

You ask a model for JSON and you get something close to JSON. The usual faults, most of
them worse when the answer comes from a chat UI than from an API with a JSON mode:

- **Fences.** The object arrives inside a ```` ```json ```` block.
- **Chatter.** "Here you go:" in front, "Anything else?" behind.
- **Cut-off answers.** The output limit is reached and the text stops in the middle of a
  string. Most repair tools close the brackets and hand you a shorter document that looks
  whole.
- **Unescaped quotes.** The model writes a quotation inside a string and does not escape
  it: `{"tip": "press "Save" to finish"}`. Asking again rarely helps, because the model
  repeats the habit.
- **Raw line breaks** inside a string, where JSON needs `\n`.

`llm-json-salvage` removes the first two, repairs the last two, and for a cut-off answer
it closes what it can and tells you `truncated: true`, so a caller that needs the whole
document can refuse it. Text with no JSON in it is refused, never turned into something.

No dependencies. Node 18+. ES modules, with TypeScript types.

## Quick start

```
npm install llm-json-salvage
```

```js
import { extract, withRetry } from 'llm-json-salvage';

const answer = 'Here you go:\n```json\n{"tip": "press "Save" to finish"}\n```\nAnything else?';
extract(answer);
// { ok: true, value: { tip: 'press "Save" to finish' }, truncated: false, mended: true, error: null }

extract('{"title": "Report", "sections": ["Intro", "Meth');
// { ok: true, value: { title: 'Report', sections: [ 'Intro', 'Meth' ] }, truncated: true, mended: true, error: null }

extract('I could not find any results for that query.');
// { ok: false, value: null, truncated: false, mended: false, error: 'no JSON object or array in the text' }

const validate = (v) => (v.items?.length === 3 ? [] : ['items must have exactly 3 entries']);
const r = await withRetry(ask, { prompt: 'Three numbers as {"items": [...]}', validate });
// ask answered {"items": [1, 2]} and then {"items": [1, 2, 3]}:  r.value is { items: [ 1, 2, 3 ] }, r.calls is 2
```

`ask` is your own function: it takes a prompt and returns the model's answer. This
package contains no model client.

## The functions

### `extract(text)`

Returns `{ ok, value, truncated, mended, error }` and never throws for bad text.

1. The text from the first `{` or `[` to the bracket that balances it is taken. Brackets
   inside strings are not counted. Anything before or after is ignored, so when an answer
   holds two JSON blocks, **the first one wins**. A single bracketed word between prose words
   can be skipped before the answer, as in `Use {braces} like this: {"a": 1}`. This does not
   skip a block at the start, valid arrays such as `[true]`, or a broken object with a key.
2. Fence markers outside strings are removed. Markdown inside a string is kept, even if
   the answer itself starts with a fence that is never closed. If the JSON is damaged, where
   its strings end is a guess, so fences alone on a line go first, and every fence last.
3. `JSON.parse`. If that works, `mended` is `false`.
4. Otherwise the repairs are tried in this order, and the first result that parses is
   used: the structural repair (`repair`), the string mender (`mendStrings`), and the
   `jsonrepair` package if you have installed it.

| Field | Meaning |
|---|---|
| `ok` | A value was recovered. |
| `value` | The object or array, or `null`. |
| `truncated` | The text ended before the brackets balanced. With `ok: true`, `value` is a shorter document that was closed for you. With `ok: false`, it was cut off somewhere that could not be closed. |
| `mended` | The JSON did not parse as written and a repair was applied. |
| `error` | Why not, when `ok` is `false`: `'no JSON object or array in the text'`, `'no text'` for `null` or `undefined`, or the JSON engine's own message for the first parse failure. |

Only objects and arrays are found. A bare string, number, `true` or `null` is not
something a model is asked for as a document, so it is refused. A value that is already
an object or array is passed through untouched.

### `parse(text, { allowTruncated })`

`extract` that throws. It also throws for a cut-off answer, unless `allowTruncated` is
`true`:

```js
parse('{"items": [1, 2, 3');
// Error: the JSON was cut off before it ended     (e.truncated is true, e.value is { items: [ 1, 2, 3 ] })

parse('{"items": [1, 2, 3', { allowTruncated: true });
// { items: [ 1, 2, 3 ] }
```

### `mend(text)` (also exported as `mendStrings`)

Text in, text out. It walks the JSON and, inside strings only, escapes a quote that is
text, escapes a raw newline or tab, and drops a carriage return.

```js
mend('{"tip": "press "Save" to finish"}');   // {"tip": "press \"Save\" to finish"}
mend('{"a": "one<a real line break>two"}');   // {"a": "one\ntwo"}
```

The rule for a quote inside a string: it ends the string only if what follows could
follow a string. That is the end of the text, `}` or `]`, or a `,` or `:` that is itself
followed by the start of a value (`"`, `{`, `[`, `-`, a digit, `true`, `false`, `null`).
Any other quote is text and is escaped. The second half of the rule is what reads this
correctly:

```js
extract('{"note": "he said "no", and left", "n": 2}').value;
// { note: 'he said "no", and left', n: 2 }
```

The quote before the comma is text, because `and left` is not the start of a value.
Valid JSON comes back from `mend` unchanged.

### `withRetry(ask, { prompt, validate, allowTruncated, reask })`

Ask, check by program, and ask **once** more with the problems listed.

- `ask(prompt)` is yours. It may be async, and returns the answer as a string or as an
  object with a `text` string.
- `validate(value)` returns a list of problems as strings. Empty, or nothing, means
  accepted. It may be async.
- An answer with no JSON in it, or one that cannot be repaired, counts as a problem. So
  does a cut-off answer, unless `allowTruncated` is `true`.
- The second prompt is the first prompt, then the problems as a list, the previous answer
  (its first 20,000 characters), and a request for one corrected JSON object. Pass
  `reask(prompt, problems, previousText)` to word it yourself. The default is exported as
  `retryPrompt`.

It resolves `{ value, calls, text, truncated, mended, replies }`. `replies` holds what
`ask` returned each time, so you can add up your own token or cost fields.

When the second answer fails too it throws, and there is no third call. The error
carries `problems` (the list from the last attempt), `calls`, `text` and `replies`:

```js
try {
  await withRetry(ask, { prompt, validate });
} catch (e) {
  e.message;    // 'the answer failed its checks twice: items must have exactly 3 entries'
  e.problems;   // [ 'items must have exactly 3 entries' ]
}
```

An error thrown by `ask` itself is passed through unchanged and is not retried.

### The parts

- `parseMended(text, extraRepairs?)`: `JSON.parse`, then each repair in turn (yours
  first, then `mendStrings`, then `libraryRepair`). Throws the original parse error when
  none works. No fence or chat removal.
- `extractJSON(text)`: the value or `null`. `extractJSONDetailed(text)`: `{ data, truncated }`.
- `extractBalanced(text)`: `{ jsonStr, truncated }`, the balanced text itself.
- `repair(jsonStr, truncated)`: the structural repair. `""doubled""` quotes become an
  escaped quotation, a comma before `}` or `]` is removed, and when `truncated` is true an
  open string is closed, a dangling comma dropped and every open bracket closed.
- `libraryRepair(text)`: `jsonrepair`'s result, or `null` if it is not installed or gives
  up. `hasLibrary()` says whether it was found.
- `parseJson(text)`: a plain reader with no repairs. One leading and one trailing fence
  removed, `JSON.parse`, then the text from the first `{` to the last `}`. Throws.

## With and without `jsonrepair`

[`jsonrepair`](https://www.npmjs.com/package/jsonrepair) is an optional peer dependency.
If it is installed next to this package it is used as the last repair; if not, nothing
changes except that fewer faults can be repaired.

| Input | Without it | With it |
|---|---|---|
| Fences, chat, unescaped inner quotes, raw newlines, `""doubled""` quotes | repaired | repaired |
| Trailing commas: `{"a": [1, 2,], "b": 3,}` | repaired | repaired |
| Cut off inside a string, an array or after a value | closed, `truncated: true` | the same |
| Cut off after a key: `{"a": 1, "b":` | `ok: false`, `truncated: true` | `{ a: 1, b: null }`, `truncated: true` |
| Single quotes: `{'a': 'b'}` | `ok: false` | `{ a: 'b' }` |
| Comments: `{"a": 1 // the count` ... `}` | `ok: false` | `{ a: 1 }` |
| Python literals: `{"a": True, "b": None}` | `ok: false` | `{ a: true, b: null }` |
| An unescaped quote and a trailing comma in one answer | `ok: false` | repaired |

The built-in repairs are each tried on the original text; they are not combined. That is
why the last row needs the library.

## How this differs from `jsonrepair`

`jsonrepair` repairs many more kinds of broken JSON than this package does on its own.
The differences are in what happens around the JSON, in what is said about a cut-off
answer, and in one kind of unescaped quote. Every example below was run against
`jsonrepair` 3.15.0, and against `extract` without `jsonrepair` installed.

**A quotation followed by a comma.**

```js
const text = '{"note": "he said "no", and left", "n": 2}';
jsonrepair(text);        // throws: Colon expected at position 33
extract(text).value;     // { note: 'he said "no", and left', n: 2 }
```

(`jsonrepair` does repair the simpler `{"tip": "press "Save" to finish"}`.)

**Chat around the JSON becomes data.**

```js
const text = 'Sure! Here is the result:\n\n{"a": 1}\n\nLet me know.';
JSON.parse(jsonrepair(text));   // [ 'Sure! Here is the result:', { a: 1 }, 'Let me know.' ]
extract(text).value;            // { a: 1 }
```

**Text with no JSON becomes a string.**

```js
const text = 'I could not find any results for that query.';
JSON.parse(jsonrepair(text));   // 'I could not find any results for that query.'
extract(text).ok;               // false
```

**A cut-off answer comes back looking whole.**

```js
const text = '{"title": "Report", "sections": ["Intro", "Meth';
jsonrepair(text);    // {"title": "Report", "sections": ["Intro", "Meth"]}     and nothing says it was cut off
extract(text);       // the same value, with truncated: true
```

**Two JSON blocks.**

```js
const text = 'First: {"a": 1}\nSecond: {"b": 2}';
jsonrepair(text);        // throws: Unexpected character "{" at position 7
extract(text).value;     // { a: 1 }
```

If your input is a file of slightly broken JSON, use `jsonrepair`. If it is a model's
answer, use this, and install `jsonrepair` beside it for the faults in the table above.

## Limits

These are behaviours, not plans. Each was run.

- **`truncated` means the brackets never balanced.** That is nearly always a cut-off
  answer, but a string that the menders cannot see the end of has the same effect:
  `{"reply": "I said "ok"}` comes back as `{ reply: 'I said "ok' }` with `truncated: true`.
  Either way the flag is telling you the value is not what the model wrote.
- **A closed document is shorter, not whole.** `{"items": [1, 2, 3` gives three items
  whether the model meant three or thirty. `parse` and `withRetry` refuse it by default
  for that reason.
- **The first bracket in the text starts the JSON.** `Use {braces} like this: {"a": 1}`
  is refused, because `{braces}` is found first and is not JSON. Ask the model to put the
  JSON first, or in a fence with nothing bracketed before it.
- **The trailing-comma repair is a text replacement** and applies only when the JSON
  does not parse as written. In that case a comma before a bracket inside a string goes
  too: `{"a": "x, ]", "b": 1,}` gives `{ a: 'x]', b: 1 }`.
- **Some quotations cannot be told from structure.** `{"a": "he said "yes", "no" and left"}`
  is refused: after the comma comes a quote, which is how the next key would start.
- **Installing `jsonrepair` makes `extract` more willing.** `See note [a] for details` is
  refused without it and gives `[ 'a' ]` with it, because `[a]` is something the library
  can repair. Check `mended`, and validate what you get.
- **Error text for a parse failure is the JSON engine's** and differs between Node
  versions. Test `ok` and `truncated`, not the wording.
- Nothing here checks that the value has the shape you asked for. That is what
  `validate` in `withRetry` is for.

## Licence

MIT: see [LICENSE](LICENSE).
