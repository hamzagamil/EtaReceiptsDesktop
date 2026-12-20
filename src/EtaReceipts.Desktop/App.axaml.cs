using Avalonia;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Markup.Xaml;
using EtaReceipts.Core;
using EtaReceipts.Desktop.ViewModels;
using EtaReceipts.Desktop.Views;

namespace EtaReceipts.Desktop;

public partial class App : Application
{
    /// <summary>فولدر البيانات. ممكن يتغير بـ--data "مسار" (مفيد للتجربة على نسخة منفصلة).</summary>
    public static string DataFolder { get; set; } = DataStore.DefaultFolder();

    public override void Initialize() => AvaloniaXamlLoader.Load(this);

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            var args = desktop.Args ?? [];
            var i = Array.IndexOf(args, "--data");
            if (i >= 0 && i + 1 < args.Length) DataFolder = args[i + 1];
            var window = new MainWindow();
            window.DataContext = new MainViewModel(new ReceiptBook(new DataStore(DataFolder)), new WindowUi(window));
            desktop.MainWindow = window;
        }
        base.OnFrameworkInitializationCompleted();
    }
}
