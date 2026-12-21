/**
 * Best-effort JSON repair. Turns "almost JSON" (hand-edited payloads, log
 * excerpts, JavaScript object literals, Python dicts, LLM output) into strict
 * JSON, keeping the original layout where it can, and reports every change it
 * made. The result is only offered when it parses with `JSON.parse`.
 *
 * Fixes: missing values (`"a":,` → `"a":null`), raw line breaks/tabs and other
 * control characters inside strings, unescaped inner quotes, single/back/smart
 * quotes, unquoted keys and bare-word values, missing/extra/trailing commas,
 * missing colons, unclosed strings/objects/arrays, mismatched or stray closing
 * brackets, comments, Python/JS literals (True, None, undefined, NaN…), JSON5
 * numbers (hex, +1, .5, 5.), invalid escapes, Markdown code fences, and
 * several top-level values (wrapped in an array).
 */

export interface RepairFix {
  /** 1-based line in the original input. */
  line: number;
  message: string;
}

export interface RepairResult {
  ok: boolean;
  text: string;
  fixes: RepairFix[];
  /** Why the repair failed (when `ok` is false). */
  error?: string;
}

export interface RepairOptions {
  /** Keep `//` and block comments (for JSONC) instead of removing them. */
  keepComments?: boolean;
}

const MAX_DEPTH = 2000;
const MAX_FIXES_PER_KIND = 10_000;

const OPEN_QUOTES: Record<string, string> = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’' };
const VALID_ESCAPES = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const CTRL_ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };

const isWs = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '﻿' || c === ' ';
const isIdentStart = (c: string) => /[A-Za-z_$À-￿]/.test(c) && !(c in OPEN_QUOTES) && c !== '”' && c !== '’';
const isIdentChar = (c: string) => /[\w$\-.À-￿]/.test(c) && !(c in OPEN_QUOTES) && c !== '”' && c !== '’';
const isNumberStart = (c: string) => /[-+.\d]/.test(c);

class Abort extends Error {}

class Repairer {
  private i = 0;
  private out: string[] = [];
  readonly fixes: RepairFix[] = [];
  private readonly lineStarts: number[] = [0];
  private readonly counts = new Map<string, number>();
  private readonly stack: ('{' | '[')[] = [];
  /** Source offset of each ',' copied to `out` (keyed by its index in `out`), for fix line numbers. */
  private readonly commaOffsets = new Map<number, number>();

  private s: string;
  private readonly opts: RepairOptions;

  constructor(s: string, opts: RepairOptions) {
    this.s = s;
    this.opts = opts;
    for (let k = 0; k < s.length; k++) if (s[k] === '\n') this.lineStarts.push(k + 1);
  }

  // ------------------------------------------------------------ helpers

