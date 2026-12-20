import { describe, expect, it } from "vitest";
import { newItem } from "../src/core/catalog";
import { approvedGs1, barcodeOf, codeState, codeUsageBody, englishNameFor, parseCodeDetails, supplierEgsOf } from "../src/core/autocodes";
import { applyApprovals, egsRequestProblems, suggestEgsRequest, type CodeRequest } from "../src/core/codes";
import { checkHeld } from "../src/core/held";

const RIN = "123456789";
const req = (itemCode: string, status: string): CodeRequest => ({ requestId: "1", itemCode, codeName: "x", status, requestType: "", parentItemCode: "", parentName: "", created: "", active: true });

describe("الكود المسموح وطلبات الأكواد", () => {
  const gs1 = newItem({ id: "g", name: "Panadol", itemType: "GS1", itemCode: "6221000000017" });
  const own = newItem({ id: "o", name: "ديفارول", itemType: "EGS", itemCode: `EG-${RIN}-1001` });
  const sup = newItem({ id: "s", name: "TYMER", itemType: "EGS", itemCode: "", supplierCodes: "EGS:EG-999-55" });
  const supBc = newItem({ id: "b", name: "كريم", itemType: "EGS", itemCode: "", supplierCodes: "EGS:EG-999-56,GS1:6221000000099" });
  const bare = newItem({ id: "n", name: "شاش", itemType: "EGS", itemCode: "" });

  it("EGS بتاعك مسموح، وGS1 بس لو مسجل استخدامه", () => {
    expect(codeState(own, RIN, new Set(), {}, {}, []).state).toBe("ok");
    expect(codeState(gs1, RIN, new Set(["6221000000017"]), {}, {}, []).state).toBe("ok");
    expect(codeState(gs1, RIN, new Set(), {}, {}, [])).toEqual({ state: "request_gs1", type: "GS1", code: "6221000000017" });
  });

  it("باركود المورد قبل كود EGS بتاعه، وكود EGS المورد لو مفيش باركود", () => {
    expect(barcodeOf(supBc)).toBe("6221000000099");
    expect(codeState(supBc, RIN, new Set(), {}, {}, []).state).toBe("request_gs1");
    expect(supplierEgsOf(sup, RIN)).toBe("EG-999-55");
    expect(codeState(sup, RIN, new Set(), {}, {}, [])).toEqual({ state: "request_egs", type: "EGS", code: "EG-999-55" });
    expect(codeState(bare, RIN, new Set(), {}, {}, []).state).toBe("none");
  });

  it("ما بنطلبش تاني: طلب مستني أو مرفوض", () => {
    expect(codeState(gs1, RIN, new Set(), { g: "6221000000017" }, {}, []).state).toBe("waiting");
    expect(codeState(gs1, RIN, new Set(), {}, {}, [req("6221000000017", "Submitted")]).state).toBe("waiting");
    expect(codeState(gs1, RIN, new Set(), {}, {}, [req("6221000000017", "Rejected")]).state).toBe("rejected");
    expect(codeState(sup, RIN, new Set(), {}, { s: `EG-${RIN}-1002` }, []).state).toBe("rejected");
  });

  it("طلب الاستخدام لما يتوافق عليه: الكود مسموح، والصنف بياخد الباركود GS1", () => {
    const ok = approvedGs1([req("6221000000099", "Approved"), req(`EG-${RIN}-5`, "Approved"), req("6221000000017", "Submitted")]);
    expect([...ok]).toEqual(["6221000000099"]);
    const items = [{ ...supBc }];
    const { changed } = applyApprovals(items, { b: "6221000000099" }, [req("6221000000099", "Approved")]);
    expect(changed[0]).toMatchObject({ itemType: "GS1", itemCode: "6221000000099", supplierCodes: "EGS:EG-999-56" });
    expect(codeState(changed[0], RIN, ok, {}, {}, []).state).toBe("ok");
  });

  it("الإيصال بيستنى الأكواد اللي هتتطلب، وبيقف عند الصنف اللي مالوش حاجة تتطلب", () => {
    const items = [gs1, own, bare];
    const h = (ids: string[]) => ({ lines: ids.map(itemId => ({ itemId, quantity: "1", unitPrice: "1", discount: null })), names: ids });
    const st = (it: typeof gs1) => codeState(it, RIN, new Set(), {}, {}, []);
    const a = checkHeld(h(["o", "g"]), items, RIN, {}, {}, st);
    expect([a.ready, a.waiting.map(x => x.code)]).toEqual([false, ["6221000000017"]]);
    expect(checkHeld(h(["o"]), items, RIN, {}, {}, st).ready).toBe(true);
    expect(checkHeld(h(["n"]), items, RIN, {}, {}, st).noRequest.map(x => x.name)).toEqual(["شاش"]);
  });

  it("أجسام الطلبات وقراية تفاصيل كود المورد", () => {
    expect(codeUsageBody(["6221000000017"]).items[0]).toMatchObject({ codetype: "GS1", itemCode: "6221000000017" });
    expect(parseCodeDetails('{"codeName":"Tymer","codeNameAr":"تايمر","parentItemCode":"10000451","ParentCodeLookupValue":"10000451"}'))
      .toEqual({ parentCode: "10000451", codeName: "Tymer", codeNameAr: "تايمر" });
  });
});

describe("طلب EGS الآلي: الاسم الإنجليزي ورقم التسجيل", () => {
  const RIN2 = "123456789";
  const anise = newItem({ id: "a", name: "ينسون ايزيس 12فلتر", itemType: "EGS", itemCode: "", supplierCodes: "EGS:EG-513135154-2871" });

  it("اسم إنجليزي حقيقي بس (من غير ولا حرف عربي)", () => {
    expect(englishNameFor(anise)).toBe("");
    expect(englishNameFor(anise, "ينسون ISIS")).toBe("");               // اسم كود المورد فيه عربي
    expect(englishNameFor(anise, "", ["ISIS ANISE 12 FILTER BAGS"])).toBe("ISIS ANISE 12 FILTER BAGS");
    expect(englishNameFor(anise, "Isis Anise 12 Filters", ["x"])).toBe("Isis Anise 12 Filters");
    expect(englishNameFor({ name: "ينسون", voiceAliases: "Anise Isis، ينسون ايزيس" })).toBe("Anise Isis");
    expect(englishNameFor(anise, "12 / 34")).toBe("");                  // أرقام بس مش اسم
  });

  it("الكود الجديد دايماً برقم تسجيلك، مش برقم المورد", () => {
    expect(codeState(anise, RIN2, new Set(), {}, {}, [])).toEqual({ state: "request_egs", type: "EGS", code: "EG-513135154-2871" });
    const r = suggestEgsRequest(anise, RIN2, [], "2026-12-20", "10005845", 2001);
    expect(r.itemCode).toBe(`EG-${RIN2}-2001`);
    expect(r.codeName).toBe("");                                         // البائع لازم يكتبه
    expect(egsRequestProblems({ ...r, codeName: "ينسون" }, RIN2)).toContain("الاسم الإنجليزي فيه حروف عربي");
    expect(egsRequestProblems({ ...r, itemCode: "EG-513135154-2871", codeName: "Isis Anise" }, RIN2).some(p => p.includes(`EG-${RIN2}-`))).toBe(true);
  });
});
