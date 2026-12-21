import { describe, expect, it } from 'vitest';
import { repairJson, summarizeFixes } from '../src/parsers/json/repair';

function fixed(input: string, opts?: Parameters<typeof repairJson>[1]) {
  const r = repairJson(input, opts);
  expect(r.ok, r.error).toBe(true);
  return r;
}
const parse = (input: string) => JSON.parse(fixed(input).text);

describe('JSON auto-fix', () => {
  it('repairs a missing value and a raw line break inside a string (e-sign payload)', () => {
    const input =
      '{"reference_id":"1-2-3","self_signer":"false","document_info":{"custom":,"signature_type":"digital","docket_title":"42","docket_description":"Esign on digital agreement   \n"},"final_copy_recipients":"","signer_info":[{"signer_ref_id":"Signer1","signer_name":"A B"}]}';
    const r = fixed(input);
    const data = JSON.parse(r.text);
    expect(data.document_info.custom).toBeNull();
    expect(data.document_info.signature_type).toBe('digital');
    expect(data.document_info.docket_description).toBe('Esign on digital agreement   \n');
    expect(data.signer_info[0].signer_name).toBe('A B');
    expect(r.fixes.map((f) => f.message)).toEqual(['Added null for the missing value of "custom"', 'Escaped a line break inside a string']);
  });

  it('counts a Windows line break inside a string as one fix', () => {
    const r = fixed('{"a": "x\r\n"}');
    expect(JSON.parse(r.text).a).toBe('x\r\n');
    expect(r.fixes.length).toBe(1);
  });

  it('leaves valid JSON untouched', () => {
    const input = '{\n  "a": [1, 2.5, -3e2, true, null, "x\\ny"]\n}';
    const r = fixed(input);
    expect(r.text).toBe(input);
    expect(r.fixes).toEqual([]);
  });

  it('removes trailing commas and keeps the layout', () => {
    const r = fixed('{\n  "a": 1,\n  "b": [1, 2,],\n}');
    expect(r.text).toBe('{\n  "a": 1,\n  "b": [1, 2]\n}');
  });

  it('adds missing commas between members and items', () => {
    expect(parse('{\n  "a": 1\n  "b": 2\n}')).toEqual({ a: 1, b: 2 });
    expect(parse('["a" "b" 3 {"c":1} [4]]')).toEqual(['a', 'b', 3, { c: 1 }, [4]]);
  });

  it('adds missing colons and missing values', () => {
    expect(parse('{"a" 1, "b": , "c":}')).toEqual({ a: 1, b: null, c: null });
  });

  it('closes unterminated strings, objects and arrays', () => {
    expect(parse('{"a": [1, 2, {"b": "text')).toEqual({ a: [1, 2, { b: 'text' }] });
    expect(parse('{"a": "abc\n  "b": 1}')).toEqual({ a: 'abc', b: 1 });
  });

  it('fixes mismatched and extra closing brackets', () => {
    expect(parse('[{"a": 1]')).toEqual([{ a: 1 }]);
    expect(parse('{"a": [1, 2}')).toEqual({ a: [1, 2] });
    expect(parse('{"a": 1}}')).toEqual({ a: 1 });
  });

  it('converts JavaScript / JSON5 syntax', () => {
    const r = fixed("{name: 'Krish', 'age': 25, hex: 0x1F, half: .5, plus: +1, dot: 5., nothing: undefined, n: NaN, // note\n /* block */ list: [`x`,]}");
    expect(JSON.parse(r.text)).toEqual({ name: 'Krish', age: 25, hex: 31, half: 0.5, plus: 1, dot: 5, nothing: null, n: null, list: ['x'] });
  });

  it('converts Python literals', () => {
    expect(parse("{'ok': True, 'bad': False, 'none': None}")).toEqual({ ok: true, bad: false, none: null });
  });

  it('escapes unescaped inner quotes, tabs and lone backslashes', () => {
    expect(parse('{"msg": "He said "hi" to me", "path": "C:\\dir\\xyz", "t": "a\tb"}')).toEqual({ msg: 'He said "hi" to me', path: 'C:\\dir\\xyz', t: 'a\tb' });
    expect(parse("{'s': 'it's fine'}")).toEqual({ s: "it's fine" });
  });

  it('replaces curly quotes', () => {
    expect(parse('{\u201Ca\u201D: \u201Cb\u201D}')).toEqual({ a: 'b' });
  });

  it('quotes bare-word values and keeps leading zeros', () => {
    expect(parse('{"city": Jaipur, "pin": 007, "date": 2024-01-02, "v": 1.2.3}')).toEqual({ city: 'Jaipur', pin: '007', date: '2024-01-02', v: '1.2.3' });
  });

  it('strips Markdown fences and JSONP wrappers', () => {
    expect(parse('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parse('callback({"a": [1]});')).toEqual({ a: [1] });
  });

  it('wraps several top-level values (NDJSON) in an array', () => {
    expect(parse('{"a":1}\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('keeps comments when asked (JSONC)', () => {
    const r = fixed('{\n  // keep me\n  "a": 1,\n}', { keepComments: true });
    expect(r.text).toBe('{\n  // keep me\n  "a": 1\n}');
  });

  it('reports line numbers and summarizes repeated fixes', () => {
    const r = fixed('[\n1,\n2,,\n3,,\n]');
    expect(summarizeFixes(r.fixes)).toEqual(["Removed an extra ',' (×2) — lines 3, 4", 'Removed a trailing comma — line 4']);
  });

  it('fails cleanly on input with no JSON value', () => {
    expect(repairJson('   ').ok).toBe(false);
    expect(repairJson('}}}').ok).toBe(false);
  });

  it('never hangs or throws on random input', () => {
    const chars = '{}[]",:\'`\\/*#\n tfnu0123456789.-+eExabc';
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let n = 0; n < 2000; n++) {
      let s = '';
      const len = Math.floor(rand() * 40);
      for (let k = 0; k < len; k++) s += chars[Math.floor(rand() * chars.length)];
      const r = repairJson(s);
      if (r.ok) expect(() => JSON.parse(r.text)).not.toThrow();
    }
  });
});