  private lineAt(offset: number): number {
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  private fix(offset: number, message: string) {
    const n = (this.counts.get(message) ?? 0) + 1;
    this.counts.set(message, n);
    if (n <= MAX_FIXES_PER_KIND) this.fixes.push({ line: this.lineAt(Math.min(offset, this.s.length)), message });
  }

  private get c(): string {
    return this.s[this.i] ?? '';
  }

  private emit(t: string) {
    this.out.push(t);
  }

  private get eof() {
    return this.i >= this.s.length;
  }

  /** Copy whitespace; drop (or keep) comments. */
  private ws() {
    const s = this.s;
    for (;;) {
      const start = this.i;
      while (this.i < s.length && isWs(s[this.i])) this.i++;
      if (this.i > start) this.emit(s.slice(start, this.i).replace(/[﻿ ]/g, ' '));
      if (s[this.i] === '/' && s[this.i + 1] === '/') {
        const end = s.indexOf('\n', this.i);
        const stop = end === -1 ? s.length : end;
        this.comment(this.i, stop);
      } else if (s[this.i] === '/' && s[this.i + 1] === '*') {
        const end = s.indexOf('*/', this.i + 2);
        const stop = end === -1 ? s.length : end + 2;
        if (end === -1 && this.opts.keepComments) {
          this.emit(s.slice(this.i, stop) + ' */');
          this.fix(this.i, 'Closed an unterminated comment');
          this.i = stop;
        } else this.comment(this.i, stop);
      } else if (s[this.i] === '#' && /^#(?:[\s#!]|$)/.test(s.slice(this.i, this.i + 2))) {
        const end = s.indexOf('\n', this.i);
        this.comment(this.i, end === -1 ? s.length : end);
      } else return;
    }
  }

  private comment(start: number, stop: number) {
    if (this.opts.keepComments && this.s[start] !== '#') this.emit(this.s.slice(start, stop));
    else this.fix(start, 'Removed a comment');
    this.i = stop;
  }

  /** Index of the next significant character at or after `from` (skips whitespace and comments). */
  private peekIndex(from = this.i): number {
    const s = this.s;
    let k = from;
    for (;;) {
      while (k < s.length && isWs(s[k])) k++;
      if (s[k] === '/' && s[k + 1] === '/') {
        const e = s.indexOf('\n', k);
        k = e === -1 ? s.length : e;
      } else if (s[k] === '/' && s[k + 1] === '*') {
        const e = s.indexOf('*/', k + 2);
        k = e === -1 ? s.length : e + 2;
      } else return k;
    }
  }

  private startsValue(c: string): boolean {
    return c === '{' || c === '[' || c in OPEN_QUOTES || isNumberStart(c) || isIdentStart(c);
  }

  // ------------------------------------------------------------ document

  run(): string {
    this.stripFences();
    this.ws();
    const spans: [number, number][] = [];
    while (!this.eof) {
      const c = this.c;
      if (c === '}' || c === ']' || c === ',' || c === ':' || c === ';') {
        this.fix(this.i, c === '}' || c === ']' ? `Removed an extra '${c}'` : `Removed a stray '${c}'`);
        this.i++;
        this.ws();
        continue;
      }
      const before = this.i;
      const outStart = this.out.length;
      if (this.value()) spans.push([outStart, this.out.length]);
      else this.fix(this.i, `Removed an unexpected character '${c}'`);
      if (this.i === before) this.i++; // always make progress
      this.ws();
    }
    if (spans.length === 0) throw new Abort('There is no JSON value to repair.');
    if (spans.length === 1) return this.out.join('');
    this.fix(0, `Wrapped ${spans.length} top-level values in an array`);
    const values = spans.map(([a, b]) => this.out.slice(a, b).join('').trim());
    return `[\n${values.join(',\n')}\n]\n`;
  }

  /** Remove a surrounding ```json … ``` Markdown fence. */
  private stripFences() {
    const m = /^\s*```[\w-]*[ \t]*\r?\n/.exec(this.s);
    if (!m) return;
    const close = this.s.lastIndexOf('```');
    if (close <= m[0].length - 1) return;
    this.fix(0, 'Removed a Markdown code fence');
    // Blank out the fences in place so offsets (and line numbers) stay valid.
    const blank = (t: string) => t.replace(/[^\n]/g, ' ');
    const s = blank(m[0]) + this.s.slice(m[0].length, close) + blank(this.s.slice(close));
    this.s = s;
  }

  // ------------------------------------------------------------ values

  /** Parse one value at the cursor. Returns false (consuming nothing) if no value starts here. */
  private value(): boolean {
    const c = this.c;
    if (c === '{') return this.object(), true;
    if (c === '[') return this.array(), true;
    if (c in OPEN_QUOTES) return this.string(), true;
    if (isNumberStart(c)) return this.number();
    if (isIdentStart(c)) return this.word(), true;
    return false;
  }

  private enter(kind: '{' | '[') {
    if (this.stack.length >= MAX_DEPTH) throw new Abort(`The document is nested more than ${MAX_DEPTH} levels deep.`);
    this.stack.push(kind);
  }

  private object() {
    const open = this.i;
    this.enter('{');
    this.emit('{');
    this.i++;
    let members = 0;
    for (;;) {
      this.ws();
      const c = this.c;
      if (c === '}' || c === ']' || this.eof) this.dropTrailingComma();
      if (c === '}') {
        this.emit('}');
        this.i++;
        break;
      }
      if (this.eof) {
        this.emit(members ? '\n}' : '}');
        this.fix(open, "Added a missing '}' to close the object");
        break;
      }
      if (c === ']') {
        if (this.stack.includes('[')) {
          // `[{"a":1]` — the object was never closed; let the array take the ']'.
          this.emit('}');
          this.fix(this.i, "Added a missing '}' to close the object");
        } else {
          this.emit('}');
          this.fix(this.i, "Replaced ']' with '}' to close the object");
          this.i++;
        }
        break;
      }
      if (c === ',' || c === ';') {
        this.fix(this.i, `Removed an extra '${c}'`);
        this.i++;
        continue;
      }
      // ---- key
      const keyStart = this.i;
      let key: string | null = null;
      if (c in OPEN_QUOTES) key = this.string();
      else if (isIdentStart(c) || /[\d-]/.test(c)) key = this.bareKey();
      else if (c === ':') {
        this.fix(this.i, 'Added an empty property name');
        this.emit('""');
        key = '';
      } else {
        this.fix(this.i, `Removed an unexpected character '${c}'`);
        this.i++;
        continue;
      }
      // ---- colon
      this.ws();
      if (this.c === ':') {
        this.emit(':');
        this.i++;
      } else if (this.c === '=') {
        this.emit(':');
        this.fix(this.i, `Replaced '=' with ':' after "${key}"`);
        this.i++;
      } else {
        this.emit(':');
        this.fix(keyStart, `Added a missing ':' after "${key}"`);
      }
      // ---- value
      this.ws();
      const vc = this.c;
      if (vc === ',' || vc === '}' || vc === ']' || this.eof || !this.value()) {
        if (!(vc === ',' || vc === '}' || vc === ']' || this.eof)) {
          // garbage where the value should be, e.g. `"a": @` — drop it
          this.fix(this.i, `Removed an unexpected character '${vc}'`);
          this.i++;
        }
        this.emit('null');
        this.fix(this.i, `Added null for the missing value of "${key}"`);
      }
      members++;
      // ---- separator
      this.ws();
      if (this.c === ',' || this.c === ';') this.separator();
      else if (this.c !== '}' && this.c !== ']' && !this.eof && (this.c in OPEN_QUOTES || isIdentStart(this.c) || /\d/.test(this.c))) {
        this.insertComma();
      }
    }
    this.stack.pop();
  }

  private array() {
    const open = this.i;
    this.enter('[');
    this.emit('[');
    this.i++;
    let items = 0;
    for (;;) {
      this.ws();
      const c = this.c;
      if (c === ']' || c === '}' || this.eof) this.dropTrailingComma();
      if (c === ']') {
        this.emit(']');
        this.i++;
        break;
      }
      if (this.eof) {
        this.emit(items ? '\n]' : ']');
        this.fix(open, "Added a missing ']' to close the array");
        break;
      }
      if (c === '}') {
        if (this.stack.includes('{')) {
          this.emit(']');
          this.fix(this.i, "Added a missing ']' to close the array");
        } else {
          this.emit(']');
          this.fix(this.i, "Replaced '}' with ']' to close the array");
          this.i++;
        }
        break;
      }
      if (c === ',' || c === ';') {
        // `[1,,2]` / `[,1]` — an empty slot; JSON has no holes
        this.fix(this.i, `Removed an extra '${c}'`);
        this.i++;
        continue;
      }
      const before = this.i;
      if (!this.value()) {
        this.fix(this.i, `Removed an unexpected character '${c}'`);
        this.i++;
        continue;
      }
      if (this.i === before) this.i++;
      items++;
      this.ws();
      if (this.c === ',' || this.c === ';') this.separator();
      else if (this.c !== ']' && this.c !== '}' && !this.eof && this.startsValue(this.c)) {
        this.insertComma();
      }
    }
    this.stack.pop();
  }

  /** Index in `out` of the last emitted token that is not whitespace or a comment. */
  private lastToken(): number {
    let k = this.out.length - 1;
    while (k >= 0 && (/^\s*$/.test(this.out[k]) || this.out[k].startsWith('//') || this.out[k].startsWith('/*'))) k--;
    return k;
  }

  /** Copy a ',' (or replace a ';') between members/items. */
  private separator() {
    if (this.c === ';') this.fix(this.i, "Replaced ';' with ','");
    this.commaOffsets.set(this.out.length, this.i);
    this.emit(',');
    this.i++;
  }

  /** Before a closing bracket: remove a ',' left after the last member/item. */
  private dropTrailingComma() {
    const k = this.lastToken();
    if (k >= 0 && this.out[k] === ',') {
      this.out.splice(k, 1);
      this.fix(this.commaOffsets.get(k) ?? this.i, 'Removed a trailing comma');
    }
  }

  /** Insert a ',' right after the previous value (before the whitespace already copied). */
  private insertComma() {
    this.out.splice(this.lastToken() + 1, 0, ',');
    this.fix(this.i, "Added a missing ','");
  }

  // ------------------------------------------------------------ strings

  /**
   * Is the quote at `q` the real end of the string? A quote followed by
   * something that can follow a string (`,` `:` `}` `]`, end of line, another
   * string) ends it; otherwise it is an unescaped quote inside the text —
   * but only if the line has another quote that can close the string.
   */
  private endsString(q: number, close: string): boolean {
    const s = this.s;
    let k = q + 1;
    while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
    const n = s[k] ?? '';
    if (n === '' || n === ',' || n === ':' || n === '}' || n === ']' || n === '\n' || n === '\r' || n === '/' || n === '"') return true;
    // Look for a later closing quote on the same line that is itself followed by a separator,
    // with only plain text in between (`"He said "hi" to me",`). Structure in between
    // (`"b" 3 {"c": 1}`) means the string really ended here and a comma is missing.
    for (let j = q + 1; j < s.length && s[j] !== '\n'; j++) {
      if (s[j] === '\\') {
        j++;
        continue;
      }
      if ('{}[]:,'.includes(s[j])) return true;
      if (s[j] === close) {
        let m = j + 1;
        while (m < s.length && (s[m] === ' ' || s[m] === '\t')) m++;
        const after = s[m] ?? '';
        if (after === '' || after === ',' || after === ':' || after === '}' || after === ']' || after === '\n' || after === '\r') return false;
      }
    }
    return true;
  }

  /**
   * A raw line break inside a string: is it part of the text (the string
   * closes properly later) or did someone forget the closing quote?
   */
  private newlineInString(at: number, close: string): boolean {
    const s = this.s;
    for (let j = at; j < s.length; j++) {
      const ch = s[j];
      if (ch === '\\') {
        j++;
        continue;
      }
      if (ch === close) {
        let m = j + 1;
        while (m < s.length && isWs(s[m])) m++;
        const after = s[m] ?? '';
        return after === '' || after === ',' || after === ':' || after === '}' || after === ']';
      }
      // A line that starts a new member (`"key":`) means the string ended earlier.
      if (ch === '\n') {
        const rest = s.slice(j + 1, j + 200);
        if (/^\s*"[^"\n]*"\s*:/.test(rest)) return false;
      }
    }
    return false;
  }

  /** Parse a string with any quote style; emits a strict JSON string and returns its decoded text (for messages). */
  private string(): string {
    const s = this.s;
    const start = this.i;
    const openQ = s[this.i];
    const close = OPEN_QUOTES[openQ];
    const smartAlt = openQ === '“' ? '"' : openQ === '‘' ? "'" : null;
    if (openQ !== '"') this.fix(start, openQ === "'" ? 'Replaced single quotes with double quotes' : openQ === '`' ? 'Replaced backticks with double quotes' : 'Replaced curly quotes with straight double quotes');
    this.i++;
    let body = '';
    let text = '';
    for (;;) {
      if (this.i >= s.length) {
        this.fix(start, 'Added a missing closing quote');
        break;
      }
      const ch = s[this.i];
      if (ch === close || (smartAlt && ch === smartAlt)) {
        if (this.endsString(this.i, ch)) {
          this.i++;
          break;
        }
        this.fix(this.i, ch === '"' ? 'Escaped a double quote inside a string' : 'Kept a quote character inside a string');
        body += ch === '"' ? '\\"' : ch;
        text += ch;
        this.i++;
        continue;
      }
      if (ch === '\\') {
        const n = s[this.i + 1] ?? '';
        if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(this.i + 2, this.i + 6))) {
          body += s.slice(this.i, this.i + 6);
          text += String.fromCharCode(parseInt(s.slice(this.i + 2, this.i + 6), 16));
          this.i += 6;
        } else if (VALID_ESCAPES.has(n)) {
          body += '\\' + n;
          text += n;
          this.i += 2;
        } else if (n === "'" || n === '`') {
          body += n;
          text += n;
          this.i += 2;
        } else if (n === '\n' || n === '\r') {
          // JS line continuation
          this.fix(this.i, 'Removed a line continuation inside a string');
          this.i += n === '\r' && s[this.i + 2] === '\n' ? 3 : 2;
        } else if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.slice(this.i + 2, this.i + 4))) {
          body += '\\u00' + s.slice(this.i + 2, this.i + 4).toLowerCase();
          text += String.fromCharCode(parseInt(s.slice(this.i + 2, this.i + 4), 16));
          this.fix(this.i, 'Converted a \\x escape to \\u');
          this.i += 4;
        } else {
          body += '\\\\';
          text += '\\';
          this.fix(this.i, 'Escaped a lone backslash');
          this.i++;
        }
        continue;
      }
      if (ch === '\n' || ch === '\r') {
        if (this.newlineInString(this.i, close)) {
          this.fix(this.i, 'Escaped a line break inside a string');
          const crlf = ch === '\r' && s[this.i + 1] === '\n'; // one Windows line break, one fix
          body += crlf ? '\\r\\n' : CTRL_ESCAPES[ch];
          text += crlf ? '\r\n' : ch;
          this.i += crlf ? 2 : 1;
          continue;
        }
        this.fix(start, 'Added a missing closing quote');
        // trim trailing spaces that would otherwise end up inside the string
        const trimmed = body.replace(/[ \t]+$/, '');
        text = text.slice(0, text.length - (body.length - trimmed.length));
        body = trimmed;
        break;
      }
      if (ch < ' ') {
        this.fix(this.i, ch === '\t' ? 'Escaped a tab inside a string' : 'Escaped a control character inside a string');
        body += CTRL_ESCAPES[ch] ?? '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
        text += ch;
        this.i++;
        continue;
      }
      if (ch === '"') {
        // literal " inside a '…' string
        body += '\\"';
        text += ch;
        this.i++;
        continue;
      }
      body += ch;
      text += ch;
      this.i++;
    }
    this.emit('"' + body + '"');
    return text;
  }

  /** An unquoted property name such as `name:` or `my-key:`. */
  private bareKey(): string {
    const s = this.s;
    const start = this.i;
    while (this.i < s.length && s[this.i] !== ':' && s[this.i] !== '=' && !isWs(s[this.i]) && !',{}[]"\''.includes(s[this.i])) this.i++;
    const key = s.slice(start, this.i);
    this.emit(JSON.stringify(key));
    this.fix(start, `Added quotes around the property name ${key}`);
    return key;
  }

  // ------------------------------------------------------------ numbers and words

  private number(): boolean {
    const s = this.s;
    const start = this.i;
    const m = /^[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|Infinity|NaN)/.exec(s.slice(start, start + 400));
    if (!m) {
      if (s[start] === '-' || s[start] === '+') {
        // `-` on its own, or `-foo`
        const w = /^[+-][A-Za-z_$][\w$]*/.exec(s.slice(start, start + 200));
        if (w) return this.bareWord(), true;
      }
      return false;
    }
    const raw = m[0];
    const after = s[start + raw.length] ?? '';
    // `123abc`, `2024-01-02`, `1.2.3` — text that merely starts with digits
    if (after && /[\w$.:\-/]/.test(after)) return this.bareWord(), true;
    this.i += raw.length;
    let out = raw;
    let msg: string | null = null;
    const sign = out[0] === '-' ? '-' : '';
    if (out[0] === '+') {
      out = out.slice(1);
      msg = `Removed '+' from ${raw}`;
    }
    const body = out.replace(/^-/, '');
    if (/^(Infinity|NaN)$/.test(body)) {
      out = 'null';
      msg = `Replaced ${raw} with null (JSON has no ${body})`;
    } else if (/^0[xX]/.test(body)) {
      const n = parseInt(body.slice(2), 16);
      out = Number.isSafeInteger(n) ? sign + String(n) : JSON.stringify(raw);
      msg = `Converted the hex number ${raw} to ${out}`;
    } else if (/^0\d/.test(body) && !/[.eE]/.test(body)) {
      out = JSON.stringify(raw);
      msg = `Quoted ${raw} as a string to keep its leading zeros`;
    } else {
      let fixed = body;
      if (fixed.startsWith('.')) fixed = '0' + fixed;
      fixed = fixed.replace(/\.(?=$|[eE])/, '');
      if (/^0\d/.test(fixed)) fixed = fixed.replace(/^0+(?=\d)/, '');
      if (fixed !== body) {
        out = sign + fixed;
        msg = `Rewrote the number ${raw} as ${out}`;
      }
    }
    if (msg) this.fix(start, msg);
    this.emit(out);
    return true;
  }

  private word() {
    const s = this.s;
    const start = this.i;
    let k = start;
    while (k < s.length && isIdentChar(s[k])) k++;
    const w = s.slice(start, k);
    const literals: Record<string, string> = { true: 'true', false: 'false', null: 'null', True: 'true', False: 'false', None: 'null', TRUE: 'true', FALSE: 'false', NULL: 'null', Null: 'null', undefined: 'null', NaN: 'null', Infinity: 'null' };
    const next = s[k] ?? '';
    if (w in literals && !/[^\s,}\]:/]/.test(next || ' ')) {
      this.i = k;
      if (literals[w] !== w) this.fix(start, `Replaced ${w} with ${literals[w]}`);
      this.emit(literals[w]);
      return;
    }
    // JSONP / function wrapper: `callback({...})`, `ObjectId("…")`, `new Date(…)`
    if (next === '(') {
      const inner = this.peekIndex(k + 1);
      if (s[inner] === '{' || s[inner] === '[' || s[inner] in OPEN_QUOTES || isNumberStart(s[inner] ?? '')) {
        this.fix(start, `Removed the ${w}( ) wrapper`);
        this.i = inner;
        if (!this.value()) this.emit('null');
        this.ws();
        if (this.c === ')') this.i++;
        if (this.stack.length === 0) {
          this.ws();
          if (this.c === ';') this.i++;
        }
        return;
      }
    }
    this.bareWord();
  }

  /** Unquoted text used as a value: quote everything up to the next separator on the same line. */
  private bareWord() {
    const s = this.s;
    const start = this.i;
    let k = start;
    while (k < s.length && s[k] !== '\n' && s[k] !== '\r' && s[k] !== ',' && s[k] !== '}' && s[k] !== ']') {
      if (s[k] === '/' && (s[k + 1] === '/' || s[k + 1] === '*')) break;
      k++;
    }
    let text = s.slice(start, k);
    const trimmed = text.replace(/\s+$/, '');
    k -= text.length - trimmed.length;
    text = trimmed;
    if (!text) {
      text = s[start];
      k = start + 1;
    }
    this.i = k;
    this.emit(JSON.stringify(text));
    this.fix(start, `Added quotes around ${text.length > 40 ? text.slice(0, 37) + '…' : text}`);
  }

  get result(): string {
    return this.out.join('');
  }
}

