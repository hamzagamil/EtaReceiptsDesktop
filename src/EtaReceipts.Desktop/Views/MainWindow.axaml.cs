using Avalonia.Controls;
using Avalonia.Platform.Storage;
using EtaReceipts.Desktop.ViewModels;

namespace EtaReceipts.Desktop.Views;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        DataContextChanged += (_, _) =>
        {
            if (DataContext is MainViewModel vm)
                vm.NewReceiptPage.FocusPriceRequested += () => Avalonia.Threading.Dispatcher.UIThread.Post(() => this.FindControl<TextBox>("PriceBox")?.Focus());
        };
    }
}

public sealed class WindowUi(Window window) : IUi
{
    public async Task CopyAsync(string text)
    {
        var cb = TopLevel.GetTopLevel(window)?.Clipboard;
        if (cb is not null) await cb.SetTextAsync(text);
    }

    public async Task<string?> PickFolderAsync(string? start)
    {
        var sp = window.StorageProvider;
        IStorageFolder? startFolder = null;
        if (!string.IsNullOrWhiteSpace(start) && Directory.Exists(start)) startFolder = await sp.TryGetFolderFromPathAsync(start);
        var r = await sp.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "فولدر ملفات الـZIP", SuggestedStartLocation = startFolder });
        return r.Count > 0 ? r[0].TryGetLocalPath() : null;
    }

    public async Task<string?> PickAudioFileAsync()
    {
        var r = await window.StorageProvider.OpenFilePickerAsync(new FilePickerOpenOptions
        {
            Title = "اختار ملف صوت",
            AllowMultiple = false,
            FileTypeFilter =
            [
                new FilePickerFileType("ملفات صوت") { Patterns = EtaReceipts.Voice.AudioFile.Extensions.Select(e => "*." + e).ToArray() },
                FilePickerFileTypes.All,
            ],
        });
        return r.Count > 0 ? r[0].TryGetLocalPath() : null;
    }

    public void OpenFolder(string path)
    {
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo { FileName = path, UseShellExecute = true }); }
        catch { }
    }
}
