// الـWorker: الـAPI بتاع التطبيق. الصفحات (React) بتتخدم من نفس الـWorker كـstatic assets.
import { Hono } from "hono";
import { calculate } from "../src/core/eta";
import { D, strip } from "../src/core/money";
import { Defaults } from "../src/core/model";

const app = new Hono();

app.get("/api/health", c => c.json({ ok: true, time: new Date().toISOString() }));

/** تجربة سريعة إن الحسابات شغالة على الـWorker: ?q=3&p=85 */
app.get("/api/demo/total", c => {
  const q = D(c.req.query("q") ?? "1"), p = D(c.req.query("p") ?? "0");
  const r = calculate([{ description: "x", internalCode: "x", itemType: "EGS", itemCode: "EG-1-1", unitType: "EA", quantity: q, unitPrice: p, discountAmount: D(0), taxes: [Defaults.vat14] }]);
  return c.json({ totalSales: strip(r.totalSales), tax: strip(r.taxTotals[0]?.[1] ?? 0), total: strip(r.totalAmount) });
});

export default app;
