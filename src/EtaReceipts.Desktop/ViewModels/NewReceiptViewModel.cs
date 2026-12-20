using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using EtaReceipts.Core;
using EtaReceipts.Voice;

namespace EtaReceipts.Desktop.ViewModels;

public sealed class DraftLine(CatalogItem item, decimal qty, decimal discount, decimal unitPrice, decimal total)
{
    public CatalogItem Item { get; } = item;
    public decimal Quantity { get; } = qty;
    public decimal Discount { get; } = discount;
    public decimal UnitPrice { get; } = unitPrice;
    public string Name => Item.Name;
    public string QtyText => Dec.Strip(Quantity).ToString(System.Globalization.CultureInfo.InvariantCulture) + " " + Item.UnitType;
    public string PriceText => UnitPrice > 0 ? Num.Show(UnitPrice) : "⚠ اكتب السعر";
    public bool NeedsPrice => UnitPrice <= 0;
    public string DiscountText => Discount > 0 ? "خصم " + Num.Show(Discount) : "";
    public string TotalText => Num.Show(total);
}

public sealed record PaymentChoice(string Code, string Name)
{
    public override string ToString() => Name;
}

public sealed class PickRow(CatalogItem item)
{
    public CatalogItem Item { get; } = item;
    public string Name => Item.Name;
    public string Info => $"{Item.ItemType} {Item.ItemCode}  •  {(Item.UnitPrice > 0 ? Num.Show(Item.UnitPrice) + " ج" : "من غير سعر")}";
}

public partial class NewReceiptViewModel : ObservableObject
{
    private readonly ReceiptBook _book;
    private readonly Action _issued;
    private readonly SpeechToText _stt;
    private readonly MicRecorder _mic = new();
    private readonly IUi _ui;

    public ObservableCollection<PickRow> Matches { get; } = [];
    /// <summary>الشباك بيحط المؤشر في خانة السعر لما ده يتنادى.</summary>
    public event Action? FocusPriceRequested;
    public ObservableCollection<DraftLine> Lines { get; } = [];
    public PaymentChoice[] Payments { get; } = [new(PaymentMethods.Cash, "كاش"), new(PaymentMethods.Visa, "فيزا")];

    [ObservableProperty] private string _search = "";
    [ObservableProperty] private PickRow? _selectedMatch;
    [ObservableProperty] private DraftLine? _selectedLine;
    [ObservableProperty] private string _quantityText = "1";
    [ObservableProperty] private string _priceText = "";
    [ObservableProperty] private string _discountText = "";
    [ObservableProperty] private bool _savePrice = true;
    [ObservableProperty] private PaymentChoice _payment;
    [ObservableProperty] private string _buyerName = "";
    [ObservableProperty] private string _buyerMobile = "";
    [ObservableProperty] private string _totals = "";
    [ObservableProperty] private string _message = "";
    [ObservableProperty] private string _settingsWarning = "";
    [ObservableProperty] private string _matchesInfo = "";

    // الصوت
    [ObservableProperty] private string _transcript = "";
    [ObservableProperty] private string _voiceProblems = "";
    [ObservableProperty] private string _voiceNotes = "";
    [ObservableProperty] private string _recordButtonText = "ابدأ التسجيل";
    [ObservableProperty] private bool _voiceBusy;

    public NewReceiptViewModel(ReceiptBook book, SpeechToText stt, IUi ui, Action issued)
    {
        _book = book; _stt = stt; _ui = ui; _issued = issued;
        _stt.Trace = m => Log.Info("Whisper: " + m);
        AudioFile.Trace = m => Log.Info("Audio: " + m);
        _mic.Trace = m => Log.Info("Mic: " + m);
        _ticker = new Avalonia.Threading.DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _ticker.Tick += (_, _) => ShowStage();
        _payment = Payments[0];
        Refresh();
    }

    public void Refresh()
    {
        Filter();
        var p = _book.Settings.Problems();
        SettingsWarning = p.Count == 0 ? "" : "الإعدادات ناقصة، مش هينفع تصدر لحد ما تكملها: " + string.Join("، ", p);
        Recalc();
    }

    partial void OnSearchChanged(string value) => Filter();

