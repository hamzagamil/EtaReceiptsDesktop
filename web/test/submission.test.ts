import { describe, expect, it } from "vitest";
import { errorLines, parseSubmissionDetails, parseSubmitResponse, tooLate } from "../src/core/submission";

describe("رد إرسال الإيصالات", () => {
  it("المقبول والمرفوض بأسبابه", () => {
    const r = parseSubmitResponse(JSON.stringify({
      submissionUUID: "SUB1",
      acceptedDocuments: [{ uuid: "u1", longId: "L1", receiptNumber: "T-1" }],
      rejectedDocuments: [{ uuid: "u2", receiptNumber: "T-2", error: { message: "Validation failed", target: "u2", details: [
        { message: "Issuance date time value is out of the range of submission workflow parameter", target: "Datetimeissued", propertyPath: "receipts.datetimeissued" },
      ] } }],
    }));
    expect(r.submissionUuid).toBe("SUB1");
    expect(r.accepted).toEqual([{ uuid: "u1", receiptNumber: "T-1", longId: "L1" }]);
    expect(r.rejected[0].errors).toEqual(["Issuance date time value is out of the range of submission workflow parameter (receipts.datetimeissued)"]);
  });

  it("الحروف الصغيرة في أسماء الحقول (submissionuuid)", () => {
    expect(parseSubmitResponse('{"submissionuuid":"S","acceptedDocuments":[]}').submissionUuid).toBe("S");
  });
});

describe("حالة الإيصالات بعد المراجعة", () => {
  it("Valid و Invalid وغلطات كل خطوة بالعربي", () => {
    const d = parseSubmissionDetails(JSON.stringify({
      submissionuuid: "SUB1", status: "Invalid", submissionErrors: [],
      receipts: [
        { uuid: "u1", receiptNumber: "T-1", status: "Valid", longId: "L1", errors: [] },
        { uuid: "u3", receiptNumber: "T-3", status: "Invalid", errors: [
          { stepId: "s1", stepName: "Item code validator", stepNameAr: "التحقق من كود الصنف", error: { errorCode: "EC1", error: "Item code is not valid", errorAr: "كود الصنف غير صحيح", propertyPath: "itemData[0].itemCode" } },
        ] },
        { uuid: "u4", status: "InProgress" },
      ],
      metadata: { totalPages: 2, totalCount: 150, currentPageNo: 1 },
    }));
    expect(d.status).toBe("Invalid");
    expect(d.totalPages).toBe(2);
    expect(d.receipts.map(r => r.status)).toEqual(["valid", "invalid", "submitted"]);
    expect(d.receipts[1].errors).toEqual(["التحقق من كود الصنف: كود الصنف غير صحيح (itemData[0].itemCode) [EC1]"]);
  });

  it("innerError متداخلة", () => {
    expect(errorLines({ error: "Outer", innerError: { error: "Inner", propertyPath: "x" } })).toEqual(["Outer", "Inner (x)"]);
  });

  it("مهلة الـ24 ساعة", () => {
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(tooLate("2026-12-20T12:30:00Z", now)).toBe(false);
    expect(tooLate("2026-12-20T11:30:00Z", now)).toBe(true);
  });
});
