using EtaReceipts.Core;
using Xunit;

namespace EtaReceipts.Core.Tests;

public class PurchasesTests
{
    private const string SearchPage = """
    {"result":[
      {"uuid":"U1","internalId":"INV-1","typeName":"I","issuerId":"200","issuerName":"مورد أ","dateTimeIssued":"2026-11-02T10:00:00Z","total":228.0,"status":"Valid"},
      {"uuid":"U2","internalId":"CN-1","typeName":"C","issuerId":"200","issuerName":"مورد أ","dateTimeIssued":"2026-11-05T10:00:00Z","total":22.8,"status":"Valid"},
      {"uuid":"U3","internalId":"INV-2","typeName":"I","issuerId":"300","issuerName":"مورد ب","dateTimeIssued":"2026-11-06T10:00:00Z","total":50,"status":"Cancelled"}
    ],"metadata":{"continuationToken":"abc"}}
    """;

    private static string Raw(string type, params (string Code, decimal Qty, decimal Cost)[] lines)
    {
        var ls = string.Join(",", lines.Select(l =>
            $$"""{"description":"صنف {{l.Code}}","itemType":"GS1","itemCode":"{{l.Code}}","unitType":"EA","quantity":{{l.Qty}},"unitValue":{"currencySold":"EGP","amountEGP":{{l.Cost}}},"total":1}"""));
        return "{\"uuid\":\"x\",\"status\":\"valid\",\"document\":{\"documentType\":\"" + type +
               "\",\"issuer\":{\"id\":\"200\",\"name\":\"مورد أ\"},\"invoiceLines\":[" + ls + "]}}";
    }

    [Fact]
    public void ParsesSearchPageAndToken()
    {
        var (items, token, _) = Purchases.ParseSearch(SearchPage);
        Assert.Equal(3, items.Count);
        Assert.Equal("abc", token);
        Assert.Equal("c", items[1].DocumentType);
        Assert.Equal(-1, items[1].QuantitySign);
        Assert.False(items[2].IsValid);
        Assert.Null(Purchases.ParseSearch("""{"result":[],"metadata":{"continuationToken":"EndofResultSet"}}""").ContinuationToken);
    }

    [Fact]
    public void DocumentAsStringOrObject()
    {
        var inv = new ReceivedInvoice { Uuid = "U1", Status = "Valid" };
        Purchases.FillFromDocument(inv, Raw("I", ("6221000000017", 10, 20)));
        Assert.True(inv.HasLines);
        Assert.Equal(20m, inv.Lines[0].UnitCostEgp);

        var inner = """{"documentType":"I","invoiceLines":[{"description":"x","itemType":"EGS","itemCode":"EG-200-1","unitType":"EA","quantity":2,"unitValue":{"amountEGP":5}}]}""";
        var asString = "{\"document\":" + System.Text.Json.JsonSerializer.Serialize(inner) + "}";
        var inv2 = new ReceivedInvoice { Uuid = "U9", Status = "Valid" };
        Purchases.FillFromDocument(inv2, asString);
        Assert.Equal("EGS:EG-200-1", inv2.Lines.Single().Key);
    }

    [Fact]
    public void MergeAddsNewItemsUpdatesCostAndComputesStock()
    {
        var existing = new CatalogItem { Name = "بنادول", ItemType = "GS1", ItemCode = "6221000000017", UnitPrice = 30, LastCost = 18 };
        var items = new List<CatalogItem> { existing };
        var (summaries, _, _) = Purchases.ParseSearch(SearchPage);
        Purchases.FillFromDocument(summaries[0], Raw("I", ("6221000000017", 10, 20), ("6221000000024", 5, 7)));
        Purchases.FillFromDocument(summaries[1], Raw("C", ("6221000000017", 2, 20)));
        Purchases.FillFromDocument(summaries[2], Raw("I", ("6221000000031", 99, 1))); // Cancelled: ما يتحسبش

        var (added, updated) = Purchases.MergeIntoCatalog(items, summaries);
        Assert.Single(added);
        Assert.Equal("6221000000024", added[0].ItemCode);
        Assert.Equal(0m, added[0].UnitPrice);
        Assert.Contains(existing, updated);
        Assert.Equal(20m, existing.LastCost);
        Assert.Equal(30m, existing.UnitPrice); // سعر البيع ما بيتغيرش

        // إيصال باع 3 بنادول
        var receipt = new ReceiptRecord { DocumentJson = """{"itemData":[{"itemType":"GS1","itemCode":"6221000000017","quantity":3}]}""" };
        var stock = Purchases.Stock(items, summaries, [receipt]);
        var p = stock.Single(s => s.Item == existing);
        Assert.Equal(8m, p.Received); // 10 - 2 مرتجع
        Assert.Equal(3m, p.Sold);
        Assert.Equal(5m, p.Remaining);
        Assert.DoesNotContain(stock, s => s.Key.EndsWith("6221000000031"));

        // جلب تاني لنفس الفواتير ما يضيفش حاجة
        var again = Purchases.MergeIntoCatalog(items, summaries);
        Assert.Empty(again.Added);
    }

