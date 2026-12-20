using EtaReceipts.Core;
using Xunit;
using Xunit.Abstractions;

namespace EtaReceipts.Core.Tests;

public class VoiceParserTests(ITestOutputHelper output)
{
    private static readonly List<CatalogItem> Catalog =
    [
        new() { Name = "الكابريس 10 ملج 30 اقراص محلي 1 صندوق مربع", ItemType = "GS1", ItemCode = "6221000000034", UnitType = "BOX", UnitPrice = 108, Taxes = [] },
        new() { Name = "بنادول اكسترا 24 قرص", ItemType = "GS1", ItemCode = "1", UnitPrice = 0, Taxes = [] },
        new() { Name = "بنادول ادفانس 24 قرص", ItemType = "GS1", ItemCode = "2", UnitPrice = 60, Taxes = [] },
        new() { Name = "كونكور 5 ملج", ItemType = "GS1", ItemCode = "3", UnitPrice = 0, Taxes = [], VoiceAliases = "كونكور خمسة" },
        new() { Name = "تيراميسو 170 جم", ItemType = "EGS", ItemCode = "EG-1-1", UnitPrice = 85, Taxes = [Defaults.Vat14] },
    ];

    private VoiceResult P(string s)
    {
        var r = VoiceParser.Parse(s, Catalog);
        output.WriteLine(s + " → " + r.Normalized);
        foreach (var l in r.Lines) output.WriteLine($"  {l.Item.Name} x{l.Quantity} @ {l.UnitPrice}");
        foreach (var p in r.Problems) output.WriteLine("  ! " + p);
        foreach (var n in r.Notes) output.WriteLine("  - " + n);
        return r;
    }

    [Fact]
    public void QuantityBeforeItemAndPriceAfterWithBa()
    {
        var r = P("اتنين كابريس بمية وتمانية جنيه، وعلبة بنادول ادفانس بخمسين");
        Assert.Equal(2, r.Lines.Count);
        Assert.Equal(2m, r.Lines[0].Quantity);
        Assert.Equal(108m, r.Lines[0].UnitPrice);
        Assert.Equal("بنادول ادفانس 24 قرص", r.Lines[1].Item.Name);
        Assert.Equal(1m, r.Lines[1].Quantity);
        Assert.Equal(50m, r.Lines[1].UnitPrice);
        Assert.Empty(r.Problems);
    }

    [Fact]
    public void NumbersWithoutCommasDoNotMerge()
    {
        // "مية وتمانية" سعر، و"اتنين" بعدها كمية للصنف اللي بعدها
        var r = P("كابريس بمية وتمانية واتنين بنادول ادفانس بستين");
        Assert.Equal(2, r.Lines.Count);
        Assert.Equal(108m, r.Lines[0].UnitPrice);
        Assert.Equal(2m, r.Lines[1].Quantity);
        Assert.Equal(60m, r.Lines[1].UnitPrice);
    }

    [Fact]
    public void DigitsArabicIndicAndAttached()
    {
        var r = P("٣ تيراميسو ب85 و كونكور ب١٢٠.٥");
        Assert.Equal(3m, r.Lines[0].Quantity);
        Assert.Equal(85m, r.Lines[0].UnitPrice);
        Assert.Equal(120.5m, r.Lines[1].UnitPrice);
    }

    [Fact]
    public void CompoundEgyptianNumbers()
    {
        var r = P("كونكور بميتين وخمسة وسبعين جنيه ونص");
        Assert.Equal(275.5m, r.Lines[0].UnitPrice);
        r = P("كونكور بالف وتلتمية");
        Assert.Equal(1300m, r.Lines[0].UnitPrice);
        r = P("خمستاشر كونكور بتلاتين");
        Assert.Equal(15m, r.Lines[0].Quantity);
    }

    [Fact]
    public void MissingPriceWarnsAndCatalogPriceFillsIn()
    {
        var r = P("علبتين بنادول اكسترا وكابريس");
        Assert.Equal(2m, r.Lines[0].Quantity);
        Assert.Null(r.Lines[0].UnitPrice);
        Assert.Contains(r.Problems, p => p.Contains("اتضاف من غير سعر"));
        Assert.Equal(108m, r.Lines[1].UnitPrice);
        Assert.Contains(r.Notes, n => n.Contains("خدت سعر القايمة"));
        Assert.Single(r.Ready);
    }

