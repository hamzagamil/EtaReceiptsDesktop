using System.IO.Compression;
using EtaReceipts.Core;
using Xunit;

namespace EtaReceipts.Core.Tests;

public class CoreTests
{
    private static readonly SellerProfile Seller = new("000000000", "اسم تجاري تجريبي", "0", "0000", "TEST-POS-1",
        new BranchAddress("القاهرة", "التجمع الخامس", "شارع تجريبي", "1"));

    private static List<LineInput> Lines() =>
    [
        new("تيراميسو 170 جم", "TIRA-170", "EGS", "EG-000000000-1", "EA", 3m, 85m, 0m, [Defaults.Vat14]),
        new("توصيل", "DLV", "EGS", "EG-000000000-2", "EA", 1m, 30m, 5m, [Defaults.Vat14]),
    ];

    [Fact]
    public void SerializationFollowsEtaRules()
    {
        var doc = J.Obj(
            ("issuer", J.Obj(("type", J.S("B")), ("id", J.S("113317713")))),
            ("totalAmount", new JNum("0.0")),
            ("taxableItems", J.A([J.Obj(("taxType", J.S("T1"))), J.Obj(("taxType", J.S("T2")))])));
        Assert.Equal(
            "\"ISSUER\"\"TYPE\"\"B\"\"ID\"\"113317713\"\"TOTALAMOUNT\"\"0.0\"" +
            "\"TAXABLEITEMS\"\"TAXABLEITEMS\"\"TAXTYPE\"\"T1\"\"TAXABLEITEMS\"\"TAXTYPE\"\"T2\"",
            EtaSerializer.Serialize(doc));
    }

    [Fact]
    public void Totals()
    {
        var r = ReceiptCalculator.Calculate(Lines());
        Assert.Equal("285.00", JNum.Of(r.TotalSales).Raw);
        Assert.Equal("280.00", JNum.Of(r.NetAmount).Raw);
        Assert.Equal("39.20", JNum.Of(r.TaxTotals.Single(t => t.Key == "T1").Value).Raw);
        Assert.Equal("319.20", JNum.Of(r.TotalAmount).Raw);
    }

    [Fact]
    public void UuidIsSha256OfSerializedReceiptWithEmptyUuid()
    {
        var built = EtaReceiptBuilder.Build(Seller, new ReceiptHeader("R-1", "2026-12-19T16:00:00Z", ""), new Buyer(), ReceiptCalculator.Calculate(Lines()));
        Assert.Equal(64, built.Uuid.Length);
        Assert.True(AppSettings.IsUuid(built.Uuid));
        Assert.Contains("\"UUID\"\"\"", built.Serialized);
        Assert.Equal(built.Uuid, EtaReceiptBuilder.ComputeUuid(built.Document));
        var reparsed = (JObj)JsonReader.Parse(built.Json);
        Assert.Equal(built.Json, JsonWriter.Write(reparsed));
        Assert.Equal(built.Uuid, EtaReceiptBuilder.ComputeUuid(reparsed));
        Assert.Contains("\"quantity\":3,", built.Json);
        Assert.Contains("\"unitPrice\":85,", built.Json);
        Assert.Contains("\"rate\":14}", built.Json);
        Assert.Contains("\"floor\":null", built.Json);
        Assert.EndsWith("\"contractor\":{},\"beneficiary\":{}}", built.Json);
        Assert.Contains("\"deviceSerialNumber\":\"TEST-POS-1\"", built.Json);
    }

    [Fact]
    public void SerializedTextShape()
    {
        var built = EtaReceiptBuilder.Build(Seller, new ReceiptHeader("R-1", "2026-12-19T16:00:00Z", ""), new Buyer(), ReceiptCalculator.Calculate(Lines()));
        Assert.StartsWith("\"HEADER\"\"DATETIMEISSUED\"\"2026-12-19T16:00:00Z\"\"RECEIPTNUMBER\"\"R-1\"\"UUID\"\"\"\"PREVIOUSUUID\"\"\"", built.Serialized);
        Assert.Contains("\"ITEMDATA\"\"ITEMDATA\"\"TAXABLEITEMS\"\"TAXABLEITEMS\"\"TAXTYPE\"\"T1\"", built.Serialized);
        Assert.Contains("\"COMMERCIALDISCOUNTDATA\"\"COMMERCIALDISCOUNTDATA\"\"AMOUNT\"\"5\"", built.Serialized);
        Assert.Contains("\"FLOOR\"\"null\"", built.Serialized);
    }

