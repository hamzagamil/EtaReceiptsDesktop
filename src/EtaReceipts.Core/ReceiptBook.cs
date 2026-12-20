namespace EtaReceipts.Core;

/// <summary>
/// دفتر الإيصالات: بيصدر الإيصال الجديد ويربطه بالسلسلة.
/// previousUUID لأي إيصال = UUID الإيصال اللي قبله على نفس السيريال.
/// أول إيصال هنا بيتربط بآخر إيصال طلع من الجهاز القديم (من الإعدادات).
/// </summary>
public sealed class ReceiptBook(DataStore store)
{
    public DataStore Store { get; } = store;
    public AppSettings Settings { get; private set; } = store.LoadSettings();
    public List<CatalogItem> Items { get; } = store.LoadItems();
    public List<ReceiptRecord> Receipts { get; } = store.LoadReceipts();
    public List<ReceivedInvoice> Received { get; } = store.LoadReceived();
    public void SaveReceived() => Store.SaveReceived(Received);
    public List<StockRow> Stock() => Purchases.Stock(Items, Received, Receipts);

    public Func<DateTimeOffset> Clock { get; set; } = () => DateTimeOffset.UtcNow;

    public void SaveSettings(AppSettings s) { Settings = s; Store.SaveSettings(s); }
    public void SaveItems() => Store.SaveItems(Items);
    public void SaveReceipts() => Store.SaveReceipts(Receipts);

    /// <summary>الـpreviousUUID اللي الإيصال الجاي هياخده.</summary>
    public string NextPreviousUuid() =>
        !Settings.ChainPreviousUuid ? "" : Receipts.Count > 0 ? Receipts[^1].Uuid : Settings.FirstPreviousUuid.Trim();

    public ReceiptRecord Issue(IReadOnlyList<LineInput> lines, Buyer buyer, string paymentMethod)
    {
        var problems = Settings.Problems();
        if (problems.Count > 0) throw new InvalidOperationException("كمّل الإعدادات الأول: " + string.Join("، ", problems));

        var number = EtaFormat.ReceiptNumber(Settings.ReceiptPrefix.Trim(), Settings.NextReceiptNumber);
        if (Receipts.Any(r => r.ReceiptNumber == number))
            throw new InvalidOperationException($"رقم الإيصال {number} اتستخدم قبل كده. غيّر رقم الإيصال الجاي في الإعدادات.");

        var issued = EtaFormat.Utc(Clock());
        var previous = NextPreviousUuid();
        var calc = ReceiptCalculator.Calculate(lines);
        var built = EtaReceiptBuilder.Build(Settings.ToSeller(), new ReceiptHeader(number, issued, previous), buyer, calc, paymentMethod);

        var record = new ReceiptRecord
        {
            Uuid = built.Uuid,
            PreviousUuid = previous,
            ReceiptNumber = number,
            DateTimeIssuedUtc = issued,
            TotalAmount = calc.TotalAmount,
            LineCount = calc.Lines.Count,
            Summary = string.Join("، ", calc.Lines.Select(l => $"{Dec.Strip(l.Input.Quantity)} × {l.Input.Description}")),
            DocumentJson = built.Json,
        };

        Receipts.Add(record);
        Settings.NextReceiptNumber++;
        Store.SaveReceipts(Receipts);
        Store.SaveSettings(Settings);
        return record;
    }

    public IReadOnlyList<ReceiptRecord> PendingExport() => Receipts.Where(r => !r.IsExported).ToList();

    /// <summary>يتأكد إن السلسلة سليمة: كل إيصال بيشاور على اللي قبله، والـUUID لسه زي ما اتحسب.</summary>
    public List<string> CheckChain()
    {
        var p = new List<string>();
        for (var i = 0; i < Receipts.Count; i++)
        {
            var r = Receipts[i];
            var doc = (JObj)JsonReader.Parse(r.DocumentJson);
            if (EtaReceiptBuilder.ComputeUuid(doc) != r.Uuid) p.Add($"{r.ReceiptNumber}: الـUUID مش مطابق للمستند");
            if (i > 0 && r.PreviousUuid.Length > 0 && r.PreviousUuid != Receipts[i - 1].Uuid) p.Add($"{r.ReceiptNumber}: previousUUID مش بيشاور على الإيصال اللي قبله");
        }
        return p;
    }
}
