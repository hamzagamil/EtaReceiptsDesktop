// نموذج JSON مرتب: منه بيطلع الـJSON اللي بيتبعت للمصلحة، ومنه بيطلع النص اللي بيتحسب منه الـUUID.
// الأرقام بتتخزن كنص جاهز (raw) عشان 1.50 تفضل 1.50 في الاتنين. نسخة طبق الأصل من Json.cs.
import Decimal from "decimal.js";

export type JValue = JStr | JNum | JBool | JNull | JArr | JObj;

export class JStr { readonly kind = "str" as const; constructor(readonly value: string) {} }
export class JNum {
  readonly kind = "num" as const;
  constructor(readonly raw: string) {}
  /** زي decimal.ToString(InvariantCulture) لرقم متقرّب. */
  static of(d: Decimal.Value): JNum { return new JNum(new Decimal(d).toFixed()); }
}
export class JBool { readonly kind = "bool" as const; constructor(readonly value: boolean) {} }
export class JNull { readonly kind = "null" as const; static readonly instance = new JNull(); private constructor() {} }
export class JArr { readonly kind = "arr" as const; readonly items: JValue[]; constructor(items: Iterable<JValue>) { this.items = [...items]; } }

export class JObj {
  readonly kind = "obj" as const;
  private readonly _fields: [string, JValue][] = [];
  get fields(): readonly (readonly [string, JValue])[] { return this._fields; }

  get(key: string): JValue | undefined { return this._fields.find(f => f[0] === key)?.[1]; }
  set(key: string, value: JValue): this {
    const i = this._fields.findIndex(f => f[0] === key);
    if (i >= 0) this._fields[i] = [key, value]; else this._fields.push([key, value]);
    return this;
  }
  /** الحقل من غير حساسية لحالة الحروف (ردود البوابة مش ثابتة). */
  getCi(key: string): JValue | undefined {
    const k = key.toLowerCase();
    return this._fields.find(f => f[0].toLowerCase() === k)?.[1];
  }
  str(key: string): string { const v = this.get(key); return v instanceof JStr ? v.value : ""; }

  deepCopy(): JObj {
    const o = new JObj();
    for (const [k, v] of this._fields) o.set(k, copy(v));
    return o;
  }
}

function copy(v: JValue): JValue {
  if (v instanceof JObj) return v.deepCopy();
  if (v instanceof JArr) return new JArr(v.items.map(copy));
  return v;
}

export const J = {
  obj(...pairs: [string, JValue][]): JObj { const o = new JObj(); for (const [k, v] of pairs) o.set(k, v); return o; },
  s(v: string | null | undefined): JStr { return new JStr(v ?? ""); },
  n(v: Decimal.Value): JNum { return JNum.of(v); },
  a(items: Iterable<JValue>): JArr { return new JArr(items); },
};

// ---------- الكتابة ----------

export function writeJson(v: JValue): string {
  const out: string[] = [];
  write(v, out);
  return out.join("");
}

function write(v: JValue, out: string[]): void {
  if (v instanceof JStr) out.push(quote(v.value));
  else if (v instanceof JNum) out.push(v.raw);
  else if (v instanceof JBool) out.push(v.value ? "true" : "false");
  else if (v instanceof JNull) out.push("null");
  else if (v instanceof JArr) {
    out.push("[");
    v.items.forEach((x, i) => { if (i > 0) out.push(","); write(x, out); });
    out.push("]");
  } else {
    out.push("{");
    v.fields.forEach(([k, x], i) => { if (i > 0) out.push(","); out.push(quote(k), ":"); write(x, out); });
    out.push("}");
  }
}

/** نفس escape بتاع JsonWriter.Quote في C#: " \ \n \r \t، وأي حرف تحت المسافة \u00xx، والباقي زي ما هو. */
export function quote(s: string): string {
  let r = '"';
  for (const c of s) {
    switch (c) {
      case '"': r += '\\"'; break;
      case "\\": r += "\\\\"; break;
      case "\n": r += "\\n"; break;
      case "\r": r += "\\r"; break;
      case "\t": r += "\\t"; break;
      default:
        r += c < " " ? "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0") : c;
    }
  }
  return r + '"';
}

// ---------- القراءة (بتحافظ على نص الأرقام) ----------

export function parseJson(text: string): JValue {
  const p = new Parser(text);
  const v = p.value();
  p.ws();
  if (p.i !== text.length) throw new SyntaxError(`JSON فيه حروف زيادة عند ${p.i}`);
  return v;
}