    [Fact]
    public void LatinDigitsEvenWithArabicCulture()
    {
        var old = Thread.CurrentThread.CurrentCulture;
        try
        {
            Thread.CurrentThread.CurrentCulture = new System.Globalization.CultureInfo("ar-EG");
            Assert.Equal("D-000042", EtaFormat.ReceiptNumber("D-", 42));
            Assert.Equal("2026-12-19T16:00:00Z", EtaFormat.Utc(new DateTimeOffset(2026, 12, 19, 18, 0, 0, TimeSpan.FromHours(2))));
            var built = EtaReceiptBuilder.Build(Seller, new ReceiptHeader("R-1", "2026-12-19T16:00:00Z", ""), new Buyer(), ReceiptCalculator.Calculate(Lines()));
            Assert.True(EtaFormat.HasOnlyLatinDigits(built.Json.Replace("٠", "")));
            Assert.Contains("\"totalAmount\":319.2,", built.Json);
        }
        finally { Thread.CurrentThread.CurrentCulture = old; }
    }

    [Fact]
    public void EgsCodeMustCarryRin()
    {
        var item = new CatalogItem { Name = "تيراميسو", ItemType = "EGS", ItemCode = "EG-123-1", UnitPrice = 85 };
        Assert.Empty(item.Problems("123"));
        Assert.NotEmpty(item.Problems("999"));
        Assert.NotEmpty(new CatalogItem { Name = "x", ItemType = "GS1", ItemCode = "12a" }.Problems());
    }
}

