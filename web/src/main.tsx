import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CatalogItem } from "./core/catalog";
import { api } from "./ui/api";
import { SettingsPage } from "./ui/SettingsPage";
import { ItemsPage } from "./ui/ItemsPage";
import { NewReceiptPage } from "./ui/NewReceiptPage";
import { ReceiptsPage } from "./ui/ReceiptsPage";
import { ZipsPage } from "./ui/ZipsPage";
import { PurchasesPage } from "./ui/PurchasesPage";
import { PricesPage } from "./ui/PricesPage";
import { PracticePage } from "./ui/PracticePage";
import "./ui/styles.css";

const TABS = [
  ["new", "إيصال جديد"],
  ["receipts", "الإيصالات"],
  ["zips", "ZIP والرفع"],
  ["purchases", "المشتريات والمخزون"],
  ["prices", "أسعار من الفواتير"],
  ["practice", "إيصالات تجريبية"],
  ["items", "الأصناف"],
  ["settings", "الإعدادات"],
] as const;
type Tab = (typeof TABS)[number][0];

const tabFromHash = (): Tab | null => {
  const h = location.hash.replace(/^#\/?/, "");
  return TABS.some(t => t[0] === h) ? (h as Tab) : null;
};

function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash() ?? "new");
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [sold, setSold] = useState<Record<string, string>>({});
  const [remaining, setRemaining] = useState<Record<string, string>>({});
  const [problems, setProblems] = useState<string[] | null>(null);
  const [rin, setRin] = useState("");
  const [version, setVersion] = useState(0);
  const [err, setErr] = useState("");

  const loadItems = useCallback(async () => {
    try { const r = await api.items(); setItems(r.items); setSold(r.sold); setRemaining(r.remaining); } catch (e) { setErr((e as Error).message); }
  }, []);
  const loadSettings = useCallback(async () => {
    try {
      const r = await api.settings();
      setProblems(r.problems);
      setRin(r.settings.rin);
      return r.problems;
    } catch (e) { setErr((e as Error).message); return null; }
  }, []);

  useEffect(() => {
    void loadItems();
    // أول مرة والإعدادات ناقصة: نفتح عليها
    void loadSettings().then(p => { if (p && p.length > 0 && !tabFromHash()) go("settings"); });
    const onHash = () => { const t = tabFromHash(); if (t) setTab(t); };
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, [loadItems, loadSettings]);

  const go = (t: Tab) => { location.hash = "/" + t; setTab(t); };
  const changed = () => { setVersion(v => v + 1); void loadItems(); };

  return (
    <>
      <header className="top">
        <h1>الإيصال الإلكتروني</h1>
        <nav className="tabs">
          {TABS.map(([id, label]) => (
            <a key={id} href={"#/" + id} className={tab === id ? "on" : ""} onClick={e => { e.preventDefault(); go(id); }}>{label}</a>
          ))}
        </nav>
      </header>
      <main>
        {err && <p className="box-warn">{err}</p>}
        {tab === "settings" && <SettingsPage onSaved={() => { void loadSettings(); changed(); }} />}
        {tab === "items" && <ItemsPage items={items} rin={rin} sold={sold} remaining={remaining} reload={loadItems} />}
        {tab === "new" && <NewReceiptPage items={items} rin={rin} settingsProblems={problems ?? []} onIssued={changed} onItemsChanged={loadItems} />}
        {tab === "receipts" && <ReceiptsPage version={version} />}
        {tab === "zips" && <ZipsPage version={version} onChanged={changed} />}
        {tab === "purchases" && <PurchasesPage onItemsChanged={changed} />}
        {tab === "prices" && <PricesPage onItemsChanged={changed} />}
        {tab === "practice" && <PracticePage />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