    /// <summary>بحث بالاسم (عربي من غير ما يفرق أ/ا و ة/ه) أو بالكود. كل كلمة لازم تكون موجودة.</summary>
    private void Filter()
    {
        var sel = SelectedMatch?.Item.Id;
        var words = VoiceParser.Normalize(Search).Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(w => w != "|").ToArray();
        var found = _book.Items.Where(i =>
        {
            if (words.Length == 0) return true;
            var hay = VoiceParser.Normalize(i.Name + " " + i.ItemCode + " " + i.InternalCode + " " + i.VoiceAliases);
            return words.All(hay.Contains);
        }).ToList();
        Matches.Clear();
        foreach (var i in found.Take(200)) Matches.Add(new PickRow(i));
        MatchesInfo = found.Count > 200 ? $"ظاهر أول 200 من {found.Count}. اكتب أكتر في البحث." : $"{found.Count} صنف";
        SelectedMatch = Matches.FirstOrDefault(m => m.Item.Id == sel) ?? (Matches.Count == 1 ? Matches[0] : null);
    }

    partial void OnSelectedMatchChanged(PickRow? value)
    {
        if (value is null) return;
        PriceText = value.Item.UnitPrice > 0 ? value.Item.UnitPrice.ToString(System.Globalization.CultureInfo.InvariantCulture) : "";
    }

    partial void OnSelectedLineChanged(DraftLine? value)
    {
        if (value is null) return;
        QuantityText = Dec.Strip(value.Quantity).ToString(System.Globalization.CultureInfo.InvariantCulture);
        PriceText = value.UnitPrice.ToString(System.Globalization.CultureInfo.InvariantCulture);
        DiscountText = value.Discount > 0 ? value.Discount.ToString(System.Globalization.CultureInfo.InvariantCulture) : "";
    }

    private bool ReadFields(out decimal q, out decimal price, out decimal d)
    {
        price = 0; d = 0;
        if (!Num.TryParse(QuantityText, out q) || q <= 0) { Message = "الكمية لازم تكون رقم أكبر من صفر."; return false; }
        if (!Num.TryParse(PriceText, out price) || price <= 0) { Message = "اكتب سعر الوحدة (أكبر من صفر)."; return false; }
        if (!string.IsNullOrWhiteSpace(DiscountText) && (!Num.TryParse(DiscountText, out d) || d < 0)) { Message = "الخصم مش رقم صحيح."; return false; }
        return true;
    }

    private DraftLine MakeLine(CatalogItem item, decimal q, decimal d, decimal price)
    {
        var calc = ReceiptCalculator.Calculate([item.ToLine(q, d, _book.Settings.Rin, price)]);
        return new DraftLine(item, q, d, price, calc.TotalAmount);
    }

    /// <summary>لو "احفظ السعر" متعلم والسعر اتغير، بيتحفظ في قايمة الأصناف للمرة الجاية.</summary>
    private void MaybeSavePrice(CatalogItem item, decimal price)
    {
        if (!SavePrice || item.UnitPrice == price) return;
        item.UnitPrice = price;
        _book.SaveItems();
        Filter();
    }

    [RelayCommand]
    private void AddLine()
    {
        Message = "";
        if (SelectedMatch is null) { Message = "دوّر على الصنف واختاره من القايمة."; return; }
        if (!ReadFields(out var q, out var price, out var d)) return;
        try
        {
            var item = SelectedMatch.Item;
            Lines.Add(MakeLine(item, q, d, price));
            MaybeSavePrice(item, price);
            QuantityText = "1"; DiscountText = "";
            Search = "";
            Recalc();
        }
        catch (Exception e) { Message = e.Message; }
    }

