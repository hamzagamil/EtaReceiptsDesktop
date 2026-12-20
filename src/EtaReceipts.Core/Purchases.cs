using System.Globalization;

namespace EtaReceipts.Core;

/// <summary>سطر في فاتورة مشتريات جاية من مورد.</summary>
public sealed class ReceivedLine
{
    public string Description { get; set; } = "";
    public string ItemType { get; set; } = "";
    public string ItemCode { get; set; } = "";
    public string InternalCode { get; set; } = "";
    public string UnitType { get; set; } = "";
    public decimal Quantity { get; set; }
    /// <summary>سعر الوحدة بالجنيه قبل الضريبة (unitValue.amountEGP).</summary>
    public decimal UnitCostEgp { get; set; }
    public decimal Total { get; set; }

    public string Key => StockKey(ItemType, ItemCode);

    private static readonly System.Text.RegularExpressions.Regex NonGoods = new(
        "خصم|تعجيل|تسوي[هة]|فرق سعر|فروق|discount|rebate|settlement|price diff",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    /// <summary>سطر مش بضاعة (خصم تعجيل دفع، تسوية، فرق سعر…): ما بيدخلش المخزون ولا قايمة الأصناف.</summary>
    public bool IsGoods => !NonGoods.IsMatch(Description);
    public static string StockKey(string type, string code) => $"{type.Trim().ToUpperInvariant()}:{code.Trim()}";
}

/// <summary>فاتورة مستلمة (مشتريات) من البوابة. بتتحفظ في received.json.</summary>
public sealed class ReceivedInvoice
{
    public string Uuid { get; set; } = "";
    public string InternalId { get; set; } = "";
    /// <summary>i فاتورة، c إشعار دائن (مرتجع)، d إشعار مدين.</summary>
    public string DocumentType { get; set; } = "i";
    public string IssuerId { get; set; } = "";
    public string IssuerName { get; set; } = "";
    public string DateTimeIssued { get; set; } = "";
    public string DateTimeReceived { get; set; } = "";
    public decimal Total { get; set; }
    /// <summary>Valid / Rejected / Cancelled… المخزون بيحسب الـValid بس.</summary>
    public string Status { get; set; } = "";
    public List<ReceivedLine> Lines { get; set; } = [];
    /// <summary>اتقرت السطور من البوابة ولا لسه.</summary>
    public bool HasLines { get; set; }
    public string FetchedAtUtc { get; set; } = "";

    public bool IsValid => Status.Equals("Valid", StringComparison.OrdinalIgnoreCase);
    /// <summary>إشعار الدائن (مرتجع للمورد) بيقلل المخزون. الفاتورة والإشعار المدين بيزودوه/ما بيغيروش الكمية.</summary>
    public int QuantitySign => DocumentType.Trim().ToLowerInvariant() switch { "c" or "ec" => -1, "d" or "ed" => 0, _ => 1 };
}

public sealed record StockRow(CatalogItem? Item, string Key, string Name, decimal Received, decimal Sold)
{
    public decimal Remaining => Received - Sold;
}

/// <summary>
/// قراءة ردود البوابة الخاصة بالفواتير المستلمة:
///  - Search documents: GET /api/v1.0/documents/search (https://sdk.invoicing.eta.gov.eg/einvoicingapi/16-search-documents/)
///  - Get document: GET /api/v1.0/documents/{uuid}/raw (https://sdk.invoicing.eta.gov.eg/einvoicingapi/08-get-document/)
/// وتحديث قايمة الأصناف وحساب المخزون.
/// </summary>
public static class Purchases
{
    private static JValue? Field(JObj? o, string key) =>
        o?.Fields.FirstOrDefault(f => string.Equals(f.Key, key, StringComparison.OrdinalIgnoreCase)).Value;

    private static string Str(JObj? o, params string[] keys)
    {
        foreach (var k in keys)
        {
            var t = Field(o, k) switch { JStr s => s.Value, JNum n => n.Raw, JBool b => b.Value ? "true" : "false", _ => "" };
            if (!string.IsNullOrWhiteSpace(t)) return t.Trim();
        }
        return "";
    }

    private static decimal Dec(JObj? o, params string[] keys)
    {
        foreach (var k in keys)
        {
            var raw = Field(o, k) switch { JNum n => n.Raw, JStr s => s.Value, _ => null };
            if (raw is not null && decimal.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) return d;
        }
        return 0m;
    }

