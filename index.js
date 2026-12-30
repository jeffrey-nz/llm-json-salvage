/**
 * llm-json-salvage: get the JSON out of a language model's answer, and say what had to be done to it.
 *
 *   import { extract, parse, mend, withRetry } from 'llm-json-salvage';
 *
 * Three layers, each usable alone:
 *
 *   mendStrings / mend    repairs the two faults a model most often writes INSIDE a string: a quotation it did not
 *                         escape ("say "hello" here") and a raw line break.
 *   extract / parse       removes code fences and chat, takes the first balanced object or array, parses it, and
 *                         falls back to the repairs. A cut-off answer is closed and reported as `truncated`.
 *   withRetry             ask, validate, and ask once more with the problems listed.
 *
 * No dependencies. If the `jsonrepair` package is installed it is used as the LAST fallback, after the repairs here.
 */
import { createRequire } from 'node:module';

// ── Repairs inside strings ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Escape what a model leaves unescaped inside a JSON string: a double quote that is text, a raw newline, a raw tab.
 * A carriage return inside a string is dropped.
 *
 * A quote inside a string is structural only when what follows could follow a string: the end of the text, } or ],
 * or a , or : that is itself followed by the start of a value. The second half matters: in
 * 'sounds like "eye", and the h is silent' the quote before the comma is text, because what follows the comma is not
 * the start of a value. Any other quote is text, so it is escaped. Valid JSON comes back unchanged.
 */
export function mendStrings(src) {
  const skip = (j) => { while (j < src.length && /\s/.test(src[j])) j++; return j; };
  const VALUE = /^(?:["{[\-0-9]|(?:true|false|null)\b)/;
  let out = '';
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (!inStr) { out += c; if (c === '"') inStr = true; continue; }
    if (c === '\\') { out += c + (src[i + 1] ?? ''); i++; continue; }
    if (c === '"') {
      const j = skip(i + 1);
      const closes = j >= src.length || '}]'.includes(src[j])
        || (',:'.includes(src[j]) && VALUE.test(src.slice(skip(j + 1), skip(j + 1) + 6)));
      if (closes) { out += c; inStr = false; } else out += '\\"';
      continue;
    }
    if (c === '\n') out += '\\n';
    else if (c === '\r') out += '';
    else if (c === '\t') out += '\\t';
    else out += c;
  }
  return out;
}

let jsonrepair = null;
try { ({ jsonrepair } = createRequire(import.meta.url)('jsonrepair')); } catch { /* not installed: go without it */ }

/** The `jsonrepair` package's repair, or null when it is not installed or cannot make sense of the text. */
export function libraryRepair(src) {
  if (!jsonrepair) return null;
  try { return jsonrepair(src); } catch { return null; }
}

/** Whether the optional `jsonrepair` package was found. */
export function hasLibrary() {
  return Boolean(jsonrepair);
}

/**
 * JSON.parse with each repair in turn: `extraRepairs` first, then mendStrings, then libraryRepair. A repair is a
 * function from text to text (or null for "nothing to offer"). Throws the ORIGINAL parse error when none works.
 */
export function parseMended(src, extraRepairs = []) {
  try { return JSON.parse(src); } catch (first) {
    for (const fix of [...extraRepairs, mendStrings, libraryRepair]) {
      const s = fix(src);
      if (s == null) continue;
      try { return JSON.parse(s); } catch { /* next */ }
    }
    throw first;
  }
}

// ── Finding the JSON in an answer ───────────────────────────────────────────────────────────────────────────────

/**
 * From the first { or [ after prose labels to its matching bracket, ignoring brackets inside strings. When the text ends
 * before the brackets balance, everything from the first bracket is returned with `truncated: true`.
 */
export function extractBalanced(text) {
  // Only a single word between prose words can be a label. In particular,
  // [true], [false] and [null] are already JSON, and a damaged answer at
  // the start must not be discarded in favour of a later one.
  const label = /(?<=\p{L}\s)(?:\{\p{L}+\}|\[(?!(?:true|false|null)\])\p{L}+\])(?=\s+\p{L})/uy;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{' || text[i] === '[') {
      label.lastIndex = i;
      if (label.test(text)) {
        if (start === -1) start = i; // keep the first label if no answer follows
        i = label.lastIndex - 1;
        continue;
      }
      start = i;
      break;
    }
  }

  if (start === -1) return { jsonStr: null, truncated: false };

  const stack = [];
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];

    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (stack.length === 0) {
        return { jsonStr: text.substring(start, i + 1), truncated: false };
      }
    }
  }

  return { jsonStr: text.substring(start), truncated: true };
}

