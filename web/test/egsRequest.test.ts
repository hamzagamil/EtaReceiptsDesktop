// طلب كود EGS: الجسم اللي بيتبعت، الاقتراح من الصنف، قراية الطلبات، وربط الصنف بعد الموافقة. من غير أي طلب حقيقي.
import { describe, expect, it } from "vitest";
import { newItem } from "../src/core/catalog";
import { applyApprovals, egsNumber, egsRequestBody, egsRequestProblems, etaError, nextEgsNumber, parseCodeRequests, parseGpc, suggestEgsRequest, usedEgsCodes, usedParents } from "../src/core/codes";

const RIN = "123456789";

describe("EGS request", () => {
  it("builds the body exactly as the SDK documents it", () => {
    const r = { itemCode: `EG-${RIN}-1929`, parentCode: "10000451", codeName: "Devarol S amp 200000 IU", codeNameAr: "ديفارول اس امبول", activeFrom: "2026-12-20", description: "", requestReason: "صنف جديد" };
    expect(egsRequestProblems(r, RIN)).toEqual([]);
    expect(egsRequestBody(r)).toEqual({ items: [{
      codeType: "EGS", parentCode: "10000451", itemCode: `EG-${RIN}-1929`, codeName: "Devarol S amp 200000 IU",
      codeNameAr: "ديفارول اس امبول", activeFrom: "2026-12-20T00:00:00Z", requestReason: "صنف جديد",
    }] });
  });
  it("lists what is missing or wrong", () => {
    const p = egsRequestProblems({ itemCode: "EG-100270670-1929", parentCode: "123", codeName: "ديفارول", codeNameAr: "", activeFrom: "x" }, RIN);
    expect(p).toHaveLength(5);
  });
  it("suggests a code from the item, never one already used", () => {
    const items = [newItem({ itemType: "EGS", itemCode: `EG-${RIN}-1929` }), newItem({ itemType: "EGS", itemCode: `EG-${RIN}-1005` })];
    const dev = newItem({ name: "DEVAROL S AMP. 200 K 1 2 ML", internalCode: "1929", voiceAliases: "ديفارول" });
    const s = suggestEgsRequest(dev, RIN, items, "2026-12-20");
    expect(s.itemCode).toBe(`EG-${RIN}-1930`);
    expect(s.codeName).toBe("DEVAROL S AMP. 200 K 1 2 ML");
    expect(s.codeNameAr).toBe("ديفارول");
    // الكود الداخلي للصنف مش بيتاخد: الرقم دايماً من التسلسل
    expect(suggestEgsRequest(newItem({ name: "تايمر", internalCode: "12155" }), RIN, items, "2026-12-20").itemCode).toBe(`EG-${RIN}-1930`);
    expect(suggestEgsRequest(dev, RIN, items, "2026-12-20", "", 2001).itemCode).toBe(`EG-${RIN}-2001`);
  });
});

describe("رقم داخلي ما بيتكررش", () => {
  it("بيقرا الرقم من كود رقم التسجيل بس", () => {
    expect(egsNumber(RIN, `EG-${RIN}-1930`)).toBe(1930);
    expect(egsNumber(RIN, `EG-${RIN}-A12`)).toBeNull();
    expect(egsNumber(RIN, "EG-999999999-5000")).toBeNull();
    expect(egsNumber("", `EG-${RIN}-1`)).toBeNull();
  });

  it("أكبر من كل الأكواد والطلبات (حتى المرفوضة) وآخر رقم اتحجز", () => {
    const items = [newItem({ itemType: "EGS", itemCode: `EG-${RIN}-1005` }), newItem({ itemType: "GS1", itemCode: "6221050010809" })];
    const requests = [{ itemCode: `EG-${RIN}-1010` }];
    expect(nextEgsNumber(RIN, usedEgsCodes([], []))).toBe(1001);
    expect(nextEgsNumber(RIN, usedEgsCodes(items, requests))).toBe(1011);
    expect(nextEgsNumber(RIN, usedEgsCodes(items, requests, [`EG-${RIN}-1200`]))).toBe(1201);   // طلب اترفض
    expect(nextEgsNumber(RIN, usedEgsCodes(items, requests), 1500)).toBe(1501);                  // اتحجز ولسه ما ظهرش
    expect(nextEgsNumber(RIN, ["EG-999999999-9000", `EG-${RIN}-X9`], 0)).toBe(1001);            // مورد تاني أو كود مش رقم
  });

  it("الطلب لازم يكون برقم", () => {
    const r = { itemCode: `EG-${RIN}-ABC`, parentCode: "10000451", codeName: "A", codeNameAr: "ا", activeFrom: "2026-12-20" };
    expect(egsRequestProblems(r, RIN)).toEqual(["الجزء بعد رقم التسجيل لازم يكون رقم داخلي (أرقام بس)"]);
    expect(egsRequestProblems({ ...r, itemCode: `EG-${RIN}-1931` }, RIN)).toEqual([]);
  });
});