    /// <summary>رد Search documents (أو Recent documents): الملخصات، والـcontinuationToken (null لو خلصت).</summary>
    public static (List<ReceivedInvoice> Items, string? ContinuationToken, int? TotalPages) ParseSearch(string json)
    {
        var root = JsonReader.Parse(json);
        JArr? arr = root as JArr;
        JObj? meta = null;
        if (root is JObj o)
        {
            arr = (Field(o, "result") ?? Field(o, "data") ?? Field(o, "items") ?? Field(o, "documents")) as JArr;
            meta = Field(o, "metadata") as JObj;
        }
        var token = Str(meta, "continuationToken");
        int? pages = int.TryParse(Str(meta, "totalPages"), out var tp) ? tp : null;
        // بوابة المصلحة بترجّع نتايج البحث أحياناً بشكل {"id":..,"source":{uuid,…}}
        var list = (arr?.Items ?? []).OfType<JObj>().Select(x => Summary(Field(x, "source") as JObj ?? x)).Where(x => x.Uuid.Length > 0).ToList();
        return (list, token.Length == 0 || token.Equals("EndofResultSet", StringComparison.OrdinalIgnoreCase) ? null : token, pages);
    }

    private static ReceivedInvoice Summary(JObj x) => new()
    {
        Uuid = Str(x, "uuid"),
        InternalId = Str(x, "internalId", "internalID"),
        DocumentType = TypeCode(Str(x, "documentType", "typeName")),
        IssuerId = Str(x, "issuerId"),
        IssuerName = Str(x, "issuerName"),
        DateTimeIssued = Str(x, "dateTimeIssued"),
        DateTimeReceived = Str(x, "dateTimeReceived"),
        Total = Dec(x, "total", "totalAmount"),
        Status = Str(x, "status"),
    };

    /// <summary>typeName ممكن ييجي "I" أو "Invoice" أو "C"/"Credit Note"… بنحوله للكود الصغير.</summary>
    private static string TypeCode(string t)
    {
        var s = t.Trim().ToLowerInvariant();
        if (s.Length == 0) return "i";
        if (s.StartsWith("credit") || s is "c" or "ec") return "c";
        if (s.StartsWith("debit") || s is "d" or "ed") return "d";
        return "i";
    }

    /// <summary>
    /// رد Get document (raw) أو Get document details: بيملا السطور. الـdocument ممكن ييجي object أو نص JSON جواه object.
    /// </summary>
    public static void FillFromDocument(ReceivedInvoice inv, string json)
    {
        var text = json.TrimStart('\uFEFF', ' ', '\r', '\n', '\t');
        if (text.StartsWith('<')) { FillFromXml(inv, text); return; }
        var root = JsonReader.Parse(text) as JObj ?? throw new FormatException("رد المستند مش object");
        var docField = Field(root, "document") ?? Field(Field(root, "source") as JObj, "document");
        if (docField is JStr ds)
        {
            var inner = ds.Value.TrimStart('\uFEFF', ' ', '\r', '\n', '\t');
            if (inner.StartsWith('<')) { FillFromXml(inv, inner); if (inv.Status.Length == 0) inv.Status = Str(root, "status"); return; }
            if (inner.StartsWith('{')) docField = JsonReader.Parse(inner);
        }
        var doc = docField as JObj ?? (Field(root, "invoiceLines") is JArr ? root : null)
            ?? throw new FormatException("المستند نفسه مش موجود في الرد");

        if (inv.Status.Length == 0) inv.Status = Str(root, "status");
        if (inv.IssuerName.Length == 0) inv.IssuerName = Str(root, "issuerName").Length > 0 ? Str(root, "issuerName") : Str(Field(doc, "issuer") as JObj, "name");
        if (inv.IssuerId.Length == 0) inv.IssuerId = Str(root, "issuerId").Length > 0 ? Str(root, "issuerId") : Str(Field(doc, "issuer") as JObj, "id");
        if (inv.InternalId.Length == 0) inv.InternalId = Str(doc, "internalID", "internalId");
        if (inv.DateTimeIssued.Length == 0) inv.DateTimeIssued = Str(doc, "dateTimeIssued");
        if (inv.Total == 0) inv.Total = Dec(doc, "totalAmount");
        var dt = Str(doc, "documentType");
        if (dt.Length > 0) inv.DocumentType = TypeCode(dt);

        var lines = (Field(doc, "invoiceLines") as JArr ?? Field(doc, "itemData") as JArr)?.Items.OfType<JObj>() ?? [];
        inv.Lines = lines.Select(l => new ReceivedLine
        {
            Description = Str(l, "description"),
            ItemType = Str(l, "itemType").ToUpperInvariant(),
            ItemCode = Str(l, "itemCode"),
            InternalCode = Str(l, "internalCode"),
            UnitType = Str(l, "unitType"),
            Quantity = Dec(l, "quantity"),
            UnitCostEgp = Field(l, "unitValue") is JObj uv ? Dec(uv, "amountEGP") : Dec(l, "unitPrice"),
            Total = Dec(l, "total"),
        }).Where(l => l.ItemCode.Length > 0 && l.Quantity != 0).ToList();
        inv.HasLines = true;
    }

