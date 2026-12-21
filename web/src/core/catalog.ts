// الأصناف والإعدادات. نسخة من Catalog.cs و AppSettings.cs.
import { Defaults, type LineInput, type SellerProfile, type TaxRule } from "./model";
import { D, Decimal } from "./money";
import { hasOnlyLatinDigits, isUuid } from "./eta";

/** صنف بكوده المسجل عند المصلحة (GS1 أو EGS). السعر قبل الضريبة، نص عشان يفضل decimal. */
export interface CatalogItem {
  id: string;
  name: string;
  itemType: string;
  itemCode: string;
  internalCode: string;
  unitType: string;
  unitPrice: string;
  taxes: TaxRule[];
  /** أسماء تانية للصنف بتتقال بالصوت، مفصولة بفاصلة. */
  voiceAliases: string;
  /** أكواد الصنف عند الموردين، بالشكل TYPE:CODE ومفصولة بفاصلة. */
  supplierCodes: string;
  /** آخر سعر شراء للوحدة قبل الضريبة. */
  lastCost: string;
  lastCostDate: string;
  /** صنف عليه قيد صرف (زي أدوية الجدول): الإيصال اللي فيه ما بيتبعتش للمصلحة لوحده، لازم البائع يوافق. */
  restricted?: boolean;
}

export function newItemId(): string { return crypto.randomUUID().replace(/-/g, "").slice(0, 8); }

export function newItem(p: Partial<CatalogItem> = {}): CatalogItem {
  return {
    id: newItemId(), name: "", itemType: "EGS", itemCode: "", internalCode: "", unitType: Defaults.unitEach,
    unitPrice: "0", taxes: [Defaults.vat14], voiceAliases: "", supplierCodes: "", lastCost: "0", lastCostDate: "",
    ...p,
  };
}

export function supplierCodeList(i: Pick<CatalogItem, "supplierCodes">): string[] {
  return i.supplierCodes.split(",").map(s => s.trim()).filter(Boolean);
}

const egsPattern = /^EG-[0-9]+-.+$/;

/** الحاجات الناقصة أو الغلط في الصنف، فاضية لو تمام. */
export function itemProblems(i: CatalogItem, sellerRin?: string | null): string[] {
  const p: string[] = [];
  const code = i.itemCode.trim();
  if (!i.name.trim()) p.push("اسم الصنف فاضي");
  if (!code) p.push(`كود الصنف (${i.itemType}) فاضي`);
  if (i.itemType !== "GS1" && i.itemType !== "EGS") p.push("نوع الكود لازم يكون GS1 أو EGS");
  if (i.itemType === "EGS" && code) {
    const rin = sellerRin?.trim() ?? "";
    const prefix = rin ? `EG-${rin}-` : "EG-";
    const other = code.match(/^EG-(\d+)-/)?.[1];
    if (rin && other && other !== rin)
      p.push(`الكود ${code} كود EGS بتاع المورد (مسجل برقم التسجيل ${other})، مش كودك؛ اختار الكود المعتمد بتاعك للصنف ده`);
    else if (!code.startsWith(prefix) || code.length <= prefix.length || (!rin && !egsPattern.test(code)))
      p.push(`كود EGS لازم يكون بالشكل ${rin ? prefix : "EG-رقم التسجيل-"}كودك`);
  }
  if (i.itemType === "GS1" && code && !/^[0-9]+$/.test(code)) p.push("كود GS1 لازم يكون أرقام بس");
  if (!i.unitType.trim()) p.push("كود الوحدة فاضي");
  if (D(i.unitPrice || "0").lt(0)) p.push("السعر بالسالب");
  const seen = new Set<string>();
  for (const t of i.taxes) { if (seen.has(t.taxType)) p.push(`نوع الضريبة ${t.taxType} متكرر`); seen.add(t.taxType); }
  return p;
}

export function toLine(i: CatalogItem, quantity: Decimal.Value, discount: Decimal.Value = 0, sellerRin?: string | null,
  unitPriceOverride?: Decimal.Value | null): LineInput {
  const p = itemProblems(i, sellerRin);
  if (p.length > 0) throw new Error(`الصنف "${i.name.trim() || i.id}": ` + p.join("، "));
  return {
    description: i.name,
    internalCode: i.internalCode.trim() ? i.internalCode : i.id,
    itemType: i.itemType,
    itemCode: i.itemCode.trim(),
    unitType: i.unitType,
    quantity: D(quantity),
    unitPrice: D(unitPriceOverride ?? i.unitPrice),
    discountAmount: D(discount),
    taxes: i.taxes,
  };
}

// ---------- الإعدادات ----------