    [Fact]
    public void AmbiguousNameWarns()
    {
        var r = P("بنادول بخمسين");
        Assert.Empty(r.Lines);
        Assert.Contains(r.Problems, p => p.Contains("ممكن يكون"));
    }

    [Fact]
    public void UnknownWordsWarn()
    {
        var r = P("اتنين فولتارين بتلاتين وكابريس");
        Assert.Contains(r.Problems, p => p.Contains("فولتارين"));
        Assert.Single(r.Lines);
    }

    [Fact]
    public void TotalPriceIsDetected()
    {
        var r = P("تلاتة تيراميسو بميتين خمسة وخمسين");
        Assert.Equal(3m, r.Lines[0].Quantity);
        Assert.Equal(85m, r.Lines[0].UnitPrice);
    }

    [Fact]
    public void AliasAndQuantityAfterItem()
    {
        var r = P("كونكور خمسة عدد تلاتة بتسعين");
        Assert.Equal(3m, r.Lines[0].Quantity);
        Assert.Equal(90m, r.Lines[0].UnitPrice);
    }

    [Fact]
    public void FuzzyNameFromSpeech()
    {
        var r = P("اتنين الكابرس بمية وتمنية");
        Assert.Equal("6221000000034", r.Lines[0].Item.ItemCode);
        Assert.Equal(108m, r.Lines[0].UnitPrice);
    }
}

public class VoiceParserPharmacyTests(ITestOutputHelper output)
{
    private static readonly List<CatalogItem> Catalog =
    [
        new() { Name = "دواء دوسباتلين ريتارد 200 مجم", ItemType = "GS1", ItemCode = "10", UnitPrice = 0, Taxes = [] },
        new() { Name = "لاري برو 20 اقراص استحلاب كأقراص مطهرة ومعالجة لـ التهابات الفم والحلق واللوزتين 1 عدد", ItemType = "GS1", ItemCode = "11", UnitPrice = 0, Taxes = [] },
        new() { Name = "أدوية، فيوسيكورت كريم 20جم 25 % (س.ج2)", ItemType = "GS1", ItemCode = "12", UnitPrice = 0, Taxes = [] },
    ];

    private VoiceResult P(string s)
    {
        var r = VoiceParser.Parse(s, Catalog);
        output.WriteLine(s + " → " + r.Normalized);
        output.WriteLine($"  customer={r.CustomerName} mobile={r.CustomerMobile}");
        foreach (var l in r.Lines) output.WriteLine($"  {l.Item.Name} x{l.Quantity} @ {l.UnitPrice}");
        foreach (var p in r.Problems) output.WriteLine("  ! " + p);
        foreach (var n in r.Notes) output.WriteLine("  - " + n);
        return r;
    }

    [Fact]
    public void CustomerNameUnitWordsAndPriceAfterThem()
    {
        var r = P("اسم العميل احمد هشام، اسم الدوا دوسباتلين ريتارد 200 مجم اقراص سعر 22، ولاري برو 20 اقراص بسعر خمسين جنيه");
        Assert.Equal("احمد هشام", r.CustomerName);
        Assert.Equal(2, r.Lines.Count);
        Assert.Equal("10", r.Lines[0].Item.ItemCode);
        Assert.Equal(1m, r.Lines[0].Quantity);
        Assert.Equal(22m, r.Lines[0].UnitPrice);
        Assert.Equal("11", r.Lines[1].Item.ItemCode);
        Assert.Equal(50m, r.Lines[1].UnitPrice);
        Assert.DoesNotContain(r.Problems, p => p.Contains("ما عرفتش"));
    }

    [Fact]
    public void MissingPriceStillReturnsLineAndPhoneIsRead()
    {
        var r = P("العميل منى، موبايل 0100 123 4567، علبتين دوسباتلين ريتارد، وفيوسيكورت كريم بتلاتين");
        Assert.Equal("منى", r.CustomerName);
        Assert.Equal("01001234567", r.CustomerMobile);
        Assert.Equal(2, r.Lines.Count);
        Assert.Equal(2m, r.Lines[0].Quantity);
        Assert.Null(r.Lines[0].UnitPrice);
        Assert.Contains(r.Problems, p => p.Contains("اتضاف من غير سعر"));
        Assert.Equal(30m, r.Lines[1].UnitPrice);
    }
}
