// حسابات الفلوس بـdecimal زي C# بالظبط (مش float): تقريب لرقمين، والنص من غير أصفار زيادة.
import Decimal from "decimal.js";

export { Decimal };
export type Num = Decimal;

export const D = (v: Decimal.Value): Decimal => new Decimal(v);
export const ZERO = new Decimal(0);

/** زي Dec.R2: تقريب لرقمين عشريين، والنص بيقف عند النص (MidpointRounding.AwayFromZero). */
export function r2(v: Decimal.Value): Decimal {
  return new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** زي R2 ثم ToString: دايماً بخانتين ("285.00"). */
export function fixed2(v: Decimal.Value): string { return r2(v).toFixed(2); }

/** زي Dec.Strip ثم ToString(InvariantCulture): 3.000 → "3"، 14.0 → "14". */
export function strip(v: Decimal.Value): string { return new Decimal(v).toFixed(); }

export function sum(values: Iterable<Decimal>): Decimal {
  let t = ZERO;
  for (const v of values) t = t.plus(v);
  return t;
}

/** بيقبل أرقام عربي أو إنجليزي، والفاصلة العشرية نقطة أو ٫ أو ,. null لو مش رقم. */
export function parseNumber(text: string | null | undefined): Decimal | null {
  const t = [...(text ?? "").trim()].map(c => {
    const code = c.charCodeAt(0);
    if (code >= 0x660 && code <= 0x669) return String(code - 0x660);
    if (code >= 0x6f0 && code <= 0x6f9) return String(code - 0x6f0);
    return c === "٫" || c === "," ? "." : c;
  }).join("");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  return new Decimal(t);
}

/** عرض المبلغ: 1,234.50 */
export function show(v: Decimal.Value): string {
  const [i, f] = r2(v).toFixed(2).split(".");
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + f;
}
