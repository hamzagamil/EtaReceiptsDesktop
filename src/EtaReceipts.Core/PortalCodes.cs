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
    /// <summary>الرد ممكن يكون array على طول، أو object فيه result/data/items. بيرجع الأكواد وعدد الصفحات لو موجود.</summary>
    public static (List<PortalCode> Codes, int? TotalPages) Parse(string json)
    {
        var root = JsonReader.Parse(json);
        JArr? arr = root as JArr;
        int? pages = null;
        if (root is JObj o)
        {
            arr = (o["result"] ?? o["data"] ?? o["items"]) as JArr;
            if (o["metadata"] is JObj m && m["totalPages"] is JNum tp && int.TryParse(tp.Raw, out var n)) pages = n;
        }
        var codes = (arr?.Items ?? []).OfType<JObj>().Select(x =>
        {
            var type = x.Str("codeTypeName");
            if (type.Length == 0) type = x.Str("codeTypeNamePrimaryLang");
            var code = x.Str("itemCode");
            if (code.Length == 0) code = x.Str("CodeLookupValue");
            if (code.Length == 0) code = x.Str("codeLookupValue");
            var name = x.Str("description");
            if (name.Length == 0) name = x.Str("codeDescriptionSecondaryLang");
            if (name.Length == 0) name = x.Str("codeName");
            if (name.Length == 0) name = x.Str("codeNameSecondaryLang");
            if (name.Length == 0) name = x.Str("codeNamePrimaryLang");
            var active = x["active"] is not JBool b || b.Value;
            return new PortalCode(type.Trim().ToUpperInvariant(), code.Trim(), name.Trim(), x.Str("status"), active);
        }).Where(c => c.ItemCode.Length > 0).ToList();
        return (codes, pages);
    }

    /// <summary>بيضيف الجديد بس (حسب نوع الكود + الكود). اللي موجود بيفضل زي ما هو بسعره واسمه.</summary>
    public static List<CatalogItem> Merge(List<CatalogItem> items, IEnumerable<PortalCode> codes)
    {
        var added = new List<CatalogItem>();
        foreach (var c in codes)
        {
            if (!c.Active) continue;
            if (c.Status.Length > 0 && !c.Status.Equals("Approved", StringComparison.OrdinalIgnoreCase)) continue;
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