class Parser {
  i = 0;
  constructor(private readonly s: string) {}

  ws(): void { while (this.i < this.s.length && /\s/.test(this.s[this.i])) this.i++; }

  value(): JValue {
    this.ws();
    if (this.i >= this.s.length) throw new SyntaxError("JSON ناقص");
    const c = this.s[this.i];
    switch (c) {
      case "{": return this.obj();
      case "[": return this.arr();
      case '"': return new JStr(this.str());
      case "t": this.expect("true"); return new JBool(true);
      case "f": this.expect("false"); return new JBool(false);
      case "n": this.expect("null"); return JNull.instance;
      default:
        if (c === "-" || (c >= "0" && c <= "9")) return this.num();
        throw new SyntaxError(`حرف غير متوقع '${c}' عند ${this.i}`);
    }
  }

  private expect(w: string): void {
    if (this.s.substr(this.i, w.length) !== w) throw new SyntaxError(`متوقع ${w} عند ${this.i}`);
    this.i += w.length;
  }

  private obj(): JObj {
    this.i++; const o = new JObj(); this.ws();
    if (this.s[this.i] === "}") { this.i++; return o; }
    for (;;) {
      this.ws(); const k = this.str(); this.ws();
      if (this.s[this.i] !== ":") throw new SyntaxError(`متوقع : عند ${this.i}`);
      this.i++;
      o.set(k, this.value()); this.ws();
      if (this.s[this.i] === ",") { this.i++; continue; }
      if (this.s[this.i] === "}") { this.i++; return o; }
      throw new SyntaxError(`متوقع , أو } عند ${this.i}`);
    }
  }

  private arr(): JArr {
    this.i++; const items: JValue[] = []; this.ws();
    if (this.s[this.i] === "]") { this.i++; return new JArr(items); }
    for (;;) {
      items.push(this.value()); this.ws();
      if (this.s[this.i] === ",") { this.i++; continue; }
      if (this.s[this.i] === "]") { this.i++; return new JArr(items); }
      throw new SyntaxError(`متوقع , أو ] عند ${this.i}`);
    }
  }

  private num(): JNum {
    const start = this.i;
    while (this.i < this.s.length && /[0-9+\-.eE]/.test(this.s[this.i])) this.i++;
    return new JNum(this.s.slice(start, this.i));
  }

  private str(): string {
    if (this.s[this.i] !== '"') throw new SyntaxError(`متوقع " عند ${this.i}`);
    this.i++;
    let r = "";
    for (;;) {
      const c = this.s[this.i++];
      if (c === undefined) throw new SyntaxError("نص مش مقفول");
      if (c === '"') return r;
      if (c !== "\\") { r += c; continue; }
      const e = this.s[this.i++];
      switch (e) {
        case '"': r += '"'; break;
        case "\\": r += "\\"; break;
        case "/": r += "/"; break;
        case "b": r += "\b"; break;
        case "f": r += "\f"; break;
        case "n": r += "\n"; break;
        case "r": r += "\r"; break;
        case "t": r += "\t"; break;
        case "u": r += String.fromCharCode(parseInt(this.s.substr(this.i, 4), 16)); this.i += 4; break;
        default: throw new SyntaxError(`escape غير معروف \\${e}`);
      }
    }
  }
}

// ---------- مساعدات قراءة ردود البوابة ----------

/** أول قيمة نصية/رقمية مش فاضية من الحقول دي (من غير حساسية لحالة الحروف). */
export function firstStr(o: JObj | undefined | null, ...keys: string[]): string {
  if (!o) return "";
  for (const k of keys) {
    const v = o.getCi(k);
    const t = v instanceof JStr ? v.value : v instanceof JNum ? v.raw : v instanceof JBool ? String(v.value) : "";
    if (t.trim().length > 0) return t.trim();
  }
  return "";
}

export function firstDec(o: JObj | undefined | null, ...keys: string[]): Decimal {
  if (!o) return new Decimal(0);
  for (const k of keys) {
    const v = o.getCi(k);
    const raw = v instanceof JNum ? v.raw : v instanceof JStr ? v.value : null;
    if (raw !== null) { try { return new Decimal(raw.trim()); } catch { /* مش رقم */ } }
  }
  return new Decimal(0);
}

export function firstInt(o: JObj | undefined | null, ...keys: string[]): number | null {
  if (!o) return null;
  for (const k of keys) {
    const v = o.getCi(k);
    if (v instanceof JNum && /^-?\d+$/.test(v.raw)) return parseInt(v.raw, 10);
  }
  return null;
}
