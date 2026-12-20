using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;
using System.Text.Json;

namespace EtaReceipts.Desktop.ViewModels;

public partial class SettingsViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly IUi _ui;
    private readonly Action _changed;

    [ObservableProperty] private AppSettings _model;
    [ObservableProperty] private string _nextNumberText = "";
    [ObservableProperty] private string _syncDaysText = "";
    [ObservableProperty] private string _problems = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _importText = "";
    [ObservableProperty] private string _importMessage = "";
    [ObservableProperty] private bool _importItems = true;

    public string NextPreviewText => $"الإيصال الجاي: {EtaFormat.ReceiptNumber(Model.ReceiptPrefix ?? "", Math.Max(1, Model.NextReceiptNumber))}، و previousUUID بتاعه: {Short(_book.NextPreviousUuid())}";

    public SettingsViewModel(ReceiptBook book, IUi ui, Action changed)
    {
        _book = book; _ui = ui; _changed = changed;
        _model = Clone(book.Settings);
        Load();
    }

    private static AppSettings Clone(AppSettings s) => JsonSerializer.Deserialize<AppSettings>(JsonSerializer.Serialize(s))!;
    private static string Short(string u) => u.Length == 0 ? "(فاضي)" : u[..8] + "…" + u[^6..];

    private void Load()
    {
        NextNumberText = Model.NextReceiptNumber.ToString(System.Globalization.CultureInfo.InvariantCulture);
        SyncDaysText = Model.CodeSyncEveryDays.ToString(System.Globalization.CultureInfo.InvariantCulture);
        Problems = string.Join("\n", Model.Problems().Select(p => "• " + p));
        OnPropertyChanged(nameof(NextPreviewText));
    }

    [RelayCommand]
    private void Save()
    {
        if (!Num.TryParse(NextNumberText, out var n) || n < 1 || n != Math.Floor(n))
        {
            Message = "رقم الإيصال الجاي لازم يكون رقم صحيح 1 أو أكتر.";
            return;
        }
        if (_book.Receipts.Count > 0 && Model.DeviceSerialNumber.Trim() != _book.Settings.DeviceSerialNumber.Trim())
        {
            Message = "فيه إيصالات اتصدرت بالسيريال القديم. تغيير السيريال هنا بيأثر على الإيصالات الجاية بس.";
        }
        else Message = "";
        if (!Num.TryParse(SyncDaysText, out var days) || days < 0 || days != Math.Floor(days))
        {
            Message = "عدد أيام تحديث الأكواد لازم يكون رقم صحيح (0 = بإيدك بس).";
            return;
        }
        Model.CodeSyncEveryDays = (int)days;
        Model.LastCodeSyncUtc = _book.Settings.LastCodeSyncUtc;
        Model.NextReceiptNumber = (long)n;
        Model.FirstPreviousUuid = Model.FirstPreviousUuid.Trim().ToLowerInvariant();
        _book.SaveSettings(Clone(Model));
        Load();
        Message = (Message.Length > 0 ? Message + "\n" : "") + (Problems.Length == 0 ? "اتحفظ، وكل البيانات المطلوبة موجودة." : "اتحفظ، بس لسه فيه حاجات ناقصة قبل ما تصدر إيصال.");
        _changed();
    }

    /// <summary>
    /// استيراد من إيصال قديم: بيملا بيانات البائع والسيريال و UUID آخر إيصال، ويضيف الأصناف اللي فيه.
    /// ما بيحفظش لوحده: بتراجع وتدوس حفظ.
    /// </summary>
    [RelayCommand]
    private void Import()
    {
        try
        {
            var m = Clone(Model);
            var r = ReceiptImport.ApplyTo(m, ImportText);
            Model = m;
            var added = 0;
            if (ImportItems)
            {
                foreach (var it in r.Items)
                {
                    if (_book.Items.Any(x => x.ItemType == it.ItemType && x.ItemCode == it.ItemCode)) continue;
                    _book.Items.Add(it);
                    added++;
                }
                if (added > 0) _book.SaveItems();
            }
            Load();
            ImportMessage =
                $"اتقرا إيصال {r.ReceiptNumber} ({r.DateTimeIssued}){(r.Status.Length > 0 ? "، حالته " + r.Status : "")}." +
                (r.UuidVerified ? " الـUUID بتاعه طلع نفس حسابنا بالظبط." : " تنبيه: الـUUID بتاعه مش مطابق لحسابنا، ابعتلي الإيصال ده.") +
                $"\nاتملت بيانات البائع و UUID آخر إيصال. {(added > 0 ? $"واتضاف {added} صنف. " : "")}راجعها ودوس حفظ.";
            if (added > 0) _changed();
        }
        catch (Exception e)
        {
            ImportMessage = "ما قدرتش أقرا الإيصال: " + e.Message;
        }
    }

    [RelayCommand]
    private async Task PickExportFolder()
    {
        var f = await _ui.PickFolderAsync(Model.ExportFolder);
        if (f is null) return;
        Model.ExportFolder = f;
        OnPropertyChanged(nameof(Model));
        var m = Model; Model = Clone(m);
    }
}
