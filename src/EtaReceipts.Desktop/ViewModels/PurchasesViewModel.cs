using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;
using EtaReceipts.Uploader;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class InvoiceRow(ReceivedInvoice i)
{
    public ReceivedInvoice Invoice { get; } = i;
    public string Date => DateTimeOffset.TryParse(Invoice.DateTimeIssued, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var d)
        ? d.ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : Invoice.DateTimeIssued;
    public string Supplier => Invoice.IssuerName.Length > 0 ? Invoice.IssuerName : Invoice.IssuerId;
    public string Number => Invoice.InternalId;
    public string Kind => Invoice.QuantitySign switch { -1 => "مرتجع (إشعار دائن)", 0 => "إشعار مدين", _ => "فاتورة" };
    public string Total => Num.Show(Invoice.Total);
    public string State => Invoice.Status + (Invoice.HasLines ? $"، {Invoice.Lines.Count} صنف" : "، السطور لسه ما اتجابتش");
}

public sealed class StockLine(StockRow r)
{
    public string Name => r.Name;
    public string Code => r.Key.Replace(":", " ");
    public string Received => Dec.Strip(r.Received).ToString(CultureInfo.InvariantCulture);
    public string Sold => Dec.Strip(r.Sold).ToString(CultureInfo.InvariantCulture);
    public string Remaining => Dec.Strip(r.Remaining).ToString(CultureInfo.InvariantCulture);
    public bool Negative => r.Remaining < 0;
    public string Note => r.Received < 0 ? "مرتجع للمورد من غير فاتورة شراء في الفترة اللي اتجابت: هات الفواتير من تاريخ أقدم"
        : r.Item is null ? "مش في قايمة الأصناف" : r.Item.Problems().Count > 0 ? "الصنف ناقصه بيانات للبيع" : "";
}

