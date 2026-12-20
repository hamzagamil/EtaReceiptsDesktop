using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;
using System.Text.Json;
using EtaReceipts.Voice;

namespace EtaReceipts.Desktop.ViewModels;

public partial class SettingsViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly IUi _ui;
    private readonly Action _changed;
    private readonly SpeechToText _stt;

    public sealed record ModelChoice(string Key, string Name) { public override string ToString() => Name; }
    public ModelChoice[] VoiceModels { get; } =
    [
        new("LargeV3Turbo", "Large v3 Turbo - الأدق في العربي (حوالي 570 ميجا)"),
        new("Medium", "Medium - متوسط (حوالي 540 ميجا)"),
        new("Small", "Small - الأسرع والأقل دقة (حوالي 190 ميجا)"),
    ];
    [ObservableProperty] private ModelChoice? _voiceModel;
    public System.Collections.ObjectModel.ObservableCollection<MicDevice> Mics { get; } = [];
    [ObservableProperty] private MicDevice? _mic;

    [ObservableProperty] private string _micTestReport = "";
    [ObservableProperty] private bool _micTesting;

    /// <summary>بيجرب كل طرق التسجيل ثانية ونص لكل واحدة، ويكتب النتيجة هنا وفي الـlog.</summary>
    [CommunityToolkit.Mvvm.Input.RelayCommand]
    private async Task TestMic()
    {
        if (MicTesting) return;
        MicTesting = true;
        MicTestReport = "بجرّب المايك… اتكلم بصوت عادي لحد ما يخلص (ممكن ياخد دقيقة).\n";
        Log.Info("Mic test started");
        try
        {
            var id = Mic?.Id ?? "";
            var report = await Task.Run(() => MicRecorder.DiagnoseAsync(id, line =>
            {
                Log.Info("Mic: " + line);
                Avalonia.Threading.Dispatcher.UIThread.Post(() => MicTestReport += line + "\n");
            }));
        }
        catch (Exception e)
        {
            Log.Error("Mic test failed", e);
            MicTestReport += "الاختبار وقف: " + MicRecorder.Describe(e) + "\n";
        }
        finally { MicTesting = false; }
    }

    [CommunityToolkit.Mvvm.Input.RelayCommand]
    private async Task CopyMicReport()
    {
        if (MicTestReport.Length > 0) await _ui.CopyAsync(MicTestReport);
    }

    [CommunityToolkit.Mvvm.Input.RelayCommand]
    private void RefreshMics()
    {
        var id = Mic?.Id ?? Model.MicDeviceId;
        Mics.Clear();
        Mics.Add(new MicDevice("", "المايك الافتراضي في ويندوز"));
        foreach (var d in MicRecorder.ListDevices()) Mics.Add(d);
        Mic = Mics.FirstOrDefault(m => m.Id == id) ?? Mics[0];
    }
    [ObservableProperty] private string _voiceMessage = "";
    [ObservableProperty] private bool _downloading;

    [ObservableProperty] private AppSettings _model;
    [ObservableProperty] private string _nextNumberText = "";
    [ObservableProperty] private string _syncDaysText = "";
    [ObservableProperty] private string _problems = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _importText = "";
    [ObservableProperty] private string _importMessage = "";
    [ObservableProperty] private bool _importItems = true;

    public string NextPreviewText => $"الإيصال الجاي: {EtaFormat.ReceiptNumber(Model.ReceiptPrefix ?? "", Math.Max(1, Model.NextReceiptNumber))}، و previousUUID بتاعه: {Short(_book.NextPreviousUuid())}";

    public SettingsViewModel(ReceiptBook book, IUi ui, SpeechToText stt, Action changed)
    {
        _book = book; _ui = ui; _changed = changed; _stt = stt;
        _model = Clone(book.Settings);
        Load();
    }

    private static AppSettings Clone(AppSettings s) => JsonSerializer.Deserialize<AppSettings>(JsonSerializer.Serialize(s))!;
    private static string Short(string u) => u.Length == 0 ? "(فاضي)" : u[..8] + "…" + u[^6..];

    private void Load()
    {
        NextNumberText = Model.NextReceiptNumber.ToString(System.Globalization.CultureInfo.InvariantCulture);
        VoiceModel = VoiceModels.FirstOrDefault(v => v.Key == Model.VoiceModel) ?? VoiceModels[0];
        RefreshMics();
        UpdateVoiceMessage();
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
        Model.VoiceModel = VoiceModel?.Key ?? "LargeV3Turbo";
        Model.MicDeviceId = Mic?.Id ?? "";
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

    private VoiceModel SelectedVoice => Enum.TryParse<VoiceModel>(VoiceModel?.Key, out var m) ? m : EtaReceipts.Voice.VoiceModel.LargeV3Turbo;

    partial void OnVoiceModelChanged(ModelChoice? value) => UpdateVoiceMessage();

    private void UpdateVoiceMessage()
    {
        if (Downloading) return;
        VoiceMessage = _stt.HasModel(SelectedVoice)
            ? "الموديل ده متنزل وجاهز."
            : "الموديل ده مش متنزل. دوس «نزّل الموديل» (مرة واحدة بس، ومحتاج إنترنت).";
    }

    [RelayCommand]
    private async Task DownloadVoiceModel()
    {
        if (Downloading) return;
        var m = SelectedVoice;
        if (_stt.HasModel(m)) { UpdateVoiceMessage(); return; }
        Downloading = true;
        try
        {
            var progress = new Progress<long>(mb => VoiceMessage = $"بنزّل الموديل… {mb} ميجا");
            await Task.Run(() => _stt.DownloadAsync(m, progress));
            Downloading = false;
            Model.VoiceModel = VoiceModel?.Key ?? "LargeV3Turbo";
            var saved = _book.Settings; saved.VoiceModel = Model.VoiceModel; _book.SaveSettings(saved);
            VoiceMessage = "اتنزل الموديل واتحفظ الاختيار. تقدر تسجّل من تبويب «إيصال جديد».";
        }
        catch (Exception e) { Downloading = false; VoiceMessage = "ما قدرتش أنزّل الموديل: " + e.Message; }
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