/** إعدادات النشاط. مفيش فيها أي باسورد أو secret. */
export interface AppSettings {
  rin: string;
  companyTradeName: string;
  branchCode: string;
  activityCode: string;
  deviceSerialNumber: string;
  governate: string;
  regionCity: string;
  street: string;
  buildingNumber: string;
  postalCode: string;
  additionalInformation: string;
  receiptPrefix: string;
  nextReceiptNumber: number;
  /** UUID آخر إيصال طلع من تطبيق المصلحة؛ أول إيصال هنا بيتربط بيه. */
  firstPreviousUuid: string;
  /** كل إيصال previousUUID بتاعه = UUID اللي قبله. */
  chainPreviousUuid: boolean;
  codeSyncEveryDays: number;
  lastCodeSyncUtc: string;
  lastReceivedSyncUtc: string;
  portalUrl: string;
  /** المخزون بيبدأ من اليوم ده (YYYY-MM-DD بتوقيت القاهرة): فواتير الشراء والمرتجعات والإيصالات اللي قبله ما بتتحسبش في المخزون. */
  stockStartDate: string;
  /** الإيصالات بتتبعت للمصلحة لوحدها (ما عدا اللي فيها صنف عليه قيد صرف). */
  autoSubmit: boolean;
  /** الأصناف اللي مالهاش كود مسموحلك بيه: طلب الكود بيتعمل لوحده (استخدام GS1، أو استخدام كود EGS بتاع المورد). */
  autoRequestCodes: boolean;
  /** كود GPC (مستوى 4، 8 أرقام) لطلبات أكواد EGS الجديدة اللي بتتعمل لوحدها. */
  defaultGpc: string;
}

export function defaultSettings(): AppSettings {
  return {
    rin: "", companyTradeName: "", branchCode: "0", activityCode: "", deviceSerialNumber: "",
    governate: "", regionCity: "", street: "", buildingNumber: "", postalCode: "", additionalInformation: "",
    receiptPrefix: "D-", nextReceiptNumber: 1, firstPreviousUuid: "", chainPreviousUuid: true,
    codeSyncEveryDays: 7, lastCodeSyncUtc: "", lastReceivedSyncUtc: "", portalUrl: "https://invoicing.eta.gov.eg",
    // اليوم اللي حمزة اختاره كبداية المخزون
    stockStartDate: "2026-12-20", autoSubmit: true, autoRequestCodes: true,
    // كود GPC للأدوية اللي حمزة اختاره
    defaultGpc: "10005845",
  };
}

export function toSeller(s: AppSettings): SellerProfile {
  return {
    rin: s.rin.trim(), companyTradeName: s.companyTradeName.trim(), branchCode: s.branchCode.trim(),
    activityCode: s.activityCode.trim(), deviceSerialNumber: s.deviceSerialNumber.trim(),
    address: {
      governate: s.governate.trim(), regionCity: s.regionCity.trim(), street: s.street.trim(),
      buildingNumber: s.buildingNumber.trim(), postalCode: s.postalCode.trim(), additionalInformation: s.additionalInformation,
    },
  };
}

/** اللي ناقص قبل ما ينفع نصدر إيصال. */
export function settingsProblems(s: AppSettings): string[] {
  const p: string[] = [];
  const need = (v: string, name: string) => { if (!v.trim()) p.push(`${name} فاضي`); };
  need(s.rin, "رقم التسجيل الضريبي (RIN)");
  need(s.companyTradeName, "الاسم التجاري");
  need(s.branchCode, "كود الفرع");
  need(s.activityCode, "كود النشاط");
  need(s.deviceSerialNumber, "سيريال الجهاز");
  need(s.governate, "المحافظة");
  need(s.regionCity, "المدينة/المنطقة");
  need(s.street, "الشارع");
  need(s.buildingNumber, "رقم المبنى");
  need(s.receiptPrefix, "بادئة رقم الإيصال");
  if (s.nextReceiptNumber < 1) p.push("رقم الإيصال الجاي لازم يكون 1 أو أكتر");
  const prev = s.firstPreviousUuid.trim();
  if (prev && !isUuid(prev)) p.push("UUID آخر إيصال لازم يكون 64 حرف (0-9 و a-f)");
  for (const [v, name] of [[s.rin, "RIN"], [s.branchCode, "كود الفرع"], [s.activityCode, "كود النشاط"], [s.deviceSerialNumber, "السيريال"]] as const)
    if (!hasOnlyLatinDigits(v)) p.push(`${name} فيه أرقام عربي، اكتبه بأرقام إنجليزي`);
  return p;
}

// ---------- دمج الأصناف المتكررة ----------

export interface DedupeResult {
  /** الصنف اللي هيفضل لكل كود، بعد ما اتجمع فيه أحسن بيانات من نسخه. */
  keep: CatalogItem[];
  /** الأصناف الزيادة اللي هتتمسح. */
  remove: string[];
  /** أكواد نسخها كان ليها أسعار بيع مختلفة (اتاخد سعر الصنف اللي فضل). */
  priceConflicts: { code: string; prices: string[]; kept: string }[];
}