/// <summary>الفواتير المستلمة من البوابة (المشتريات)، والمخزون: المستلم ناقص المباع في الإيصالات.</summary>
public partial class PurchasesViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly PortalUploader _uploader;
    private readonly Func<Task> _openPortal;
    private CancellationTokenSource? _cts;
    public Action? ItemsChanged { get; set; }

    public ObservableCollection<InvoiceRow> Invoices { get; } = [];
    public ObservableCollection<StockLine> Stock { get; } = [];
    [ObservableProperty] private string _fromDateText = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _summary = "";
    [ObservableProperty] private string _stockSummary = "";
    [ObservableProperty] private bool _onlyInStock = true;
    [ObservableProperty] private bool _busy;

    partial void OnOnlyInStockChanged(bool value) => RefreshStock();

    public PurchasesViewModel(ReceiptBook book, PortalUploader uploader, Func<Task> openPortal)
    {
        _book = book; _uploader = uploader; _openPortal = openPortal;
        _uploader.Trace ??= Log.Info;
        FromDateText = DefaultFrom().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        Refresh();
    }

    /// <summary>أول مرة: أول السنة. بعد كده: آخر جلب ناقص 3 أيام (عشان الفواتير اللي اتأخرت أو اتلغت).</summary>
    private DateTime DefaultFrom() =>
        _book.Received.Count > 0 && DateTimeOffset.TryParse(_book.Settings.LastReceivedSyncUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var last)
            ? last.UtcDateTime.Date.AddDays(-3)
            : new DateTime(DateTime.Today.Year, 1, 1);

    public void Refresh()
    {
        Invoices.Clear();
        foreach (var i in _book.Received.OrderByDescending(x => x.DateTimeIssued, StringComparer.Ordinal)) Invoices.Add(new InvoiceRow(i));
        var valid = _book.Received.Where(i => i.IsValid).ToList();
        Summary = _book.Received.Count == 0
            ? "لسه ما اتجابتش فواتير مستلمة."
            : $"{_book.Received.Count} مستند مستلم، منهم {valid.Count} Valid بإجمالي {Num.Show(valid.Sum(i => i.QuantitySign == -1 ? -i.Total : i.Total))} ج."
              + (_book.Settings.LastReceivedSyncUtc.Length > 0 ? $" آخر جلب: {_book.Settings.LastReceivedSyncUtc}" : "");
        RefreshStock();
    }

    private void RefreshStock()
    {
        var rows = _book.Stock();
        Stock.Clear();
        foreach (var r in rows.Where(r => !OnlyInStock || r.Remaining != 0).OrderByDescending(r => r.Remaining)) Stock.Add(new StockLine(r));
        var left = rows.Where(r => r.Remaining > 0).ToList();
        StockSummary = rows.Count == 0
            ? "مفيش مخزون لسه: هات الفواتير المستلمة الأول."
            : $"{left.Count} صنف لسه ليه رصيد (إجمالي {Dec.Strip(left.Sum(r => r.Remaining)).ToString(CultureInfo.InvariantCulture)} وحدة)"
              + (rows.Any(r => r.Remaining < 0) ? $"، و{rows.Count(r => r.Remaining < 0)} صنف المباع منه أكتر من المستلم." : ".");
    }

    [RelayCommand]
    private Task OpenPortal() => _openPortal();

    [RelayCommand]
    private async Task OpenReceivedPage()
    {
        try
        {
            Message = await _uploader.OpenReceivedPageAsync()
                ? "فتحت صفحة المستندات (INVOICES ← Documents) في البوابة."
                : "ما قدرتش أتأكد إن صفحة المستندات فتحت. افتح INVOICES ← Documents بنفسك، وبعدين دوس «هات الفواتير».";
        }
        catch (Exception e) { Message = e.Message; }
    }

    [RelayCommand]
    private void Cancel() => _cts?.Cancel();

    /// <summary>
    /// بيروح لصفحة المستلمة، ويجيب كل المستندات المستلمة من التاريخ المختار لحد النهارده، ويجيب سطور الجديد منها،
    /// وبعدين يضيف/يحدّث الأصناف. كل حاجة بتتحفظ أول بأول، فلو وقف في النص الجلب الجاي بيكمّل.
    /// </summary>
    [RelayCommand]
    private async Task Fetch()
    {
        if (!DateTime.TryParseExact(FromDateText.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from))
        { Message = "اكتب التاريخ بالشكل 2026-01-31."; return; }
        if (!_uploader.IsOpen) { Message = "افتح البوابة وسجّل دخول الأول."; return; }
        Busy = true;
        _cts = new CancellationTokenSource();
        var ct = _cts.Token;
        try
        {
            _uploader.SetSellerRin(_book.Settings.Rin);
            Message = "بروح لصفحة المستندات (INVOICES ← Documents)…";
            Log.Info($"Fetch received from {from:yyyy-MM-dd}");
            try { await _uploader.OpenReceivedPageAsync(); } catch (Exception e) { Log.Info("Open received page: " + e.Message); }

            var progress = new Progress<string>(m => Message = "بدوّر على الفواتير المستلمة… " + m);
            var fromUtc = DateTime.SpecifyKind(from, DateTimeKind.Local).ToUniversalTime();
            var found = await _uploader.SearchReceivedAsync(fromUtc, DateTime.UtcNow, progress, ct);
            var (added, changed) = Purchases.MergeSummaries(_book.Received, found);
            _book.SaveReceived();

            var need = _book.Received.Where(i => !i.HasLines && i.IsValid).ToList();
            var failed = new List<string>();
            for (var n = 0; n < need.Count; n++)
            {
                ct.ThrowIfCancellationRequested();
                Message = $"بجيب أصناف الفاتورة {n + 1} من {need.Count}…";
                try
                {
                    await _uploader.FillLinesAsync(need[n], ct);
                    need[n].FetchedAtUtc = EtaFormat.Utc(DateTimeOffset.UtcNow);
                }
                catch (OperationCanceledException) { throw; }
                catch (Exception e) { failed.Add(e.Message); Log.Error("Received document " + need[n].Uuid, e); }
                if (n % 10 == 9) _book.SaveReceived();
                await Task.Delay(300, ct);
            }
            _book.SaveReceived();

            var (newItems, updated) = Purchases.MergeIntoCatalog(_book.Items, _book.Received);
            _book.SaveItems();
            if (found.Count > 0)
            {
                var s = _book.Settings;
                s.LastReceivedSyncUtc = EtaFormat.Utc(DateTimeOffset.UtcNow);
                _book.SaveSettings(s);
            }
            FromDateText = DefaultFrom().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

            Message = $"لقيت {found.Count} مستند مستلم من {from:yyyy-MM-dd}: {added} جديد" + (changed > 0 ? $"، و{changed} حالته اتغيرت (مثلاً اتلغى)" : "") +
                $". جبت أصناف {need.Count - failed.Count} فاتورة. اتضاف {newItems.Count} صنف جديد واتحدث آخر سعر شراء لـ{updated.Count} صنف." +
                (newItems.Count > 0 ? " الأصناف الجديدة من غير سعر بيع ولا ضريبة، فكمّلها من تبويب الأصناف قبل ما تبيعها." : "") +
                (failed.Count > 0 ? $"\n{failed.Count} فاتورة ما اتجابتش أصنافها (هتتجاب في الجلب الجاي). أول غلطة: {failed[0]}" : "");
            Refresh();
            if (newItems.Count > 0 || updated.Count > 0) ItemsChanged?.Invoke();
        }
        catch (OperationCanceledException)
        {
            _book.SaveReceived();
            Message = "اتلغى. اللي اتجاب اتحفظ، والجلب الجاي هيكمّل.";
            Refresh();
        }
        catch (Exception e) { Message = "ما قدرتش أجيب الفواتير: " + e.Message; Log.Error("Fetch received", e); }
        finally { Busy = false; _cts?.Dispose(); _cts = null; }
    }
}
