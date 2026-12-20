namespace EtaReceipts.Core;

/// <summary>كود صنف جاي من البوابة (Search my EGS code usage requests).</summary>
public sealed record PortalCode(string CodeType, string ItemCode, string Name, string Status, bool Active);

/// <summary>
/// بيقرا ردود البوابة على GET /api/v1.0/codetypes/requests/my
/// (https://sdk.invoicing.eta.gov.eg/api/10-search-my-egs-code-usage-requests/)
/// ويضيف الأكواد الجديدة لقايمة الأصناف من غير ما يلمس الموجود.
/// </summary>
public static class PortalCodes
{
    private static string First(JObj x, params string[] keys)
    {
        foreach (var k in keys)
        {
            // أسماء الحقول ممكن تختلف في حالة الحروف بين صفحة وصفحة
            var v = x.Fields.FirstOrDefault(f => string.Equals(f.Key, k, StringComparison.OrdinalIgnoreCase)).Value;
            var t = v switch { JStr js => js.Value, JNum jn => jn.Raw, _ => "" };
            if (!string.IsNullOrWhiteSpace(t)) return t.Trim();
        }
        return "";
    }

    private static int? Int(JObj? o, params string[] keys)
    {
        if (o is null) return null;
        foreach (var k in keys)
        {
            var v = o.Fields.FirstOrDefault(f => string.Equals(f.Key, k, StringComparison.OrdinalIgnoreCase)).Value;
            if (v is JNum n && int.TryParse(n.Raw, out var i)) return i;
        }
        return null;
    }

    /// <summary>
    /// الرد ممكن يكون array على طول، أو object فيه result/data/items/codes. بيرجع الأكواد وعدد الصفحات لو موجود.
    /// أسماء الحقول من صفحتين في مواصفات المصلحة (طلبات الأكواد، والأكواد المنشورة)، وكمان أسماء قريبة منهم.
    /// </summary>
    public static (List<PortalCode> Codes, int? TotalPages) Parse(string json)
    {
        var root = JsonReader.Parse(json);
        JArr? arr = root as JArr;
        int? pages = null;
        if (root is JObj o)
        {
            foreach (var k in new[] { "result", "data", "items", "codes", "results", "value" })
            {
                var v = o.Fields.FirstOrDefault(f => string.Equals(f.Key, k, StringComparison.OrdinalIgnoreCase)).Value;
                if (v is JArr a) { arr = a; break; }
                if (v is JObj inner && inner["items"] is JArr ia) { arr = ia; break; }
            }
            var meta = o.Fields.FirstOrDefault(f => f.Key.Equals("metadata", StringComparison.OrdinalIgnoreCase) || f.Key.Equals("pagination", StringComparison.OrdinalIgnoreCase)).Value as JObj;
            pages = Int(meta, "totalPages", "pageCount") ?? Int(o, "totalPages", "pageCount");
        }
        var codes = (arr?.Items ?? []).OfType<JObj>().Select(x =>
        {
            var type = First(x, "codeTypeName", "codeType", "codeTypeNamePrimaryLang", "itemType");
            var code = First(x, "itemCode", "codeLookupValue", "lookupValue", "code");
            var name = First(x, "description", "codeDescription", "codeDescriptionSecondaryLang", "descriptionAr",
                "codeNameSecondaryLang", "codeNameAr", "nameAr", "codeName", "codeNamePrimaryLang", "codeDescriptionPrimaryLang", "name");
            var activeField = x.Fields.FirstOrDefault(f => f.Key.Equals("active", StringComparison.OrdinalIgnoreCase)).Value;
            var active = activeField is not JBool b || b.Value;
            return new PortalCode(type.ToUpperInvariant(), code, name, First(x, "status"), active);
        }).Where(c => c.ItemCode.Length > 0).ToList();
        return (codes, pages);
    }

    private static readonly HashSet<string> NotUsable = new(StringComparer.OrdinalIgnoreCase) { "Rejected", "Submitted", "Pending", "Cancelled", "Canceled" };

    /// <summary>بيضيف الجديد بس (حسب نوع الكود + الكود). اللي موجود بيفضل زي ما هو بسعره واسمه.</summary>
    public static List<CatalogItem> Merge(List<CatalogItem> items, IEnumerable<PortalCode> codes)
    {
        var added = new List<CatalogItem>();
        foreach (var c in codes)
        {
            if (!c.Active) continue;
            if (NotUsable.Contains(c.Status.Trim())) continue;
            var type = c.CodeType is "GS1" or "EGS" ? c.CodeType : (c.ItemCode.StartsWith("EG-", StringComparison.Ordinal) ? "EGS" : "GS1");
            if (items.Any(i => i.ItemType == type && i.ItemCode.Trim() == c.ItemCode)) continue;
            var item = new CatalogItem
            {
                Name = c.Name.Length > 0 ? c.Name : c.ItemCode,
                ItemType = type,
                ItemCode = c.ItemCode,
                InternalCode = c.ItemCode,
                UnitType = Defaults.UnitEach,
                UnitPrice = 0,
                Taxes = [],
            };
            items.Add(item);
            added.Add(item);
        }
        return added;
    }
}
