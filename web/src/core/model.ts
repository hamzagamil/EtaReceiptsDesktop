import type Decimal from "decimal.js";

export interface BranchAddress {
  governate: string;
  regionCity: string;
  street: string;
  buildingNumber: string;
  country?: string;
  postalCode?: string | null;
  floor?: string | null;
  room?: string | null;
  landmark?: string | null;
  additionalInformation?: string | null;
}

/** بيانات البائع (حسابك على منظومة الإيصال). */
export interface SellerProfile {
  rin: string;
  companyTradeName: string;
  branchCode: string;
  activityCode: string;
  deviceSerialNumber: string;
  address: BranchAddress;
  syndicateLicenseNumber?: string | null;
}

/** المشتري: P شخص طبيعي، B شركة مصرية، F أجنبي. */
export interface Buyer {
  type?: string;
  id?: string | null;
  name?: string | null;
  mobileNumber?: string | null;
  paymentNumber?: string | null;
}

/** ضريبة على سطر: مثلاً T1 / V009 / 14 = ضريبة القيمة المضافة 14٪. الرقم نص عشان يفضل decimal. */
export interface TaxRule { taxType: string; subType: string; rate: string; }

export interface LineInput {
  description: string;
  internalCode: string;
  itemType: string;
  itemCode: string;
  unitType: string;
  quantity: Decimal;
  unitPrice: Decimal;
  discountAmount: Decimal;
  taxes: readonly TaxRule[];
}

export interface TaxAmount { rule: TaxRule; amount: Decimal; }

export interface CalculatedLine {
  input: LineInput;
  totalSale: Decimal;
  netSale: Decimal;
  taxes: TaxAmount[];
  total: Decimal;
}

export interface CalculatedReceipt {
  lines: CalculatedLine[];
  totalSales: Decimal;
  totalCommercialDiscount: Decimal;
  netAmount: Decimal;
  taxTotals: [string, Decimal][];
  totalAmount: Decimal;
}

export interface ReceiptHeader {
  receiptNumber: string;
  dateTimeIssuedUtc: string;
  previousUuid: string;
  currency?: string;
  referenceOldUuid?: string | null;
}

export const PaymentMethods = { Cash: "C", Visa: "V" } as const;

export const Defaults = {
  /** ضريبة القيمة المضافة 14٪ على السلع العامة. */
  vat14: { taxType: "T1", subType: "V009", rate: "14" } as TaxRule,
  unitEach: "EA",
};

/** إيصال اتصدر. المستند (documentJson) ما بيتغيرش بعد الإصدار أبداً. */
export interface ReceiptRecord {
  uuid: string;
  previousUuid: string;
  receiptNumber: string;
  dateTimeIssuedUtc: string;
  totalAmount: string;
  lineCount: number;
  summary: string;
  documentJson: string;
  /** اسم ملف الـZIP اللي الإيصال اتحط فيه، أو فاضي. */
  exportedZip: string;
  exportedAtUtc: string;
}
