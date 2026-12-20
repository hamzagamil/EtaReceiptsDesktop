using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class ItemRow(CatalogItem item)
{
    public CatalogItem Item { get; } = item;
    public string Name => Item.Name;
    public string Code => $"{Item.ItemType} {Item.ItemCode}";
    public string Price => Num.Show(Item.UnitPrice) + " ج";
    public string Tax => Item.Taxes.Count == 0 ? "بدون ضريبة" : string.Join(" + ", Item.Taxes.Select(t => $"{t.TaxType} {t.Rate.ToString("0.##", CultureInfo.InvariantCulture)}٪"));
    public string Unit => Item.UnitType;
}

public partial class ItemsViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    public Action? Changed { get; set; }

    public ObservableCollection<ItemRow> Rows { get; } = [];
    public string[] ItemTypes { get; } = ["GS1", "EGS"];
    public string[] UnitTypes { get; } = ["EA", "BOX", "KGM", "GRM", "LTR", "PCE"];

    [ObservableProperty] private ItemRow? _selected;
    [ObservableProperty] private string _name = "";
    [ObservableProperty] private string _itemType = "GS1";
    [ObservableProperty] private string _itemCode = "";
    [ObservableProperty] private string _internalCode = "";
    [ObservableProperty] private string _unitType = "EA";
    [ObservableProperty] private string _priceText = "";
    [ObservableProperty] private bool _vat14;
    [ObservableProperty] private string _message = "";
    private string? _editingId;

    public ItemsViewModel(ReceiptBook book) { _book = book; Refresh(); }

    public void Refresh()
    {
        Rows.Clear();
        foreach (var i in _book.Items) Rows.Add(new ItemRow(i));
    }

    partial void OnSelectedChanged(ItemRow? value)
    {
        if (value is null) return;
        var i = value.Item;
        _editingId = i.Id;
        Name = i.Name; ItemType = i.ItemType; ItemCode = i.ItemCode; InternalCode = i.InternalCode;
        UnitType = i.UnitType; PriceText = i.UnitPrice.ToString(CultureInfo.InvariantCulture);
        Vat14 = i.Taxes.Any(t => t.TaxType == "T1");
        Message = "";
    }

    [RelayCommand]
    private void New()
    {
        Selected = null; _editingId = null;
        Name = ""; ItemCode = ""; InternalCode = ""; PriceText = ""; Vat14 = false;
        Message = "صنف جديد.";
    }

    [RelayCommand]
    private void Save()
    {
        if (!Num.TryParse(PriceText, out var price) || price < 0) { Message = "السعر مش رقم صحيح."; return; }
        var existing = _book.Items.FirstOrDefault(x => x.Id == _editingId);
        var item = existing ?? new CatalogItem();
        var keepOther = item.Taxes.Where(t => t.TaxType != "T1").ToList();
        var draft = new CatalogItem
        {
            Id = item.Id, Name = Name.Trim(), ItemType = ItemType, ItemCode = ItemCode.Trim(), InternalCode = InternalCode.Trim(),
            UnitType = UnitType.Trim(), UnitPrice = price,
            Taxes = Vat14 ? [Defaults.Vat14, .. keepOther] : keepOther,
        };
        var problems = draft.Problems(_book.Settings.Rin);
        if (problems.Count > 0) { Message = string.Join("، ", problems); return; }
        if (_book.Items.Any(x => x.Id != draft.Id && x.ItemType == draft.ItemType && x.ItemCode == draft.ItemCode))
        { Message = "فيه صنف تاني بنفس الكود."; return; }

        if (existing is null) _book.Items.Add(draft);
        else _book.Items[_book.Items.IndexOf(existing)] = draft;
        _book.SaveItems();
        _editingId = draft.Id;
        Refresh();
        Message = "اتحفظ.";
        Changed?.Invoke();
    }

    [RelayCommand]
    private void Delete()
    {
        var existing = _book.Items.FirstOrDefault(x => x.Id == _editingId);
        if (existing is null) return;
        _book.Items.Remove(existing);
        _book.SaveItems();
        Refresh();
        New();
        Message = "اتمسح الصنف. الإيصالات اللي اتصدرت بيه ما اتأثرتش.";
        Changed?.Invoke();
    }
}