const listOf = (s: string) => s.split(",").map(x => x.trim()).filter(Boolean);

/**
 * بيجمّع الأصناف اللي ليها نفس نوع الكود والكود. اللي بيفضل: اللي ليه سعر بيع، وبعدين اللي عليه ضرايب، وبعدين الأقدم.
 * الاسم والكود الداخلي والسعر والضرايب لو ناقصين بيتاخدوا من النسخ التانية؛ الأسماء الصوتية وأكواد الموردين بتتجمع؛
 * وآخر سعر شراء بياخد الأحدث. الأصناف من غير كود ما بتتلمسش.
 */
export function dedupeItems(items: readonly CatalogItem[]): DedupeResult {
  const groups = new Map<string, CatalogItem[]>();
  for (const it of items) {
    if (!it.itemCode.trim()) continue;
    const k = `${it.itemType.trim().toUpperCase()}:${it.itemCode.trim()}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  const keep: CatalogItem[] = [], remove: string[] = [], priceConflicts: DedupeResult["priceConflicts"] = [];
  const priced = (i: CatalogItem) => D(i.unitPrice || "0").gt(0);
  for (const [code, group] of groups) {
    if (group.length < 2) continue;
    // ترتيب ثابت: اللي ليه سعر، اللي عليه ضرايب، وبعدين ترتيبه الأصلي (الأقدم)
    const order = group.map((it, n) => ({ it, n })).sort((a, b) =>
      Number(priced(b.it)) - Number(priced(a.it)) || Number(b.it.taxes.length > 0) - Number(a.it.taxes.length > 0) || a.n - b.n);
    const base = order[0].it;
    const others = order.slice(1).map(x => x.it);
    const merged = combineItems(base, others);
    const prices = [...new Set(group.filter(priced).map(g => D(g.unitPrice).toFixed()))];
    if (prices.length > 1) priceConflicts.push({ code, prices, kept: D(merged.unitPrice).toFixed() });
    keep.push(merged);
    remove.push(...others.map(o => o.id));
  }
  return { keep, remove, priceConflicts };
}

/**
 * بيجمع بيانات أصناف تانية في صنف واحد (الكود والنوع بتوع base ما بيتغيروش): الاسم والكود الداخلي والسعر والضرايب
 * لو ناقصين، الأسماء الصوتية وأكواد الموردين بتتجمع، وآخر سعر شراء بياخد الأحدث.
 * aliasNames: أسماء الأصناف التانية بتتضاف أسماء صوتية (عشان الاسم اللي بتعرفه من فاتورة المورد يفضل يتلاقي).
 */
export function combineItems(base: CatalogItem, others: readonly CatalogItem[], aliasNames = false): CatalogItem {
  const priced = (i: CatalogItem) => D(i.unitPrice || "0").gt(0);
  const group = [base, ...others];
  const merged: CatalogItem = { ...base, taxes: [...base.taxes] };
  if (!merged.name.trim()) merged.name = others.find(o => o.name.trim())?.name ?? merged.name;
  if (!merged.internalCode.trim()) merged.internalCode = others.find(o => o.internalCode.trim())?.internalCode ?? merged.internalCode;
  if (!priced(merged)) {
    const p = others.find(priced);
    if (p) { merged.unitPrice = p.unitPrice; if (merged.taxes.length === 0) merged.taxes = [...p.taxes]; }
  }
  if (merged.taxes.length === 0) merged.taxes = [...(others.find(o => o.taxes.length > 0)?.taxes ?? [])];
  const aliases = group.flatMap(g => g.voiceAliases.split(/[,،]/).map(x => x.trim()).filter(Boolean));
  if (aliasNames) aliases.push(...others.map(o => o.name.trim()).filter(n => n && n !== merged.name.trim()));
  merged.voiceAliases = [...new Set(aliases)].join("، ");
  merged.supplierCodes = [...new Set(group.flatMap(g => listOf(g.supplierCodes)))].join(",");
  const latest = [...group].filter(g => D(g.lastCost || "0").gt(0)).sort((a, b) => (b.lastCostDate || "").localeCompare(a.lastCostDate || ""))[0];
  if (latest) { merged.lastCost = latest.lastCost; merged.lastCostDate = latest.lastCostDate; }
  return merged;
}

// ===================== أكواد الموردين وأكواد البائع =====================

const isBarcode = (s: string) => /^\d{8,14}$/.test(s.trim());

/** الجزء بعد EG-رقم التسجيل- في كود EGS. */
export function egsTail(code: string): string | null {
  return code.trim().match(/^EG-\d+-(.+)$/)?.[1] ?? null;
}

/** الكود ده ينفع البائع ده يبيع بيه؟ GS1 (أرقام) أو EGS ببادئة رقم تسجيله. */
export function isOwnCode(type: string, code: string, rin: string): boolean {
  const c = code.trim();
  if (!c) return false;
  if (type === "GS1") return /^\d+$/.test(c);
  return type === "EGS" && !!rin && c.startsWith(`EG-${rin}-`) && c.length > `EG-${rin}-`.length;
}

/**
 * الكود اللي البائع يبيع بيه بدل كود المورد:
 *  - باركود (8–14 رقم) في الكود أو آخر كود EGS أو الكود الداخلي → GS1 بالباركود ده.
 *  - كود EGS بتاع المورد → نفس الآخر ببادئة البائع، بس لو الكود ده موجود فعلاً في أصنافه (اتجاب من أكواده المعتمدة).
 * بيرجع الصنف لو موجود. null لو مفيش كود معروف (لازم البائع يختار).
 */
export function ownCodeFor(type: string, code: string, internalCode: string, rin: string, items: readonly CatalogItem[]):
  { type: "GS1" | "EGS"; code: string; item?: CatalogItem } | null {
  const c = code.trim();
  const find = (t: string, k: string) => items.find(i => i.itemType === t && i.itemCode.trim() === k);
  if (isOwnCode(type, c, rin)) return { type: type as "GS1" | "EGS", code: c, item: find(type, c) };
  const tail = egsTail(c);
  if (tail && rin) {
    const mine = find("EGS", `EG-${rin}-${tail}`);
    if (mine) return { type: "EGS", code: mine.itemCode.trim(), item: mine };
  }
  for (const b of [c, tail ?? "", internalCode.trim()]) {
    if (isBarcode(b)) return { type: "GS1", code: b.replace(/^0+(?=\d{8})/, ""), item: find("GS1", b) ?? find("GS1", b.replace(/^0+(?=\d{8})/, "")) };
  }
  return null;
}

export interface CodeFix {
  /** أصناف بكود مورد اتدمجت في صنف بكود البائع (الأول هيتمسح). */
  merged: { from: CatalogItem; into: CatalogItem }[];
  /** أصناف اتغير كودها لكود البائع (باركود)، أو اتشال منها كود المورد ومحتاجة كود. */
  changed: CatalogItem[];
  /** الأصناف اللي لسه محتاجة كود (اتشال منها كود المورد). */
  needCode: CatalogItem[];
}

/**
 * بيصلّح الأصناف اللي كودها كود EGS بتاع مورد (مش بادئة البائع): بتتدمج في صنف البائع لو اتلاقى،
 * أو تتحول GS1 لو فيه باركود، أو كود المورد يتنقل لأكواد الموردين والكود يفضى عشان البائع يختار.
 * أكواد الموردين بتفضل مربوطة بالصنف، فالمشتريات والمخزون ما بيتأثروش. من غير رقم تسجيل ما بيعملش حاجة.
 * usable: أكواد EGS بتاعة موردين اتوافق على استخدامها لك: بتفضل زي ما هي.
 */
export function fixForeignCodes(items: CatalogItem[], rin: string, usable: ReadonlySet<string> = new Set()): CodeFix {
  const fix: CodeFix = { merged: [], changed: [], needCode: [] };
  if (!rin.trim()) return fix;
  for (const it of [...items]) {
    if (it.itemType !== "EGS" || !it.itemCode.trim() || isOwnCode(it.itemType, it.itemCode, rin) || usable.has(it.itemCode.trim())) continue;
    const key = `${it.itemType.trim().toUpperCase()}:${it.itemCode.trim()}`;
    const withKey = (i: CatalogItem) => ({ ...i, supplierCodes: [...new Set([...listOf(i.supplierCodes), key])].join(",") });
    const own = ownCodeFor(it.itemType, it.itemCode, it.internalCode, rin, items.filter(i => i.id !== it.id));
    if (own?.item) {
      const into = combineItems(own.item, [withKey(it)], true);
      items.splice(items.indexOf(own.item), 1, into);
      items.splice(items.indexOf(it), 1);
      fix.merged.push({ from: it, into });
      fix.changed = fix.changed.filter(c => c.id !== into.id);
      continue;
    }
    const next = own ? { ...withKey(it), itemType: own.type, itemCode: own.code } : { ...withKey(it), itemCode: "" };
    items.splice(items.indexOf(it), 1, next);
    fix.changed.push(next);
    if (!own) fix.needCode.push(next);
  }
  // دمجتين في نفس الصنف: آخر نسخة هي اللي فيها الكل
  fix.merged = fix.merged.map(m => ({ ...m, into: items.find(i => i.id === m.into.id) ?? m.into }));
  return fix;
}
