import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { calculate } from "./core/eta";
import { D, show } from "./core/money";
import { Defaults } from "./core/model";

function App() {
  const [api, setApi] = useState("…");
  const [q, setQ] = useState("3");
  const [p, setP] = useState("85");
  useEffect(() => { fetch("/api/health").then(r => r.json()).then(j => setApi(j.ok ? "شغال" : "مش شغال")).catch(() => setApi("مش شغال")); }, []);
  let total = "";
  try {
    total = show(calculate([{ description: "x", internalCode: "x", itemType: "EGS", itemCode: "EG-1-1", unitType: "EA", quantity: D(q || "0"), unitPrice: D(p || "0"), discountAmount: D(0), taxes: [Defaults.vat14] }]).totalAmount);
  } catch (e) { total = (e as Error).message; }
  return (
    <main style={{ fontFamily: "Segoe UI, Tahoma, sans-serif", padding: 24, maxWidth: 640 }}>
      <h1>الإيصال الإلكتروني (نسخة الويب)</h1>
      <p>الـAPI: {api}</p>
      <p>
        الكمية <input value={q} onChange={e => setQ(e.target.value)} size={4} dir="ltr" />{" "}
        السعر <input value={p} onChange={e => setP(e.target.value)} size={6} dir="ltr" />{" "}
        الإجمالي بالضريبة 14٪: <b>{total}</b>
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