    [RelayCommand]
    private void UpdateLine()
    {
        Message = "";
        if (SelectedLine is null) { Message = "اختار السطر اللي عايز تعدّله."; return; }
        if (!ReadFields(out var q, out var price, out var d)) return;
        try
        {
            var idx = Lines.IndexOf(SelectedLine);
            var item = SelectedLine.Item;
            Lines[idx] = MakeLine(item, q, d, price);
            MaybeSavePrice(item, price);
            Recalc();
            Message = "اتعدّل السطر.";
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
        Transcript = ""; VoiceProblems = ""; VoiceNotes = "";
        Recalc();
    }

    private List<LineInput> Inputs() => Lines.Select(l => l.Item.ToLine(l.Quantity, l.Discount, _book.Settings.Rin, l.UnitPrice)).ToList();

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

    // ===== الصوت =====
    private VoiceModel Model => Enum.TryParse<VoiceModel>(_book.Settings.VoiceModel, out var m) ? m : VoiceModel.LargeV3Turbo;

    [ObservableProperty] private bool _needModel;
    private readonly Avalonia.Threading.DispatcherTimer _ticker;
    private CancellationTokenSource? _cts;
    private string _stage = "";
    private DateTime _stageStart;
    private int _percent = -1;

    private void Stage(string text)
    {
        _stage = text; _stageStart = DateTime.Now; _percent = -1;
        Log.Info("Stage: " + text);
        ShowStage();
    }

    private void ShowStage()
    {
        if (!VoiceBusy || _stage.Length == 0) return;
        var secs = (int)(DateTime.Now - _stageStart).TotalSeconds;
        VoiceNotes = $"{_stage} ({secs} ث{(_percent >= 0 ? $"، {_percent}٪" : "")})";
    }

    /// <summary>بيلغي القراءة أو التحويل اللي شغال.</summary>
    [RelayCommand]
    private void CancelVoice()
    {
        Log.Info("Voice cancelled by user");
        _cts?.Cancel();
    }
    [ObservableProperty] private string _downloadButtonText = "";

    /// <summary>آخر رسالة صوت (تنبيه أو حالة)، بتظهر في شريط تحت ما بيستخباش.</summary>
    public string VoiceStatus => VoiceProblems.Length > 0 ? VoiceProblems.Split('\n')[0] + (VoiceProblems.Contains('\n') ? " …" : "") : VoiceNotes.Split('\n')[0];
    public bool VoiceStatusIsProblem => VoiceProblems.Length > 0;
    partial void OnVoiceProblemsChanged(string value) { OnPropertyChanged(nameof(VoiceStatus)); OnPropertyChanged(nameof(VoiceStatusIsProblem)); }
    partial void OnVoiceNotesChanged(string value) => OnPropertyChanged(nameof(VoiceStatus));

    private void Problem(string message, Exception? e = null)
    {
        VoiceProblems = message;
        Log.Error("Voice: " + message, e);
    }

    private bool EnsureModel()
    {
        if (_stt.HasModel(Model)) { NeedModel = false; return true; }
        NeedModel = true;
        DownloadButtonText = $"نزّل موديل الصوت دلوقتي ({Model switch { VoiceModel.Small => "حوالي 190", VoiceModel.Medium => "حوالي 540", _ => "حوالي 570" }} ميجا، مرة واحدة)";
        VoiceNotes = "";
        Problem($"موديل تحويل الكلام لنص ({Model}) مش متنزل على الجهاز ده. دوس الزرار الأزرق «نزّل موديل الصوت دلوقتي»، وبعدها جرّب تاني.");
        Log.Info($"Voice model missing at {_stt.ModelPath(Model)}");
        return false;
    }

    [RelayCommand]
    private async Task DownloadModel()
    {
        VoiceBusy = true;
        VoiceProblems = "";
        try
        {
            var model = Model;
            Log.Info($"Downloading voice model {model}");
            var progress = new Progress<long>(mb => VoiceNotes = $"بنزّل موديل الصوت… {mb} ميجا");
            await Task.Run(() => _stt.DownloadAsync(model, progress));
            NeedModel = false;
            VoiceNotes = "اتنزل الموديل. دوس «ابدأ التسجيل» أو «ارفع ملف صوت».";
            Log.Info("Voice model downloaded");
        }
        catch (Exception e) { VoiceNotes = ""; Problem("ما قدرتش أنزّل الموديل: " + e.Message + " (اتأكد إن النت شغال وإن huggingface.co مش مقفول)", e); }
        finally { VoiceBusy = false; }
    }

    [RelayCommand]
    private async Task ToggleRecord()
    {
        VoiceProblems = "";
        Log.Info("Record clicked, recording=" + _mic.IsRecording);
        if (!_mic.IsRecording)
        {
            if (!EnsureModel()) return;
            try
            {
                Log.Info("Mic devices: " + string.Join(" | ", MicRecorder.ListDevices().Select(d => d.Name)));
                _mic.Start(_book.Settings.MicDeviceId);
                RecordButtonText = "وقّف وحوّل لنص";
                VoiceNotes = $"بسجّل دلوقتي من {_mic.DeviceName}… قول الأصناف والكميات والأسعار، مثلاً: اتنين كابريس بمية وتمانية، وعلبة بنادول بخمسين.";
            }
            catch (MicUnavailableException e)
            {
                foreach (var err in e.Errors) Log.Info("Mic: " + err);
                Problem("ما قدرتش أبدأ التسجيل من المايك. " + e.Message + " وتقدر تدوس «اختبر المايك» في الإعدادات عشان تشوف التفاصيل، أو ارفع ملف صوت بدل التسجيل.", e);
            }
            catch (Exception e) { Problem("ما قدرتش أبدأ التسجيل من المايك: " + MicRecorder.Describe(e), e); }
            return;
        }
        RecordButtonText = "ابدأ التسجيل";
        await TranscribeAndApply(async _ =>
        {
            Stage("بوقّف التسجيل");
            var wav = await _mic.StopAsync();
            Log.Info($"Recorded {wav.Length} bytes");
            return wav;
        });
    }

    /// <summary>ملف صوت جاهز (فويس واتساب ogg، أو mp3، m4a، wav...) بيعدي على نفس الخطوات.</summary>
    [RelayCommand]
    private async Task UploadAudio()
    {
        VoiceProblems = "";
        Log.Info("Upload audio clicked");
        if (_mic.IsRecording) { Problem("وقّف التسجيل الأول."); return; }
        if (!EnsureModel()) return;
        string? path;
        try { path = await _ui.PickAudioFileAsync(); }
        catch (Exception e) { Problem("ما قدرتش أفتح شباك اختيار الملف: " + e.Message, e); return; }
        Log.Info("Picked audio: " + (path ?? "(cancelled)"));
        if (path is null) { VoiceNotes = "ما اخترتش ملف."; return; }
        await TranscribeAndApply(async ct =>
        {
            Stage($"بقرا {Path.GetFileName(path)}");
            // القراءة في thread تاني، ولو علّقت أكتر من 90 ثانية بنسيبها ونطلع رسالة
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(90));
            var work = Task.Run(() => AudioFile.ToWhisperWav(path, timeout.Token), timeout.Token);
            try { return await work.WaitAsync(timeout.Token); }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new TimeoutException("قراءة ملف الصوت أخدت أكتر من 90 ثانية ووقفتها. لو الملف فويس واتساب، جرّب تحطه mp3 أو حط ffmpeg.exe جنب التطبيق.");
            }
        });
    }

    private async Task TranscribeAndApply(Func<CancellationToken, Task<byte[]>> getWav)
    {
        VoiceBusy = true;
        _cts = new CancellationTokenSource();
        var ct = _cts.Token;
        _ticker.Start();
        try
        {
            var wav = await getWav(ct);
            var audioSecs = Math.Max(0, (wav.Length - 44) / 32000.0);
            Log.Info($"Audio ready: {audioSecs:0.0}s");
            if (wav.Length < 16000) { Problem("الصوت قصير أوي أو فاضي (أقل من نص ثانية)."); VoiceNotes = ""; return; }

            Stage(_stt.HasModel(Model) ? $"بحوّل {audioSecs:0} ثانية كلام لنص (أول مرة بتاخد وقت أطول عشان الموديل بيتحمّل)" : "بحوّل الكلام لنص");
            var prompt = string.Join("، ", _book.Items.Select(i => i.Name).Take(40));
            if (prompt.Length > 600) prompt = prompt[..600];
            var model = Model;
            var progress = new Progress<int>(p => { _percent = p; ShowStage(); });
            // حد أقصى: دقيقتين + 10 أضعاف طول الصوت
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(120 + audioSecs * 10));
            var work = Task.Run(() => _stt.TranscribeAsync(model, wav, prompt, progress, timeout.Token), timeout.Token);
            string text;
            try { text = await work.WaitAsync(timeout.Token); }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new TimeoutException("تحويل الكلام لنص أخد وقت أطول من اللازم ووقفته. جرّب موديل أصغر (Small) من الإعدادات.");
            }
            Transcript = text;
            VoiceNotes = "";
            if (string.IsNullOrWhiteSpace(text)) { Problem("الموديل ما طلّعش أي كلام من الصوت ده."); return; }
            ApplyTranscript();
        }
        catch (OperationCanceledException) { VoiceNotes = ""; Problem("اتلغى."); }
        catch (Exception e) { VoiceNotes = ""; Problem((e is TimeoutException ? "" : "مشكلة في تحويل الكلام: ") + e.Message, e); }
        finally
        {
            _ticker.Stop();
            _stage = "";
            VoiceBusy = false;
            _cts.Dispose(); _cts = null;
        }
    }

    /// <summary>
    /// بيحلل النص (اللي اتسمع أو اللي اتكتب بإيدك) ويضيف السطور، حتى اللي من غير سعر
    /// (بتتعلّم ⚠ وبيتختار أول واحد فيهم عشان تكتب سعره). اسم وموبايل العميل بيتملوا لو اتقالوا.
    /// </summary>
    [RelayCommand]
    private void ApplyTranscript()
    {
        if (string.IsNullOrWhiteSpace(Transcript) && VoiceBusy) return;
        if (string.IsNullOrWhiteSpace(Transcript)) { VoiceProblems = "مفيش كلام أحلله."; return; }
        var r = VoiceParser.Parse(Transcript, _book.Items);
        Log.Info($"Parsed: {r.Lines.Count} lines, {r.Problems.Count} problems");
        if (!string.IsNullOrWhiteSpace(r.CustomerName)) BuyerName = r.CustomerName;
        if (!string.IsNullOrWhiteSpace(r.CustomerMobile)) BuyerMobile = r.CustomerMobile;
        var added = 0;
        DraftLine? firstMissing = null;
        foreach (var l in r.Lines)
        {
            try
            {
                var line = MakeLine(l.Item, l.Quantity, 0, l.UnitPrice ?? 0);
                Lines.Add(line);
                added++;
                if (line.NeedsPrice) firstMissing ??= line;
            }
            catch (Exception e) { r.Problems.Add($"{l.Item.Name}: {e.Message}"); }
        }
        if (firstMissing is not null)
        {
            SelectedLine = firstMissing;
            PriceText = "";
            Message = $"اكتب سعر «{firstMissing.Name}» في خانة سعر الوحدة ودوس «عدّل السطر المختار».";
            FocusPriceRequested?.Invoke();
        }
        Recalc();
        VoiceProblems = r.Problems.Count == 0 ? "" : "⚠ " + string.Join("\n⚠ ", r.Problems);
        var missing = Lines.Count(x => x.NeedsPrice);
        VoiceNotes = $"اتضاف {added} سطر من الكلام" + (missing > 0 ? $"، منهم {missing} محتاجين سعر." : ".")
            + (r.Notes.Count > 0 ? "\n• " + string.Join("\n• ", r.Notes) : "");
    }

    /// <summary>بيصدر الإيصال ويحفظه على الجهاز ده بس. ما بيتبعتش لأي حد غير لما تعمل ZIP وترفعه بنفسك.</summary>
    [RelayCommand]
    private void Issue()
    {
        Message = "";
        if (Lines.Count == 0) { Message = "ضيف صنف واحد على الأقل."; return; }
        var noPrice = Lines.FirstOrDefault(l => l.NeedsPrice);
        if (noPrice is not null)
        {
            SelectedLine = noPrice; PriceText = "";
            Message = $"«{noPrice.Name}» من غير سعر. اكتب سعره ودوس «عدّل السطر المختار» قبل الإصدار.";
            FocusPriceRequested?.Invoke();
            return;
        }
        try
        {
            var buyer = new Buyer(Name: BuyerName, MobileNumber: BuyerMobile);
            var r = _book.Issue(Inputs(), buyer, Payment.Code);
            Lines.Clear(); BuyerName = ""; BuyerMobile = ""; Transcript = ""; VoiceProblems = ""; VoiceNotes = "";
            Recalc();
            Message = $"اتصدر الإيصال {r.ReceiptNumber} بإجمالي {Num.Show(r.TotalAmount)} جنيه. اتحفظ هنا ومستني يتحط في ZIP.";
            _issued();
        }
        catch (Exception e) { Message = e.Message; }
    }
}
