using System.Text.RegularExpressions;

namespace EtaReceipts.Core;

/// <summary>صنف في قايمة الأصناف بكوده المسجل عند المصلحة (GS1 أو EGS). السعر قبل الضريبة.</summary>
public sealed class CatalogItem
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..8];
    public string Name { get; set; } = "";
    public string ItemType { get; set; } = "EGS";
    public string ItemCode { get; set; } = "";
    public string InternalCode { get; set; } = "";
    public string UnitType { get; set; } = Defaults.UnitEach;
    public decimal UnitPrice { get; set; }
    public List<TaxRule> Taxes { get; set; } = [Defaults.Vat14];
    /// <summary>أسماء تانية للصنف بتتقال بالصوت، مفصولة بفاصلة. مثلاً: "بنادول احمر، بنادول اكسترا".</summary>
    public string VoiceAliases { get; set; } = "";
    /// <summary>أكواد الصنف عند الموردين (من فواتير المشتريات)، بالشكل TYPE:CODE ومفصولة بفاصلة.</summary>
    public string SupplierCodes { get; set; } = "";
    /// <summary>آخر سعر شراء للوحدة قبل الضريبة، من آخر فاتورة مستلمة.</summary>
    public decimal LastCost { get; set; }
    public string LastCostDate { get; set; } = "";

    public List<string> SupplierCodeList() =>
        SupplierCodes.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList();

    private static readonly Regex EgsPattern = new("^EG-[0-9]+-.+$");

    /// <summary>الحاجات الناقصة أو الغلط في الصنف، فاضية لو تمام.</summary>
    public List<string> Problems(string? sellerRin = null)
    {
        var p = new List<string>();
        var code = ItemCode.Trim();
        if (string.IsNullOrWhiteSpace(Name)) p.Add("اسم الصنف فاضي");
        if (code.Length == 0) p.Add($"كود الصنف ({ItemType}) فاضي");
        if (ItemType is not ("GS1" or "EGS")) p.Add("نوع الكود لازم يكون GS1 أو EGS");
        if (ItemType == "EGS" && code.Length > 0)
        {
            var rin = sellerRin?.Trim() ?? "";
            var prefix = rin.Length > 0 ? $"EG-{rin}-" : "EG-";
            if (!code.StartsWith(prefix, StringComparison.Ordinal) || code.Length <= prefix.Length || (rin.Length == 0 && !EgsPattern.IsMatch(code)))
                p.Add($"كود EGS لازم يكون بالشكل {(rin.Length > 0 ? prefix : "EG-رقم التسجيل-")}كودك");
        }
        if (ItemType == "GS1" && code.Length > 0 && !code.All(char.IsAsciiDigit)) p.Add("كود GS1 لازم يكون أرقام بس");
        if (string.IsNullOrWhiteSpace(UnitType)) p.Add("كود الوحدة فاضي");
        if (UnitPrice < 0) p.Add("السعر بالسالب");
        foreach (var dup in Taxes.GroupBy(t => t.TaxType).Where(g => g.Count() > 1)) p.Add($"نوع الضريبة {dup.Key} متكرر");
        return p;
    }

    public LineInput ToLine(decimal quantity, decimal discount = 0, string? sellerRin = null, decimal? unitPriceOverride = null)
    {
        var p = Problems(sellerRin);
        if (p.Count > 0) throw new InvalidOperationException($"الصنف \"{(string.IsNullOrWhiteSpace(Name) ? Id : Name)}\": " + string.Join("، ", p));
        return new LineInput(Name, string.IsNullOrWhiteSpace(InternalCode) ? Id : InternalCode, ItemType, ItemCode.Trim(), UnitType, quantity, unitPriceOverride ?? UnitPrice, discount, Taxes);
    }
}
