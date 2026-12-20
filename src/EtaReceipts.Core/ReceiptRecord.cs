namespace EtaReceipts.Core;

/// <summary>إيصال اتصدر على الجهاز ده. المستند (DocumentJson) ما بيتغيرش بعد الإصدار أبداً.</summary>
public sealed class ReceiptRecord
{
    public string Uuid { get; set; } = "";
    public string PreviousUuid { get; set; } = "";
    public string ReceiptNumber { get; set; } = "";
    public string DateTimeIssuedUtc { get; set; } = "";
    public decimal TotalAmount { get; set; }
    public int LineCount { get; set; }
    public string Summary { get; set; } = "";
    public string DocumentJson { get; set; } = "";
    /// <summary>اسم ملف الـZIP اللي الإيصال اتصدر فيه، أو فاضي لو لسه.</summary>
    public string ExportedZip { get; set; } = "";
    public string ExportedAtUtc { get; set; } = "";

    public bool IsExported => ExportedZip.Length > 0;
}
