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
        // أي خطأ مش متوقع بيتكتب في الـlog وبيظهر في شريط تحت الشباك
        AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Error("Unhandled", e.ExceptionObject as Exception);
        TaskScheduler.UnobservedTaskException += (_, e) => { Log.Error("Unobserved task", e.Exception); e.SetObserved(); };
        Avalonia.Threading.Dispatcher.UIThread.UnhandledException += (_, e) =>
        {
            Log.Error("UI", e.Exception);
            if ((Current?.ApplicationLifetime as IClassicDesktopStyleApplicationLifetime)?.MainWindow?.DataContext is MainViewModel vm)
                vm.ReportError("حصل خطأ: " + e.Exception.Message);
            e.Handled = true;
        };
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            var args = desktop.Args ?? [];
            var i = Array.IndexOf(args, "--data");
            if (i >= 0 && i + 1 < args.Length) DataFolder = args[i + 1];
            Log.Info($"Start {typeof(App).Assembly.GetName().Version} data={DataFolder} os={Environment.OSVersion}");
            var window = new MainWindow();
            window.DataContext = new MainViewModel(new ReceiptBook(new DataStore(DataFolder)), new WindowUi(window));
            desktop.MainWindow = window;
        }
        base.OnFrameworkInitializationCompleted();
    }
}