public class BookAndPackagingTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "eta-tests-" + Guid.NewGuid().ToString("N"));
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    private static readonly string OldLast = new('a', 64);

    private ReceiptBook Book()
    {
        var store = new DataStore(Path.Combine(_dir, "data"));
        var book = new ReceiptBook(store);
        book.SaveSettings(new AppSettings
        {
            Rin = "123456789", CompanyTradeName = "Tira House", DeviceSerialNumber = "TEST-SERIAL-1", BranchCode = "0", ActivityCode = "1071",
            Governate = "القاهرة", RegionCity = "التجمع", Street = "شارع 90", BuildingNumber = "5",
            FirstPreviousUuid = OldLast,
        });
        return book;
    }

    private static LineInput Line(decimal q = 1) => new("تيراميسو", "T1", "EGS", "EG-123456789-1", "EA", q, 85m, 0m, [Defaults.Vat14]);

    [Fact]
    public void ChainStartsFromOldDeviceAndContinues()
    {
        var book = Book();
        var t = new DateTimeOffset(2026, 12, 20, 10, 0, 0, TimeSpan.Zero);
        book.Clock = () => t;
        var r1 = book.Issue([Line()], new Buyer(), PaymentMethods.Cash);
        var r2 = book.Issue([Line(2)], new Buyer(), PaymentMethods.Cash);
        Assert.Equal(OldLast, r1.PreviousUuid);
        Assert.Equal(r1.Uuid, r2.PreviousUuid);
        Assert.Equal("D-000001", r1.ReceiptNumber);
        Assert.Equal("D-000002", r2.ReceiptNumber);
        Assert.Contains("\"deviceSerialNumber\":\"TEST-SERIAL-1\"", r1.DocumentJson);
        Assert.Contains($"\"previousUUID\":\"{OldLast}\"", r1.DocumentJson);
        Assert.Empty(book.CheckChain());

        // بعد إعادة الفتح الدفتر يكمل من نفس المكان
        var again = new ReceiptBook(book.Store);
        Assert.Equal(2, again.Receipts.Count);
        Assert.Equal(r2.Uuid, again.NextPreviousUuid());
        Assert.Equal(3, again.Settings.NextReceiptNumber);
    }

    [Fact]
    public void ChainingCanBeTurnedOffAndBadUuidIsRefused()
    {
        var book = Book();
        var s = book.Settings;
        s.FirstPreviousUuid = "not-a-uuid";
        book.SaveSettings(s);
        Assert.Throws<InvalidOperationException>(() => book.Issue([Line()], new Buyer(), PaymentMethods.Cash));
        s.FirstPreviousUuid = "";
        book.SaveSettings(s);
        Assert.Equal("", book.Issue([Line()], new Buyer(), PaymentMethods.Cash).PreviousUuid);
        s.ChainPreviousUuid = false;
        book.SaveSettings(s);
        Assert.Equal("", book.Issue([Line()], new Buyer(), PaymentMethods.Cash).PreviousUuid);
        Assert.Empty(book.CheckChain());
    }

    [Fact]
    public void SplitsWithinLimitsAndKeepsOrder()
    {
        var book = Book();
        for (var i = 0; i < 23; i++) book.Issue([Line()], new Buyer(), PaymentMethods.Cash);
        var limits = new UploadLimits(MaxFilesPerZip: 2, MaxReceiptsPerFile: 5);
        var zips = SubmissionPackager.Export(book.Receipts, Path.Combine(_dir, "out"), DateTimeOffset.Now, limits);
        // 23 إيصال ÷ 5 = 5 ملفات ÷ 2 = 3 ZIP
        Assert.Equal(3, zips.Count);
        Assert.Equal(23, zips.Sum(z => z.ReceiptCount));
        var order = zips.SelectMany(z => z.Files).SelectMany(f => f.Receipts).Select(r => r.Uuid).ToList();
        Assert.Equal(book.Receipts.Select(r => r.Uuid), order);

        using var zip = ZipFile.OpenRead(zips[0].Path);
        Assert.Equal(["submission-001.json", "submission-002.json"], zip.Entries.Select(e => e.FullName));
        using var reader = new StreamReader(zip.Entries[0].Open());
        var root = (JObj)JsonReader.Parse(reader.ReadToEnd());
        var receipts = ((JArr)root["receipts"]!).Items.Cast<JObj>().ToList();
        Assert.Equal(5, receipts.Count);
        Assert.Equal(book.Receipts[0].Uuid, EtaReceiptBuilder.ComputeUuid(receipts[0]));
    }

    [Fact]
    public void RespectsFileSizeLimit()
    {
        var book = Book();
        for (var i = 0; i < 10; i++) book.Issue([Line()], new Buyer(), PaymentMethods.Cash);
        var one = System.Text.Encoding.UTF8.GetByteCount(book.Receipts[0].DocumentJson);
        var limits = new UploadLimits(MaxFileBytes: one * 3 + 100);
        var files = SubmissionPackager.SplitIntoFiles(book.Receipts, limits);
        Assert.All(files, f => Assert.True(f.Bytes <= limits.MaxFileBytes));
        Assert.Equal(10, files.Sum(f => f.Receipts.Count));
        Assert.True(files.Count >= 4);
    }

    [Fact]
    public void DefaultLimitsFitOnePageOfReceipts()
    {
        var book = Book();
        for (var i = 0; i < 1200; i++) book.Issue([Line()], new Buyer(), PaymentMethods.Cash);
        var files = SubmissionPackager.SplitIntoFiles(book.Receipts, new UploadLimits());
        Assert.All(files, f => Assert.True(f.Receipts.Count <= 500 && f.Bytes <= 2560 * 1024));
        Assert.Equal(1200, files.Sum(f => f.Receipts.Count));
    }
}

public class PortalCodesTests
{
    [Fact]
    public void ParsesDocumentedShapeAndAddsOnlyNewApprovedCodes()
    {
        const string page = """
        [{"codeTypeName":"EGS","itemCode":"EG-123-1","codeName":"Tiramisu","description":"تيراميسو","status":"Approved","active":true},
         {"codeTypeName":"GS1","itemCode":"6221000000034","codeName":"Alkapress","description":"","status":"Approved","active":true},
         {"codeTypeName":"EGS","itemCode":"EG-123-2","codeName":"Old","description":"","status":"Rejected","active":true},
         {"codeTypeName":"EGS","itemCode":"EG-123-3","codeName":"Off","description":"","status":"Approved","active":false}]
        """;
        var (codes, pages) = PortalCodes.Parse(page);
        Assert.Equal(4, codes.Count);
        Assert.Null(pages);
        var items = new List<CatalogItem> { new() { Name = "موجود", ItemType = "GS1", ItemCode = "6221000000034", UnitPrice = 108, UnitType = "BOX" } };
        var added = PortalCodes.Merge(items, codes);
        Assert.Single(added);
        Assert.Equal("تيراميسو", added[0].Name);
        Assert.Equal(0m, added[0].UnitPrice);
        Assert.Equal(108m, items[0].UnitPrice);
        Assert.Empty(PortalCodes.Merge(items, codes));
    }