describe("requests and approvals", () => {
  const json = JSON.stringify({ result: [
    { codeUsageRequestID: 58985, codeTypeName: "EGS", itemCode: `EG-${RIN}-1006`, codeName: "Devarol", parentItemCode: "10000451", parentLevelName: "GPC Level 4 Code - Brick", status: "Approved", requestCreationDateTimeUtc: "2026-12-20T10:00:00Z", active: true },
    { codeUsageRequestID: 58986, itemCode: `EG-${RIN}-12155`, codeName: "Tymer", parentItemCode: "10000451", status: "Submitted" },
    { codeUsageRequestID: 58987, itemCode: `EG-${RIN}-77`, codeName: "X", parentItemCode: "10005999", status: "Rejected" },
  ] });
  it("reads the statuses and the parents used before", () => {
    const r = parseCodeRequests(json);
    expect(r.map(x => [x.requestId, x.status])).toEqual([["58985", "Approved"], ["58986", "Submitted"], ["58987", "Rejected"]]);
    expect(usedParents(r).map(g => g.code)).toEqual(["10000451"]);
  });
  it("gives the item its code once approved, and reports rejections", () => {
    const dev = newItem({ name: "DEVAROL", itemType: "EGS", itemCode: "", supplierCodes: "EGS:EG-100270670-1929" });
    const tym = newItem({ name: "TYMER", itemType: "EGS", itemCode: "" });
    const x = newItem({ name: "X", itemType: "EGS", itemCode: "" });
    const items = [dev, tym, x];
    const r = applyApprovals(items, { [dev.id]: `EG-${RIN}-1006`, [tym.id]: `EG-${RIN}-12155`, [x.id]: `EG-${RIN}-77` }, parseCodeRequests(json));
    expect(r.changed.map(i => [i.id, i.itemCode])).toEqual([[dev.id, `EG-${RIN}-1006`]]);
    expect(Object.keys(r.done)).toEqual([dev.id]);
    expect(r.rejected).toEqual({ [x.id]: `EG-${RIN}-77` });
    expect(items[0].supplierCodes).toBe("EGS:EG-100270670-1929");
  });
  it("reads GPC search results and ETA errors sent with status 200", () => {
    expect(parseGpc(JSON.stringify({ result: [{ codeLookupValue: "10000451", codeNamePrimaryLang: "Medicinal Drugs", codeTypeLevelNamePrimaryLang: "GPC Level 4 Code - Brick" }, { codeLookupValue: "51000000" }] })))
      .toEqual([{ code: "10000451", name: "Medicinal Drugs", nameAr: "", level: "GPC Level 4 Code - Brick" }, { code: "51000000", name: "", nameAr: "", level: "" }]);
    expect(etaError(JSON.stringify({ error: { code: "BadRequest", message: "Code already exists", details: [{ message: "EG-1-2" }] } }))).toBe("Code already exists: EG-1-2");
    expect(etaError("[]")).toBeNull();
  });
});
