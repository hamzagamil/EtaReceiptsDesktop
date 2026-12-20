using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;
using EtaReceipts.Uploader;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class ZipRow(string path, int receipts)
{
    public string Path { get; } = path;
    public string Name => System.IO.Path.GetFileName(Path);
    public string Info => $"{receipts} إيصال، {new FileInfo(Path).Length / 1024.0:0.#} KB";
}

public partial class ExportViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly IUi _ui;
    private readonly Action _changed;
    private readonly PortalUploader _uploader = new();
    public Action? ItemsChanged { get; set; }
    public PortalUploader Uploader => _uploader;
    public Task OpenPortalAsync() => OpenPortal();

    public ObservableCollection<ZipRow> Zips { get; } = [];
    [ObservableProperty] private ZipRow? _selectedZip;
    [ObservableProperty] private string _pendingText = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _portalMessage = "";
    [ObservableProperty] private bool _busy;
    [ObservableProperty] private string _codesMessage = "";

    public ExportViewModel(ReceiptBook book, IUi ui, Action changed)
    {
        _book = book; _ui = ui; _changed = changed;
        _uploader.Closed += () => Avalonia.Threading.Dispatcher.UIThread.Post(() => PortalMessage = "المتصفح اتقفل، والجلسة اتمسحت.");
        Refresh();
    }

    public string Folder => string.IsNullOrWhiteSpace(_book.Settings.ExportFolder)
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "ETA Receipts")
        : _book.Settings.ExportFolder;

    public void Refresh()
    {
        var pending = _book.PendingExport();
        var oldest = pending.Count > 0 ? pending[0].DateTimeIssuedUtc : "";
        PendingText = pending.Count == 0
            ? "كل الإيصالات اتحطت في ZIP قبل كده."
            : $"{pending.Count} إيصال مستنيين يتحطوا في ZIP (أقدمهم {oldest}).";
        OnPropertyChanged(nameof(Folder));
        Zips.Clear();
        foreach (var g in _book.Receipts.Where(r => r.IsExported).GroupBy(r => r.ExportedZip).OrderByDescending(g => g.Max(r => r.ExportedAtUtc)))
        {
            var path = Path.Combine(Folder, g.Key);
            if (File.Exists(path)) Zips.Add(new ZipRow(path, g.Count()));
        }
        SelectedZip ??= Zips.FirstOrDefault();
    }

    [RelayCommand]
    private void Export()
    {
        try
        {
            var pending = _book.PendingExport();
            if (pending.Count == 0) { Message = "مفيش إيصالات جديدة."; return; }
            var now = DateTimeOffset.Now;
            var zips = SubmissionPackager.Export(pending, Folder, now);
            var stamp = EtaFormat.Utc(now);
            foreach (var z in zips)
                foreach (var r in z.Files.SelectMany(f => f.Receipts))
                { r.ExportedZip = Path.GetFileName(z.Path); r.ExportedAtUtc = stamp; }
            _book.SaveReceipts();
            Refresh();
            SelectedZip = Zips.LastOrDefault(z => z.Name == Path.GetFileName(zips[0].Path)) ?? Zips.FirstOrDefault();
            Message = zips.Count == 1
                ? $"اتعمل {Path.GetFileName(zips[0].Path)} فيه {zips[0].ReceiptCount} إيصال في {zips[0].Files.Count} ملف JSON."
                : $"اتعمل {zips.Count} ملف ZIP. ارفعهم بالترتيب: " + string.Join("، ", zips.Select(z => Path.GetFileName(z.Path)));
            _changed();
        }
        catch (Exception e) { Message = "ما اتعملش الـZIP: " + e.Message; }
    }

    /// <summary>لو الرفع فشل أو المصلحة رفضت الملف كله: الإيصالات ترجع لقايمة اللي لسه ما اتحطوش في ZIP.</summary>
    [RelayCommand]
    private void ReturnToPending()
    {
        if (SelectedZip is null) return;
        var name = SelectedZip.Name;
        var n = 0;
        foreach (var r in _book.Receipts.Where(r => r.ExportedZip == name)) { r.ExportedZip = ""; r.ExportedAtUtc = ""; n++; }
        _book.SaveReceipts();
        Refresh();
        Message = $"رجعت {n} إيصال لقايمة الانتظار. ملف {name} لسه موجود في الفولدر لو احتجته.";
        _changed();
    }

    [RelayCommand]
    private void OpenFolder()
    {
        Directory.CreateDirectory(Folder);
        _ui.OpenFolder(Folder);
    }

    [RelayCommand]
    private async Task OpenPortal()
    {
        Busy = true;
        try
        {
            PortalMessage = "بفتح المتصفح…";
            var creds = PortalCredentials.TryLoad(AppContext.BaseDirectory);
            var result = await _uploader.OpenAsync(_book.Settings.PortalUrl, creds);
            var next = "افتح Receipts ثم Upload Receipts، وبعدها دوس «حط الملف في صفحة الرفع».";
            PortalMessage = $"اتفتح {_uploader.BrowserName}. " + result switch
            {
                SignInResult.NoCredentials => $"مفيش {PortalCredentials.FileName} جنب التطبيق، فسجّل دخولك بنفسك، وبعدها {next}",
                SignInResult.NoForm => $"ما لقيتش خانة الباسورد، فسجّل دخولك بنفسك، وبعدها {next}",
                SignInResult.FilledCaptchaPresent => $"كتبت اليوزر والباسورد، بس الصفحة فيها captcha. حلّها ودوس دخول بنفسك، وبعدها {next}",
                SignInResult.SubmittedNeedsAttention => $"كتبت اليوزر والباسورد ودوست دخول، والصفحة لسه بتطلب حاجة (كود تحقق أو بيانات غلط). كمّلها بنفسك، وبعدها {next}",
                _ => $"سجّلت الدخول بـ{creds!.Username}. لو طلب كود تحقق اكتبه بنفسك، وبعدها {next}",
            };
            if (result == SignInResult.Submitted && CodeSyncDue()) await SyncCodesCore(auto: true);
        }
        catch (Exception e) { PortalMessage = "ما قدرتش أفتح البوابة: " + e.Message; }
        finally { Busy = false; }
    }

    private bool CodeSyncDue()
    {
        var days = _book.Settings.CodeSyncEveryDays;
        if (days <= 0) return false;
        if (!DateTimeOffset.TryParse(_book.Settings.LastCodeSyncUtc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var last)) return true;
        return DateTimeOffset.UtcNow - last >= TimeSpan.FromDays(days);
    }

    /// <summary>بيقرا أكوادك المعتمدة من البوابة ويضيف الجديد لقايمة الأصناف. ما بيغيرش أي حاجة على البوابة.</summary>
    [RelayCommand]
    private async Task SyncCodes()
    {
        Busy = true;
        try { await SyncCodesCore(auto: false); }
        finally { Busy = false; }
    }

    private async Task SyncCodesCore(bool auto)
    {
        try
        {
            CodesMessage = "بقرا الأكواد من البوابة…";
            var progress = new Progress<string>(m => CodesMessage = "بقرا الأكواد من البوابة… " + m);
            var (codes, sources) = await _uploader.FetchMyCodesAsync(progress);
            var added = PortalCodes.Merge(_book.Items, codes);
            if (added.Count > 0) _book.SaveItems();
            var s = _book.Settings;
            s.LastCodeSyncUtc = EtaFormat.Utc(DateTimeOffset.UtcNow);
            _book.SaveSettings(s);
            var unique = codes.Select(c => c.ItemCode).Distinct().Count();
            var from = string.Join("، ", sources.Select(x => $"{x.Path}: {x.Codes} كود في {x.Pages} صفحة"));
            CodesMessage = (auto ? "تحديث الأكواد التلقائي: " : "") +
                $"قريت {unique} كود مختلف من البوابة، واتضاف منهم {added.Count} جديد لقايمة الأصناف.\nالمصادر: {from}" +
                (sources.Count == 1 ? "\nلو أكواد All usage مش ظاهرة، افتح تبويب All usage في البوابة مرة، وبعدها دوس التحديث تاني." : "") +
                (_uploader.UnknownCodePaths.Count > 0 ? "\nطلبات أكواد ما فهمتش شكلها (ابعتهالي لو فيه أكواد ناقصة): " + string.Join("، ", _uploader.UnknownCodePaths) : "") +
                (added.Count > 0 ? " الأصناف الجديدة سعرها صفر ووحدتها EA ومن غير ضريبة، فكمّلها من تبويب الأصناف." : "");
            if (added.Count > 0) ItemsChanged?.Invoke();
        }
        catch (Exception e) { CodesMessage = "ما قدرتش أقرا الأكواد: " + e.Message; }
    }

    [RelayCommand]
    private async Task AttachZip()
    {
        if (SelectedZip is null) { PortalMessage = "اختار ملف ZIP من القايمة."; return; }
        Busy = true;
        try
        {
            await _uploader.AttachZipAsync(SelectedZip.Path);
            PortalMessage = $"اتحط {SelectedZip.Name} في خانة الرفع. راجع الصفحة ودوس upload بنفسك، وبعدها شوف نتيجة المصلحة على البوابة.";
        }
        catch (Exception e) { PortalMessage = e.Message; }
        finally { Busy = false; }
    }
}
