using CommunityToolkit.Mvvm.ComponentModel;
using EtaReceipts.Core;
using EtaReceipts.Voice;

namespace EtaReceipts.Desktop.ViewModels;

public partial class MainViewModel : ObservableObject
{
    public ReceiptBook Book { get; }
    public SettingsViewModel SettingsPage { get; }
    public ItemsViewModel ItemsPage { get; }
    public NewReceiptViewModel NewReceiptPage { get; }
    public ReceiptsViewModel ReceiptsPage { get; }
    public ExportViewModel ExportPage { get; }
    public PurchasesViewModel PurchasesPage { get; }

    [ObservableProperty] private int _selectedTab;
    [ObservableProperty] private string _errorText = "";

    public string LogPath => Log.CurrentFile;

    public void ReportError(string message) => ErrorText = $"{DateTime.Now:HH:mm} {message}  (التفاصيل في {Log.CurrentFile})";

    public string DataFolder => Book.Store.Folder;

    public MainViewModel(ReceiptBook book, IUi ui)
    {
        Book = book;
        ReceiptsPage = new ReceiptsViewModel(book, ui);
        ExportPage = new ExportViewModel(book, ui, () => ReceiptsPage.Refresh());
        ItemsPage = new ItemsViewModel(book);
        var stt = new SpeechToText(Path.Combine(book.Store.Folder, "models"));
        NewReceiptPage = new NewReceiptViewModel(book, stt, ui, () => { ReceiptsPage.Refresh(); ExportPage.Refresh(); ItemsPage.Refresh(); PurchasesPage?.Refresh(); });
        SettingsPage = new SettingsViewModel(book, ui, stt, () => { ItemsPage.Refresh(); NewReceiptPage.Refresh(); });
        ItemsPage.Changed = NewReceiptPage.Refresh;
        ExportPage.ItemsChanged = () => { ItemsPage.Refresh(); NewReceiptPage.Refresh(); };
        PurchasesPage = new PurchasesViewModel(book, ExportPage.Uploader, ExportPage.OpenPortalAsync)
        {
            ItemsChanged = () => { ItemsPage.Refresh(); NewReceiptPage.Refresh(); },
        };
        // لو الإعدادات ناقصة نفتح عليها
        SelectedTab = book.Settings.Problems().Count > 0 ? 0 : 2;
    }
}