    /// <summary>المستند لو المورد رفعه XML: نفس أسماء الحقول بس عناصر. الأسماء بنقارنها من غير حالة الحروف.</summary>
    private static void FillFromXml(ReceivedInvoice inv, string xml)
    {
        var x = System.Xml.Linq.XDocument.Parse(xml);
        static bool Is(System.Xml.Linq.XElement e, string n) => e.Name.LocalName.Equals(n, StringComparison.OrdinalIgnoreCase);
        static string V(System.Xml.Linq.XElement? e, string n) => e?.Elements().FirstOrDefault(c => Is(c, n))?.Value.Trim() ?? "";
        static decimal D(string s) => decimal.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) ? d : 0m;
        var root = x.Root!;
        var dt = V(root, "documentType");
        if (dt.Length > 0) inv.DocumentType = TypeCode(dt);
        if (inv.InternalId.Length == 0) inv.InternalId = V(root, "internalID");
        if (inv.DateTimeIssued.Length == 0) inv.DateTimeIssued = V(root, "dateTimeIssued");
        var issuer = root.Elements().FirstOrDefault(e => Is(e, "issuer"));
        if (inv.IssuerName.Length == 0) inv.IssuerName = V(issuer, "name");
        if (inv.IssuerId.Length == 0) inv.IssuerId = V(issuer, "id");
        // invoiceLines ممكن تبقى <invoiceLines><invoiceLine>…</invoiceLine></invoiceLines> أو <invoiceLines> متكررة
        var lines = root.Descendants().Where(e => e.Elements().Any(c => Is(c, "itemCode")) && e.Elements().Any(c => Is(c, "quantity")));
        inv.Lines = lines.Select(l => new ReceivedLine
        {
            Description = V(l, "description"),
            ItemType = V(l, "itemType").ToUpperInvariant(),
            ItemCode = V(l, "itemCode"),
            InternalCode = V(l, "internalCode"),
            UnitType = V(l, "unitType"),
            Quantity = D(V(l, "quantity")),
            UnitCostEgp = D(V(l.Elements().FirstOrDefault(c => Is(c, "unitValue")), "amountEGP")),
            Total = D(V(l, "total")),
        }).Where(l => l.ItemCode.Length > 0 && l.Quantity != 0).ToList();
        inv.HasLines = true;
    }

    /// <summary>بيدمج الملخصات الجديدة مع المحفوظ: الجديد بيتضاف، والموجود حالته بتتحدث (مثلاً اتلغى بعد كده).</summary>
    public static (int Added, int StatusChanged) MergeSummaries(List<ReceivedInvoice> stored, IEnumerable<ReceivedInvoice> found)
    {
        int added = 0, changed = 0;
        foreach (var f in found)
        {
            var s = stored.FirstOrDefault(x => x.Uuid == f.Uuid);
            if (s is null) { stored.Add(f); added++; continue; }
            if (f.Status.Length > 0 && !f.Status.Equals(s.Status, StringComparison.OrdinalIgnoreCase)) { s.Status = f.Status; changed++; }
        }
        return (added, changed);
    }

    /// <summary>
    /// بيضيف/يحدّث الأصناف من سطور الفواتير الـValid:
    ///  - لو فيه صنف بنفس النوع والكود، أو الكود متسجل عنده ككود مورد: بيتحدث آخر سعر شراء، والاسم والوحدة لو فاضيين.
    ///  - لو مفيش: بيتعمل صنف جديد بكود المورد، من غير سعر بيع ومن غير ضريبة، وانت تكمّله.
    /// السعر والضريبة بتوع البيع ما بيتغيروش أبداً.
    /// </summary>
    public static (List<CatalogItem> Added, List<CatalogItem> Updated) MergeIntoCatalog(List<CatalogItem> items, IEnumerable<ReceivedInvoice> invoices)
    {
        var added = new List<CatalogItem>();
        var updated = new List<CatalogItem>();
        var ordered = invoices.Where(i => i.IsValid && i.HasLines).OrderBy(i => i.DateTimeIssued, StringComparer.Ordinal);
        foreach (var inv in ordered)
            foreach (var line in inv.Lines.Where(l => l.IsGoods))
            {
                var item = Find(items, line.ItemType, line.ItemCode);
                if (item is null)
                {
                    item = new CatalogItem
                    {
                        Name = line.Description.Length > 0 ? line.Description : line.ItemCode,
                        ItemType = line.ItemType is "GS1" or "EGS" ? line.ItemType : (line.ItemCode.StartsWith("EG-", StringComparison.Ordinal) ? "EGS" : "GS1"),
                        ItemCode = line.ItemCode,
                        InternalCode = line.InternalCode.Length > 0 ? line.InternalCode : line.ItemCode,
                        UnitType = line.UnitType.Length > 0 ? line.UnitType : Defaults.UnitEach,
                        UnitPrice = 0,
                        Taxes = [],
                        SupplierCodes = line.Key,
                    };
                    items.Add(item);
                    added.Add(item);
                }
                else
                {
                    if (!item.SupplierCodeList().Contains(line.Key)) item.SupplierCodes = string.Join(",", item.SupplierCodeList().Append(line.Key));
                    if (string.IsNullOrWhiteSpace(item.Name) && line.Description.Length > 0) item.Name = line.Description;
                    if (!added.Contains(item) && !updated.Contains(item) && item.LastCost != line.UnitCostEgp) updated.Add(item);
                }
                if (line.UnitCostEgp > 0 && inv.QuantitySign == 1)
                {
                    item.LastCost = line.UnitCostEgp;
                    item.LastCostDate = inv.DateTimeIssued;
                }
            }
        return (added, updated);
    }

