import { describe, expect, it } from "vitest";
import { newItem } from "../src/core/catalog";
import { checkHeld, heldNote, needsAction } from "../src/core/held";

const RIN = "123456789";
const own = newItem({ id: "own", name: "بنادول", itemType: "GS1", itemCode: "6221000000017" });
const wait = newItem({ id: "w", name: "تايمر", itemType: "EGS", itemCode: "" });
const rej = newItem({ id: "r", name: "ديفارول", itemType: "EGS", itemCode: "EG-999-1" });
const none = newItem({ id: "n", name: "صنف جديد", itemType: "EGS", itemCode: "" });
const items = [own, wait, rej, none];
const held = (ids: string[]) => ({ lines: ids.map(itemId => ({ itemId, quantity: "1", unitPrice: "10", discount: null })), names: ids.map(i => `name-${i}`) });

describe("إيصال مستني أكواد", () => {
  it("جاهز لما كل الأصناف ليها أكواد معتمدة", () => {
    const c = checkHeld(held(["own"]), items, RIN, {}, {});
    expect(c.ready).toBe(true);
    expect(needsAction(c)).toBe(false);
  });

  it("بيستنى طول ما طلب الكود عند المصلحة", () => {
    const c = checkHeld(held(["own", "w", "w"]), items, RIN, { w: `EG-${RIN}-1931` }, {});
    expect(c.ready).toBe(false);
    expect(needsAction(c)).toBe(false);
    expect(c.waiting).toEqual([{ itemId: "w", name: "تايمر", code: `EG-${RIN}-1931` }]);
    expect(heldNote(c)).toContain("مستني موافقة المصلحة");
  });

  it("الكود اتقبل واتربط بالصنف: جاهز", () => {
    const approved = { ...wait, itemCode: `EG-${RIN}-1931` };
    expect(checkHeld(held(["own", "w"]), [own, approved], RIN, {}, {}).ready).toBe(true);
  });

  it("كود اترفض أو صنف من غير طلب أو صنف اتمسح: محتاج البائع", () => {
    const c = checkHeld(held(["w", "r", "n", "gone"]), items, RIN, { w: `EG-${RIN}-1931` }, { r: `EG-${RIN}-1932` });
    expect(c.ready).toBe(false);
    expect(needsAction(c)).toBe(true);
    expect(c.rejected.map(x => x.code)).toEqual([`EG-${RIN}-1932`]);
    expect(c.noRequest.map(x => x.itemId)).toEqual(["n"]);
    expect(c.missing).toEqual(["name-gone"]);
    const note = heldNote(c);
    expect(note).toContain("رفضت");
    expect(note).toContain("سبب الرفض");
    expect(note).toContain("«صنف جديد»");
    expect(note).not.toContain("مستني موافقة");
  });
});
