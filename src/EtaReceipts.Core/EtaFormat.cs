using System.Globalization;

namespace EtaReceipts.Core;

/// <summary>أي رقم أو تاريخ رايح للمصلحة بأرقام إنجليزي (0-9) مهما كانت لغة الويندوز.</summary>
public static class EtaFormat
{
    public static string ReceiptNumber(string prefix, long n) => prefix + n.ToString("000000", CultureInfo.InvariantCulture);

    /// <summary>وقت الإصدار بصيغة المصلحة: 2026-12-19T16:00:00Z</summary>
    public static string Utc(DateTimeOffset t) => t.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);

    public static bool HasOnlyLatinDigits(string text) => !text.Any(c => char.IsDigit(c) && c is < '0' or > '9');

    /// <summary>محتوى الـQR حسب Receipt Issuance FAQ.</summary>
    public static string QrContent(string portalBaseUrl, string uuid, string dateTimeIssuedUtc, decimal total, string issuerRin) =>
        $"{portalBaseUrl.TrimEnd('/')}/receipts/search/{uuid}/share/{dateTimeIssuedUtc}#Total:{Dec.Scale(total, 3).ToString(CultureInfo.InvariantCulture)},IssuerRIN:{issuerRin}";
}
