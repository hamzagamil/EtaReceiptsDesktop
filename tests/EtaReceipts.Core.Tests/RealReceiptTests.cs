using EtaReceipts.Core;
using Xunit;

namespace EtaReceipts.Core.Tests;

/// <summary>
/// اختبار على إيصال حقيقي اتقبل Valid. الإيصال مش محطوط في الكود عشان فيه بيانات نشاطك؛
/// حط مسار ملف الـJSON بتاعه (اللي فيه rawDocument) في ETA_SAMPLE_RECEIPT وشغّل الاختبارات.
/// بيتأكد إن تطبيقنا بيطلّع نفس المستند حرف بحرف ونفس الـUUID لو أدخلنا نفس البيانات.
/// </summary>
public class RealReceiptTests
{
    [Fact]
    public void RebuildsARealValidReceiptExactly()
    {
        var path = Environment.GetEnvironmentVariable("ETA_SAMPLE_RECEIPT");
        if (string.IsNullOrEmpty(path) || !File.Exists(path)) return; // مفيش عينة: الاختبار بيعدي من غير ما يعمل حاجة
        var text = File.ReadAllText(path);
        var s = new AppSettings();
        var imported = ReceiptImport.ApplyTo(s, text);
        Assert.True(imported.UuidVerified);

        var doc = ReceiptImport.ReadDocument(text, out _);
        var header = (JObj)doc["header"]!;
        var lines = ((JArr)doc["itemData"]!).Items.Cast<JObj>().Select((o, i) =>
            imported.Items[i].ToLine(decimal.Parse(((JNum)o["quantity"]!).Raw, System.Globalization.CultureInfo.InvariantCulture))).ToList();
        var built = EtaReceiptBuilder.Build(s.ToSeller(),
            new ReceiptHeader(header.Str("receiptNumber"), header.Str("dateTimeIssued"), header.Str("previousUUID")),
            new Buyer(), ReceiptCalculator.Calculate(lines), ((JStr)doc["paymentMethod"]!).Value);

        Assert.Equal(imported.Uuid, built.Uuid);
        Assert.Equal(JsonWriter.Write(doc), built.Json);
    }
}
