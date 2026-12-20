using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class DraftLine(CatalogItem item, decimal qty, decimal discount, decimal total)
{
    public CatalogItem Item { get; } = item;
    public decimal Quantity { get; } = qty;
    public decimal Discount { get; } = discount;
    public string Name => Item.Name;
    public string QtyText => Dec.Strip(Quantity).ToString(System.Globalization.CultureInfo.InvariantCulture) + " " + Item.UnitType;
    public string PriceText => Num.Show(Item.UnitPrice);
    public string DiscountText => Discount > 0 ? "خصم " + Num.Show(Discount) : "";
    public string TotalText => Num.Show(total);
}

public sealed record PaymentChoice(string Code, string Name)
{
    public override string ToString() => Name;
}

public partial class NewReceiptViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly Action _issued;

    public ObservableCollection<CatalogItem> Items { get; } = [];
    public ObservableCollection<DraftLine> Lines { get; } = [];
    public PaymentChoice[] Payments { get; } = [new(PaymentMethods.Cash, "كاش"), new(PaymentMethods.Visa, "فيزا")];

    [ObservableProperty] private CatalogItem? _selectedItem;
    [ObservableProperty] private DraftLine? _selectedLine;
    [ObservableProperty] private string _quantityText = "1";
    [ObservableProperty] private string _discountText = "";
    [ObservableProperty] private PaymentChoice _payment;
    [ObservableProperty] private string _buyerName = "";
    [ObservableProperty] private string _buyerMobile = "";
    [ObservableProperty] private string _totals = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _settingsWarning = "";

    public NewReceiptViewModel(ReceiptBook book, Action issued)
    {
        _book = book; _issued = issued;
        _payment = Payments[0];
        Refresh();
    }

    public void Refresh()
    {
        var sel = SelectedItem?.Id;
        Items.Clear();
        foreach (var i in _book.Items) Items.Add(i);
        SelectedItem = Items.FirstOrDefault(i => i.Id == sel);
        var p = _book.Settings.Problems();
        SettingsWarning = p.Count == 0 ? "" : "الإعدادات ناقصة، مش هينفع تصدر لحد ما تكملها: " + string.Join("، ", p);
        Recalc();
    }

    [RelayCommand]
    private void AddLine()
    {
        Message = "";
        if (SelectedItem is null) { Message = "اختار صنف."; return; }
        if (!Num.TryParse(QuantityText, out var q) || q <= 0) { Message = "الكمية لازم تكون رقم أكبر من صفر."; return; }
        var d = 0m;
        if (!string.IsNullOrWhiteSpace(DiscountText) && (!Num.TryParse(DiscountText, out d) || d < 0)) { Message = "الخصم مش رقم صحيح."; return; }
        try
        {
            var line = SelectedItem.ToLine(q, d, _book.Settings.Rin);
            var calc = ReceiptCalculator.Calculate([line]);
            Lines.Add(new DraftLine(SelectedItem, q, d, calc.TotalAmount));
            QuantityText = "1"; DiscountText = "";
            Recalc();
        }
        catch (Exception e) { Message = e.Message; }
    }

    [RelayCommand]
    private void RemoveLine()
    {
        if (SelectedLine is null) return;
        Lines.Remove(SelectedLine);
        Recalc();
    }

    [RelayCommand]
    private void Clear()
    {
        Lines.Clear(); BuyerName = ""; BuyerMobile = ""; Message = "";
        Recalc();
    }

    private List<LineInput> Inputs() => Lines.Select(l => l.Item.ToLine(l.Quantity, l.Discount, _book.Settings.Rin)).ToList();

    private void Recalc()
    {
        if (Lines.Count == 0) { Totals = "الإيصال فاضي."; return; }
        try
        {
            var c = ReceiptCalculator.Calculate(Inputs());
            var tax = c.TaxTotals.Sum(t => t.Value);
            Totals = $"قبل الضريبة: {Num.Show(c.NetAmount)}   الضريبة: {Num.Show(tax)}   الإجمالي: {Num.Show(c.TotalAmount)} جنيه";
        }
        catch (Exception e) { Totals = e.Message; }
    }

    /// <summary>بيصدر الإيصال ويحفظه على الجهاز ده بس. ما بيتبعتش لأي حد غير لما تعمل ZIP وترفعه بنفسك.</summary>
    [RelayCommand]
    private void Issue()
    {
        Message = "";
        if (Lines.Count == 0) { Message = "ضيف صنف واحد على الأقل."; return; }
        try
        {
            var buyer = new Buyer(Name: BuyerName, MobileNumber: BuyerMobile);
            var r = _book.Issue(Inputs(), buyer, Payment.Code);
            Lines.Clear(); BuyerName = ""; BuyerMobile = "";
            Recalc();
            Message = $"اتصدر الإيصال {r.ReceiptNumber} بإجمالي {Num.Show(r.TotalAmount)} جنيه. اتحفظ هنا ومستني يتحط في ZIP.";
            _issued();
        }
        catch (Exception e) { Message = e.Message; }
    }
}
