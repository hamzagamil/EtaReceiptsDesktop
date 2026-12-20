using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class ReceiptRow(ReceiptRecord r)
{
    public ReceiptRecord Record { get; } = r;
    public string Number => Record.ReceiptNumber;
    public string Date => DateTimeOffset.TryParse(Record.DateTimeIssuedUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var d)
        ? d.ToLocalTime().ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture) : Record.DateTimeIssuedUtc;
    public string Total => Num.Show(Record.TotalAmount);
    public string Summary => Record.Summary;
    public string State => Record.IsExported ? "في " + Record.ExportedZip : "لسه ما اتحطش في ZIP";
    public string UuidShort => Record.Uuid[..10] + "…";
}

public partial class ReceiptsViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly IUi _ui;

    public ObservableCollection<ReceiptRow> Rows { get; } = [];
    [ObservableProperty] private ReceiptRow? _selected;
    [ObservableProperty] private string _details = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _header = "";

    public ReceiptsViewModel(ReceiptBook book, IUi ui) { _book = book; _ui = ui; Refresh(); }

    public void Refresh()
    {
        Rows.Clear();
        foreach (var r in Enumerable.Reverse(_book.Receipts)) Rows.Add(new ReceiptRow(r));
        var pending = _book.Receipts.Count(r => !r.IsExported);
        Header = $"{_book.Receipts.Count} إيصال، منهم {pending} لسه ما اتحطوش في ZIP.";
    }

    partial void OnSelectedChanged(ReceiptRow? value)
    {
        if (value is null) { Details = ""; return; }
        var r = value.Record;
        var qr = EtaFormat.QrContent(_book.Settings.PortalUrl, r.Uuid, r.DateTimeIssuedUtc, r.TotalAmount, _book.Settings.Rin);
        Details = $"UUID: {r.Uuid}\npreviousUUID: {(r.PreviousUuid.Length == 0 ? "(فاضي)" : r.PreviousUuid)}\nرابط الـQR: {qr}\n\n{r.DocumentJson}";
    }

    [RelayCommand]
    private async Task CopyUuid()
    {
        if (Selected is null) return;
        await _ui.CopyAsync(Selected.Record.Uuid);
        Message = "اتنسخ الـUUID.";
    }

    [RelayCommand]
    private async Task CopyJson()
    {
        if (Selected is null) return;
        await _ui.CopyAsync(Selected.Record.DocumentJson);
        Message = "اتنسخ الـJSON.";
    }

    [RelayCommand]
    private void CheckChain()
    {
        var p = _book.CheckChain();
        Message = p.Count == 0 ? $"كل الإيصالات ({_book.Receipts.Count}) سليمة: الـUUID مطابق والسلسلة متصلة." : string.Join("\n", p);
    }
}