/**
 * The structural repair: ""doubled"" quotes become an escaped quotation, a comma before } or ] is removed, and,
 * when `truncated`, an open string is closed, a dangling comma dropped and every open bracket closed.
 */
export function repair(jsonStr, truncated) {
  let s = jsonStr;

  s = s.replace(/""([^"]+)""/g, (_, content) => `"\\"${content}\\""`);

  s = s.replace(/,\s*([\]}])/g, '$1');

  if (truncated) {
    let inString = false;
    let escape = false;
    const stack = [];

    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === '}' || ch === ']') stack.pop();
    }

    if (inString) s += '"';

    s = s.replace(/,\s*$/, '');

    while (stack.length > 0) {
      s += stack.pop();
    }
  }

  return s;
}

const NO_JSON = 'no JSON object or array in the text';

/** The one implementation behind extract() and extractJSONDetailed(). */
function salvage(text) {
  if (text === null || text === undefined) {
    return { data: null, truncated: false, mended: false, error: 'no text' };
  }

  if (typeof text === 'object') {
    return { data: text, truncated: false, mended: false, error: null };
  }

  if (typeof text !== 'string') {
    text = String(text);
  }

  // As written first: fences are removed only outside strings, so a value that holds a code block keeps it.
  const { jsonStr } = extractBalanced(text);
  if (!jsonStr) return { data: null, truncated: false, mended: false, error: NO_JSON };
  try {
    return { data: JSON.parse(dropFences(jsonStr)), truncated: false, mended: false, error: null };
  } catch { /* cut off, or a quote it did not escape: where the strings end is a guess from here on */ }

  // Then with the wrapper gone. JSON has no raw line break inside a string, so a fence alone on its line is wrapper.
  const unwrapped = text.replace(/^[ \t]*```(?:json)?[ \t]*\r?$/gim, '').replace(/```\s*$/, '');
  const kept = salvageFrom(unwrapped);
  if (kept.error === null) return kept;

  // Last, with every fence gone, wherever it was.
  return salvageFrom(text.replace(/```(?:json)?/gi, ''));
}

/** Fence markers removed where they are not part of a string. */
function dropFences(jsonStr) {
  if (!jsonStr.includes('```')) return jsonStr;
  return jsonStr.replace(/"(?:[^"\\]|\\.)*"?|```(?:json)?/gis, (part) => (part[0] === '"' ? part : ''));
}

/** The first balanced object or array in the text, parsed, or repaired and parsed. */
function salvageFrom(text) {
  const { jsonStr, truncated } = extractBalanced(text.trim());
  if (!jsonStr) return { data: null, truncated: false, mended: false, error: NO_JSON };
  try {
    return { data: JSON.parse(jsonStr), truncated: false, mended: false, error: null };
  } catch (first) {
    // The structural repair first (it closes a cut-off answer and says so), then the string mender, then the
    // jsonrepair package if it is installed. parseMended has why they run in that order.
    try {
      const data = parseMended(jsonStr, [(s) => repair(s, truncated)]);
      return { data, truncated, mended: true, error: null };
    } catch {
      return { data: null, truncated, mended: false, error: first.message };
    }
  }
}

/**
 * The JSON in an answer, with what was done to get it. Never throws for bad text.
 *
 *   ok         a value was recovered
 *   value      the parsed object or array, or null
 *   truncated  the text ended before the JSON did. With ok, `value` is a SHORTER document that was closed for you;
 *              a caller that needs the whole document should refuse it
 *   mended     the JSON did not parse as written and a repair was applied
 *   error      why not, when ok is false
 *
 * A value that is already an object or array is passed through untouched.
 */
export function extract(text) {
  const { data, truncated, mended, error } = salvage(text);
  const ok = data !== null && data !== undefined;
  return { ok, value: ok ? data : null, truncated, mended, error: ok ? null : (error || NO_JSON) };
}

/** `{ data, truncated }`: the parsed value or null, and whether the text ended before the JSON did. */
export function extractJSONDetailed(text) {
  const { data, truncated } = salvage(text);
  return { data, truncated };
}

/** The parsed value, or null. Does not say whether the answer was cut off: use extract() when that matters. */
export function extractJSON(text) {
  return salvage(text).data;
}

/**
 * extract() that throws. A cut-off answer is an error too unless `allowTruncated` is set; the error then carries
 * `truncated: true` and, when a shorter document could be salvaged, `value`.
 */
export function parse(text, { allowTruncated = false } = {}) {
  const r = extract(text);
  if (!r.ok) {
    const e = new Error(r.error === NO_JSON ? NO_JSON : `not parseable JSON (${r.error})`);
    e.truncated = r.truncated;
    throw e;
  }
  if (r.truncated && !allowTruncated) {
    const e = new Error('the JSON was cut off before it ended');
    e.truncated = true;
    e.value = r.value;
    throw e;
  }
  return r.value;
}

/**
 * The plain reader: one leading and one trailing code fence removed, then JSON.parse, then the text from the first
 * { to the last }. No repairs, objects only on the fallback path. Throws when there is nothing to parse.
 */
export function parseJson(text) {
  const s = String(text || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  try { return JSON.parse(s); } catch { /* fall through to the outermost braces */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(s.slice(a, b + 1));
  throw new Error('no JSON object in the answer');
}

// ── Ask, validate, ask once more ────────────────────────────────────────────────────────────────────────────────

/** The second prompt: the first one, why its answer was refused, and the answer itself. */
export function retryPrompt(prompt, problems, previous) {
  return `${prompt}\n\nYour previous answer was refused by the program that reads it:\n- ${problems.join('\n- ')}\n\nPrevious answer:\n${String(previous ?? '').slice(0, 20000)}\n\nAnswer again with ONE corrected JSON object and nothing else.`;
}

/**
 * Ask for JSON, check it by program, and send it back ONCE with its problems listed if it fails.
 *
 *   ask(prompt)      your own async function; returns the answer as a string, or an object with a `text` string
 *   prompt           the question
 *   validate(value)  returns a list of problems; empty (or nothing) means accepted. May be async
 *   allowTruncated   accept an answer that was cut off and closed by the salvage (default false: ask again)
 *   reask            builds the second prompt from (prompt, problems, previousText); default retryPrompt
 *
 * Resolves `{ value, calls, text, truncated, mended, replies }`. Throws when the second answer fails too; the error
 * carries `problems`, `calls`, `text` and `replies`, so the caller can degrade instead of acting on a bad answer.
 */
export async function withRetry(ask, { prompt, validate = () => [], allowTruncated = false, reask = retryPrompt } = {}) {
  if (typeof ask !== 'function') throw new TypeError('withRetry: ask must be a function');
  if (typeof prompt !== 'string') throw new TypeError('withRetry: prompt must be a string');
  const replies = [];
  let calls = 0;
  let problems = [];
  let lastText = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = attempt === 0 ? prompt : reask(prompt, problems, lastText);
    const reply = await ask(p);
    replies.push(reply);
    calls += 1;
    lastText = typeof reply === 'string' ? reply : String(reply?.text ?? '');
    const r = extract(lastText);
    if (!r.ok) { problems = [r.error === NO_JSON ? NO_JSON : `not parseable JSON (${r.error})`]; continue; }
    if (r.truncated && !allowTruncated) { problems = ['the JSON was cut off before it ended']; continue; }
    problems = (await validate(r.value)) || [];
    if (!problems.length) {
      return { value: r.value, calls, text: lastText, truncated: r.truncated, mended: r.mended, replies };
    }
  }
  const e = new Error(`the answer failed its checks twice: ${problems.join('; ')}`);
  e.problems = problems;
  e.calls = calls;
  e.text = lastText;
  e.replies = replies;
  throw e;
}

/** Short names. */
export const mend = mendStrings;
