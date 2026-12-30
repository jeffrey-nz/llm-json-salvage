/** What extract() found, and what had to be done to get it. */
export interface ExtractResult<T = unknown> {
  /** A value was recovered. */
  ok: boolean;
  /** The parsed object or array, or null when ok is false. */
  value: T | null;
  /**
   * The text ended before the JSON did. With ok, `value` is a shorter document that was closed for you.
   * With ok false, the cut-off text could not be salvaged.
   */
  truncated: boolean;
  /** The JSON did not parse as written and a repair was applied. */
  mended: boolean;
  /** Why not, when ok is false; otherwise null. */
  error: string | null;
}

/** A repair: text in, repaired text out, or null for "nothing to offer". */
export type Repair = (src: string) => string | null | undefined;

/**
 * The JSON in an answer: code fences and surrounding chat removed, the first balanced object or array parsed,
 * repairs applied if it does not parse. Never throws for bad text. An object or array passed in is returned as is.
 */
export function extract<T = unknown>(text: unknown): ExtractResult<T>;

/** extract() that throws. A cut-off answer throws too unless `allowTruncated` is set. */
export function parse<T = unknown>(text: unknown, options?: { allowTruncated?: boolean }): T;

/**
 * Escape what a model leaves unescaped inside a JSON string: a double quote that is text, a raw newline, a raw
 * tab. A carriage return inside a string is dropped. Valid JSON comes back unchanged.
 */
export function mendStrings(src: string): string;

/** The same function as mendStrings. */
export const mend: typeof mendStrings;

/** JSON.parse, then each repair in turn: extraRepairs, mendStrings, libraryRepair. Throws the original error. */
export function parseMended<T = unknown>(src: string, extraRepairs?: Repair[]): T;

/** The optional `jsonrepair` package's repair, or null when it is not installed or gives up. */
export function libraryRepair(src: string): string | null;

/** Whether the optional `jsonrepair` package was found. */
export function hasLibrary(): boolean;

/** The parsed value, or null. Does not report truncation. */
export function extractJSON<T = unknown>(text: unknown): T | null;

/** The parsed value or null, and whether the text ended before the JSON did. */
export function extractJSONDetailed<T = unknown>(text: unknown): { data: T | null; truncated: boolean };

/** The first balanced block after prose labels; `truncated` when the text ends before it closes. */
export function extractBalanced(text: string): { jsonStr: string | null; truncated: boolean };

/**
 * The structural repair: ""doubled"" quotes, a comma before } or ], and, when `truncated`, closing the open
 * string and brackets.
 */
export function repair(jsonStr: string, truncated?: boolean): string;

/**
 * The plain reader: one leading and one trailing code fence removed, JSON.parse, then first { to last }.
 * No repairs. Throws when there is nothing to parse.
 */
export function parseJson<T = unknown>(text: unknown): T;

/** The second prompt withRetry sends: the first, the problems, the previous answer (first 20,000 characters). */
export function retryPrompt(prompt: string, problems: string[], previous: string): string;

export interface WithRetryOptions<T = unknown> {
  /** The question. */
  prompt: string;
  /** Returns a list of problems; empty, null or undefined means accepted. */
  validate?: (value: T) => string[] | null | undefined | void | Promise<string[] | null | undefined | void>;
  /** Accept an answer that was cut off and closed by the salvage. Default false: it is asked again. */
  allowTruncated?: boolean;
  /** Builds the second prompt. Default retryPrompt. */
  reask?: (prompt: string, problems: string[], previous: string) => string;
}

export interface WithRetryResult<T = unknown, R = unknown> {
  value: T;
  /** 1 or 2. */
  calls: number;
  /** The text of the accepted answer. */
  text: string;
  truncated: boolean;
  mended: boolean;
  /** What ask() returned, in order: for adding up your own cost or usage fields. */
  replies: R[];
}

/** The error withRetry throws when the second answer fails too. */
export interface WithRetryError<R = unknown> extends Error {
  problems: string[];
  calls: number;
  /** The text of the last answer. */
  text: string;
  replies: R[];
}

/**
 * Ask for JSON, check it by program, and ask ONCE more with the problems listed if it fails.
 * `ask` is your own function: it takes a prompt and resolves the answer as a string or as an object with `text`.
 * Rejects with a WithRetryError when the second answer fails too. An error thrown by `ask` is passed through.
 */
export function withRetry<T = unknown, R extends string | { text: string } = string | { text: string }>(
  ask: (prompt: string) => R | Promise<R>,
  options: WithRetryOptions<T>,
): Promise<WithRetryResult<T, R>>;