    [Fact]
    public void SupplierEgsCodeLinksAfterRename()
    {
        var inv = new ReceivedInvoice { Uuid = "A", Status = "Valid" };
        Purchases.FillFromDocument(inv, """{"document":{"invoiceLines":[{"description":"كريم","itemType":"EGS","itemCode":"EG-200-77","quantity":4,"unitValue":{"amountEGP":10}}]}}""");
        var items = new List<CatalogItem>();
        Purchases.MergeIntoCatalog(items, [inv]);
        items[0].ItemCode = "EG-100-77"; // المستخدم غيّره لكوده هو
        Assert.Empty(Purchases.MergeIntoCatalog(items, [inv]).Added);
        Assert.Equal(4m, Purchases.Stock(items, [inv], []).Single().Received);
    }

    [Fact]
    public void SearchResultsWrappedInSource()
    {
        var json = """{"result":[{"publicUrl":"u","index":"mcs","id":"D1","source":{"uuid":"D1","internalId":"9","typeName":"I","issuerId":"513135154","issuerName":"فارما","total":10.5,"status":"Valid"}}],"metadata":{"continuationToken":"EndofResultSet"}}""";
        var (items, token, _) = Purchases.ParseSearch(json);
        Assert.Equal("D1", items.Single().Uuid);
        Assert.Equal("513135154", items[0].IssuerId);
        Assert.True(items[0].IsValid);
        Assert.Null(token);
    }

    [Fact]
    public void XmlDocumentAsString()
    {
        var xml = "<document><documentType>I</documentType><issuer><id>200205765</id><name>Ibnsina Pharma</name></issuer><invoiceLines>" +
                  "<invoiceLine><description>دواء</description><itemType>GS1</itemType><itemCode>6221000000017</itemCode><unitType>BOX</unitType>" +
                  "<quantity>3</quantity><unitValue><currencySold>EGP</currencySold><amountEGP>12.5</amountEGP></unitValue></invoiceLine></invoiceLines></document>";
        var inv = new ReceivedInvoice { Uuid = "K1", Status = "Valid" };
        Purchases.FillFromDocument(inv, "{\"document\":" + System.Text.Json.JsonSerializer.Serialize(xml) + "}");
        var l = inv.Lines.Single();
        Assert.Equal(3m, l.Quantity);
        Assert.Equal(12.5m, l.UnitCostEgp);
        Assert.Equal("Ibnsina Pharma", inv.IssuerName);
    }

    [Fact]
    public void DiscountLinesAreNotStock()
    {
        var cn = new ReceivedInvoice { Uuid = "C1", Status = "Valid", DocumentType = "c" };
        Purchases.FillFromDocument(cn, """{"document":{"invoiceLines":[{"description":"خصم تعجيل دفع","itemType":"EGS","itemCode":"EG-513135154-10007592","quantity":1,"unitValue":{"amountEGP":131.858}}]}}""");
        var items = new List<CatalogItem>();
        Assert.Empty(Purchases.MergeIntoCatalog(items, [cn]).Added);
        Assert.Empty(Purchases.Stock(items, [cn], []));
    }

    [Fact]
    public void WindowsAreAtMost30Days()
    {
        var w = Purchases.Windows(new DateTime(2026, 1, 1), new DateTime(2026, 3, 15));
        Assert.Equal(3, w.Count);
        Assert.All(w, x => Assert.True((x.To - x.From).TotalDays <= 30));
        Assert.Equal(new DateTime(2026, 3, 15), w[^1].To);
    }
}