export function repairJson(input: string, opts: RepairOptions = {}): RepairResult {
  if (!input.trim()) return { ok: false, text: input, fixes: [], error: 'The input is empty.' };
  const r = new Repairer(input, opts);
  let text: string;
  try {
    text = r.run();
  } catch (e) {
    return { ok: false, text: input, fixes: r.fixes, error: e instanceof Error ? e.message : String(e) };
  }
  // The result must be strict JSON (with comments: strict JSON once they are removed).
  const check = opts.keepComments ? new Repairer(text, {}).run() : text;
  try {
    JSON.parse(check);
  } catch (e) {
    return { ok: false, text, fixes: r.fixes, error: e instanceof Error ? e.message : String(e) };
  }
  return { ok: true, text, fixes: r.fixes };
}

export interface FixGroup {
  message: string;
  count: number;
  /** Distinct 1-based lines, in order of appearance. */
  lines: number[];
}

/** Group identical fixes, keeping the order in which they first occur. */
export function groupFixes(fixes: RepairFix[]): FixGroup[] {
  const groups = new Map<string, FixGroup>();
  for (const f of fixes) {
    const g = groups.get(f.message);
    if (g) {
      g.count++;
      if (!g.lines.includes(f.line)) g.lines.push(f.line);
    } else groups.set(f.message, { message: f.message, count: 1, lines: [f.line] });
  }
  return [...groups.values()];
}

/** Compact one-line summaries: "Added a missing ',' (×3) — lines 4, 9, 12". */
export function summarizeFixes(fixes: RepairFix[], maxLines = 5): string[] {
  return groupFixes(fixes).map(({ message, count, lines }) => {
    const where = lines.length > maxLines ? `lines ${lines.slice(0, maxLines).join(', ')}…` : lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.join(', ')}`;
    return `${message}${count > 1 ? ` (×${count})` : ''} — ${where}`;
  });
}

const IMPERATIVE: Record<string, string> = { Added: 'Add', Removed: 'Remove', Escaped: 'Escape', Replaced: 'Replace', Converted: 'Convert', Closed: 'Close', Quoted: 'Quote', Rewrote: 'Rewrite', Wrapped: 'Wrap', Kept: 'Keep' };

/** "Added a missing ','" → "Add a missing ','" (for previews of what a repair will do). */
export function asPlannedFix(message: string): string {
  return message.replace(/^(\w+)/, (w) => IMPERATIVE[w] ?? w);
}