    [Fact]
    public void ParsesWrappedShapeWithPages()
    {
        var (codes, pages) = PortalCodes.Parse("""{"result":[{"codeTypeName":"EGS","itemCode":"EG-1-1","codeName":"x"}],"metadata":{"totalPages":3,"totalCount":250}}""");
        Assert.Single(codes);
        Assert.Equal(3, pages);
    }
}

public class PortalCodesShapeTests
{
    [Fact]
    public void PublishedCodesShapeAndOtherWrappers()
    {
        var (codes, pages) = PortalCodes.Parse("""{"data":{"items":[{"CodeLookupValue":"EG-1-9","codeNameSecondaryLang":"صنف","codeTypeNamePrimaryLang":"EGS","active":true}]},"totalPages":12}""");
        Assert.Single(codes);
        Assert.Equal("EG-1-9", codes[0].ItemCode);
        Assert.Equal("EGS", codes[0].CodeType);
        Assert.Equal("صنف", codes[0].Name);
        Assert.Equal(12, pages);
    }
}

public class AudioConversionTests
{
    [Fact]
    public void ResamplesStereo48kTo16kMonoWav()
    {
        var rate = 48000; var secs = 2;
        var data = new float[rate * secs * 2];
        for (var i = 0; i < rate * secs; i++) { var v = (float)Math.Sin(2 * Math.PI * 440 * i / rate) * 0.5f; data[2 * i] = v; data[2 * i + 1] = v; }
        var wav = EtaReceipts.Voice.AudioFile.ToWav16kMono(data, rate, 2);
        using var r = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
        Assert.Equal(16000, r.WaveFormat.SampleRate);
        Assert.Equal(1, r.WaveFormat.Channels);
        Assert.Equal(16, r.WaveFormat.BitsPerSample);
        Assert.InRange(r.TotalTime.TotalSeconds, 1.95, 2.05);
    }
}

public class MicConversionTests
{
    [Fact]
    public void FloatStereo48kBytesBecome16kMono()
    {
        var f = NAudio.Wave.WaveFormat.CreateIeeeFloatWaveFormat(48000, 2);
        var bytes = new byte[48000 * 2 * 4]; // ثانية
        for (var i = 0; i < 48000; i++)
        {
            var v = (float)Math.Sin(2 * Math.PI * 440 * i / 48000) * 0.5f;
            BitConverter.GetBytes(v).CopyTo(bytes, i * 8);
            BitConverter.GetBytes(v).CopyTo(bytes, i * 8 + 4);
        }
        var samples = EtaReceipts.Voice.MicRecorder.ToFloats(bytes, f);
        Assert.Equal(96000, samples.Length);
        Assert.InRange(samples.Max(), 0.49f, 0.51f);
        var wav = EtaReceipts.Voice.AudioFile.ToWav16kMono(samples, 48000, 2);
        using var r = new NAudio.Wave.WaveFileReader(new MemoryStream(wav));
        Assert.Equal(16000, r.WaveFormat.SampleRate);
        Assert.InRange(r.TotalTime.TotalSeconds, 0.95, 1.05);
    }

    [Fact]
    public void Pcm16Bytes()
    {
        var f = new NAudio.Wave.WaveFormat(44100, 16, 1);
        var bytes = new byte[] { 0x00, 0x40, 0x00, 0xC0 };
        var s = EtaReceipts.Voice.MicRecorder.ToFloats(bytes, f);
        Assert.Equal(0.5f, s[0], 3);
        Assert.Equal(-0.5f, s[1], 3);
    }
}