    private static CatalogItem? Find(List<CatalogItem> items, string type, string code)
    {
        var key = ReceivedLine.StockKey(type, code);
        return items.FirstOrDefault(i => ReceivedLine.StockKey(i.ItemType, i.ItemCode) == key)
            ?? items.FirstOrDefault(i => i.SupplierCodeList().Contains(key))
            // بعض الموردين بيكتبوا نوع الكود غلط؛ الكود نفسه (GS1 بالذات) كفاية
            ?? items.FirstOrDefault(i => i.ItemCode.Trim() == code.Trim() && code.Trim().Length >= 8);
    }

    /// <summary>
    /// المخزون لكل صنف: المستلم (فواتير Valid، والمرتجعات بالسالب) ناقص المباع في الإيصالات اللي اتصدرت هنا.
    /// الأصناف اللي ما اتشرتش ولا اتباعت مش بتظهر.
    /// </summary>
    public static List<StockRow> Stock(IReadOnlyList<CatalogItem> items, IEnumerable<ReceivedInvoice> invoices, IEnumerable<ReceiptRecord> receipts)
    {
        var received = new Dictionary<string, decimal>();
        var names = new Dictionary<string, string>();
        foreach (var inv in invoices.Where(i => i.IsValid && i.HasLines))
            foreach (var l in inv.Lines.Where(l => l.IsGoods))
            {
                received[l.Key] = received.GetValueOrDefault(l.Key) + inv.QuantitySign * l.Quantity;
                names.TryAdd(l.Key, l.Description);
            }

        var sold = new Dictionary<string, decimal>();
        foreach (var r in receipts)
        {
            if (r.DocumentJson.Length == 0) continue;
            JObj? doc;
            try { doc = JsonReader.Parse(r.DocumentJson) as JObj; } catch { continue; }
            foreach (var l in (Field(doc, "itemData") as JArr)?.Items.OfType<JObj>() ?? [])
            {
                var key = ReceivedLine.StockKey(Str(l, "itemType"), Str(l, "itemCode"));
                sold[key] = sold.GetValueOrDefault(key) + Dec(l, "quantity");
            }
        }

        var rows = new List<StockRow>();
        var used = new HashSet<string>();
        foreach (var item in items)
        {
            var keys = item.SupplierCodeList().Prepend(ReceivedLine.StockKey(item.ItemType, item.ItemCode)).Distinct().ToList();
            var rec = keys.Sum(k => received.GetValueOrDefault(k));
            // المباع بيتحسب بالكود اللي بتبيع بيه بس (كود الصنف نفسه)
            var s = sold.GetValueOrDefault(keys[0]);
            foreach (var k in keys) used.Add(k);
            if (rec != 0 || s != 0) rows.Add(new StockRow(item, keys[0], item.Name, rec, s));
        }
        // أصناف في المشتريات مش في القايمة (اتمسحت مثلاً)
        foreach (var (k, q) in received.Where(x => !used.Contains(x.Key)))
            rows.Add(new StockRow(null, k, names.GetValueOrDefault(k, k), q, sold.GetValueOrDefault(k)));
        return rows;
    }

    /// <summary>فترات بحث كل واحدة 30 يوم أو أقل (حد البوابة)، من الأقدم للأحدث.</summary>
    public static List<(DateTime From, DateTime To)> Windows(DateTime fromUtc, DateTime toUtc, int days = 30)
    {
        var w = new List<(DateTime, DateTime)>();
        for (var start = fromUtc; start < toUtc;)
        {
            var end = start.AddDays(days) < toUtc ? start.AddDays(days) : toUtc;
            w.Add((start, end));
            start = end;
        }
        return w;
    }
}
