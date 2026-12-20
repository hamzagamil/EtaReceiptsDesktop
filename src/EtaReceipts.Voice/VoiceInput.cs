using NAudio.Wave;
using Whisper.net;
using Whisper.net.Ggml;

namespace EtaReceipts.Voice;

/// <summary>الموديلات المتاحة. الأكبر أدق في العامية المصرية بس أبطأ وأكبر.</summary>
public enum VoiceModel
{
    /// <summary>حوالي 190 ميجا. سريع، أقل دقة.</summary>
    Small,
    /// <summary>حوالي 540 ميجا.</summary>
    Medium,
    /// <summary>حوالي 570 ميجا. الأدق في العربي، وسرعته كويسة على أي كمبيوتر حديث.</summary>
    LargeV3Turbo,
}

/// <summary>
/// تحويل الكلام لنص على الجهاز نفسه بـWhisper (whisper.cpp عن طريق Whisper.net).
/// الصوت ما بيخرجش من الجهاز. أول مرة بس بيتنزل ملف الموديل من Hugging Face.
/// </summary>
public sealed class SpeechToText(string modelsFolder)
{
    public string ModelsFolder { get; } = modelsFolder;

    private static (GgmlType Type, QuantizationType Quant, string File) Spec(VoiceModel m) => m switch
    {
        VoiceModel.Small => (GgmlType.Small, QuantizationType.Q5_1, "ggml-small-q5_1.bin"),
        VoiceModel.Medium => (GgmlType.Medium, QuantizationType.Q5_0, "ggml-medium-q5_0.bin"),
        _ => (GgmlType.LargeV3Turbo, QuantizationType.Q5_0, "ggml-large-v3-turbo-q5_0.bin"),
    };

    public string ModelPath(VoiceModel m) => Path.Combine(ModelsFolder, Spec(m).File);
    public bool HasModel(VoiceModel m) => File.Exists(ModelPath(m)) && new FileInfo(ModelPath(m)).Length > 10_000_000;

    /// <summary>بينزل الموديل لو مش موجود. progress = ميجا اتنزلت.</summary>
    public async Task DownloadAsync(VoiceModel m, IProgress<long>? progress, CancellationToken ct = default)
    {
        if (HasModel(m)) return;
        Directory.CreateDirectory(ModelsFolder);
        var (type, quant, _) = Spec(m);
        var path = ModelPath(m);
        var tmp = path + ".download";
        await using (var src = await WhisperGgmlDownloader.GetGgmlModelAsync(type, quant, ct))
        await using (var dst = File.Create(tmp))
        {
            var buf = new byte[1 << 20];
            long total = 0;
            int n;
            while ((n = await src.ReadAsync(buf, ct)) > 0)
            {
                await dst.WriteAsync(buf.AsMemory(0, n), ct);
                total += n;
                progress?.Report(total / (1024 * 1024));
            }
        }
        File.Move(tmp, path, overwrite: true);
    }

    private WhisperFactory? _factory;
    private VoiceModel? _loaded;

    /// <summary>
    /// بيحول ملف WAV (16kHz mono) لنص عربي. prompt = أسماء أصناف بتساعد الموديل يكتبها صح.
    /// </summary>
    public Action<string>? Trace { get; set; }

    public async Task<string> TranscribeAsync(VoiceModel m, byte[] wav, string prompt, IProgress<int>? progress = null, CancellationToken ct = default)
    {
        if (!HasModel(m)) throw new InvalidOperationException("ملف الموديل مش متنزل. نزّله من الإعدادات الأول.");
        var sw = System.Diagnostics.Stopwatch.StartNew();
        if (_factory is null || _loaded != m)
        {
            _factory?.Dispose();
            Trace?.Invoke($"Loading model {ModelPath(m)} ({new FileInfo(ModelPath(m)).Length / (1024 * 1024)} MB)");
            _factory = WhisperFactory.FromPath(ModelPath(m));
            _loaded = m;
            Trace?.Invoke($"Model loaded in {sw.Elapsed.TotalSeconds:0.0}s; runtime: {WhisperFactory.GetRuntimeInfo()}");
        }
        var threads = Math.Max(1, Environment.ProcessorCount - 1);
        var builder = _factory.CreateBuilder().WithLanguage("ar").WithThreads(threads)
            .WithProgressHandler(p => progress?.Report(p));
        if (!string.IsNullOrWhiteSpace(prompt)) builder = builder.WithPrompt(prompt);
        Trace?.Invoke($"Transcribe start: {wav.Length} bytes wav, {threads} threads");
        await using var processor = builder.Build();
        using var ms = new MemoryStream(wav);
        var parts = new List<string>();
        await foreach (var seg in processor.ProcessAsync(ms, ct)) parts.Add(seg.Text.Trim());
        Trace?.Invoke($"Transcribe done in {sw.Elapsed.TotalSeconds:0.0}s, {parts.Count} segments");
        return string.Join(" ", parts).Trim();
    }
}

public sealed record MicDevice(string Id, string Name)
{
    public override string ToString() => Name;
}

/// <summary>
/// تسجيل من المايك على ويندوز. بنجرب WASAPI بالصيغة الأصلية للمايك، وبعدين WaveIn على كل جهاز وكل صيغة،
/// وكل ده على thread من نوع MTA. بنسجّل في الـlog كل محاولة ورقم الغلطة (HRESULT) بتاعها.
/// </summary>
public sealed class MicRecorder : IDisposable
{
    private IWaveIn? _capture;
    private MemoryStream? _raw;
    private WaveFormat? _format;
    private TaskCompletionSource? _stopped;

    public Action<string>? Trace { get; set; }
    public bool IsRecording => _capture is not null;
    public string DeviceName { get; private set; } = "";

    public static int DeviceCount
    {
        get { try { return ListDevices().Count; } catch { return 0; } }
    }

    /// <summary>المايكات الشغالة على الجهاز (WASAPI).</summary>
    public static List<MicDevice> ListDevices()
    {
        var list = new List<MicDevice>();
        if (!OperatingSystem.IsWindows()) return list;
        try
        {
            OnMta(() =>
            {
                using var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
                foreach (var d in en.EnumerateAudioEndPoints(NAudio.CoreAudioApi.DataFlow.Capture, NAudio.CoreAudioApi.DeviceState.Active))
                    list.Add(new MicDevice(d.ID, d.FriendlyName));
                return 0;
            });
        }
        catch { }
        return list;
    }

    /// <summary>وصف الغلطة مع رقمها، عشان نعرف السبب الحقيقي.</summary>
    public static string Describe(Exception e)
    {
        if (e is AggregateException { InnerException: not null } a) e = a.InnerException;
        var code = e is NAudio.MmException mm ? $"MMRESULT {mm.Result} ({(int)mm.Result}) from {mm.Function}" : $"HRESULT 0x{e.HResult:X8}";
        return $"{e.GetType().Name}: {e.Message} [{code}]";
    }

    /// <summary>ويندوز سامح لبرامج الديسكتوب تستخدم المايك؟ (من الريجستري، null لو مش معروف)</summary>
    public static (bool? Allowed, string Details) PrivacyCheck()
    {
        if (!OperatingSystem.IsWindows()) return (null, "not windows");
        const string path = @"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
        string? Read(Microsoft.Win32.RegistryKey root, string sub)
        {
            try { using var k = root.OpenSubKey(sub); return k?.GetValue("Value") as string; } catch { return null; }
        }
        var machine = Read(Microsoft.Win32.Registry.LocalMachine, path);
        var user = Read(Microsoft.Win32.Registry.CurrentUser, path);
        var desktop = Read(Microsoft.Win32.Registry.CurrentUser, path + @"\NonPackaged");
        var details = $"device={machine ?? "?"}, user={user ?? "?"}, desktopApps={desktop ?? "?"}";
        bool? allowed = (machine, user, desktop) switch
        {
            ("Deny", _, _) or (_, "Deny", _) or (_, _, "Deny") => false,
            _ when machine is null && user is null && desktop is null => null,
            _ => true,
        };
        return (allowed, details);
    }

    /// <summary>deviceId فاضي = المايك الافتراضي في ويندوز.</summary>
    public void Start(string? deviceId = null)
    {
        if (IsRecording) return;
        if (!OperatingSystem.IsWindows()) throw new InvalidOperationException("التسجيل من المايك شغال على ويندوز بس.");
        var (allowed, privacy) = PrivacyCheck();
        Trace?.Invoke("Privacy: " + privacy);
        var errors = new List<string>();
        foreach (var (label, make) in Attempts(deviceId))
        {
            try
            {
                OnMta(() =>
                {
                    var cap = make();
                    Begin(cap, label);
                    return 0;
                });
                return;
            }
            catch (Exception e)
            {
                var d = Describe(e);
                errors.Add($"{label}: {d}");
                Trace?.Invoke($"Attempt failed: {label}: {d}");
            }
        }
        throw new MicUnavailableException(allowed, errors);
    }

    /// <summary>كل المحاولات بالترتيب: WASAPI (المختار ثم الافتراضي بأدواره) ثم WaveIn على كل جهاز.</summary>
    private static IEnumerable<(string, Func<IWaveIn>)> Attempts(string? deviceId)
    {
        var ids = new List<(string Label, string? Id, NAudio.CoreAudioApi.Role? Role)>();
        if (!string.IsNullOrEmpty(deviceId)) ids.Add(("chosen", deviceId, null));
        ids.Add(("default communications", null, NAudio.CoreAudioApi.Role.Communications));
        ids.Add(("default console", null, NAudio.CoreAudioApi.Role.Console));
        foreach (var (lbl, id, role) in ids)
        {
            yield return ($"WASAPI {lbl}", () => NewWasapi(id, role, null));
            yield return ($"WASAPI {lbl} PCM16", () => NewWasapi(id, role, 16));
        }
        // لو محرك الصوت المشترك في ويندوز بايظ (Initialize بيرجع E_INVALIDARG)، الوضع الحصري بيكلّم الدرايفر على طول.
        foreach (var (lbl, id, role) in ids.Where(x => x.Role != NAudio.CoreAudioApi.Role.Communications))
            yield return ($"WASAPI exclusive {lbl}", () => new ExclusiveWasapiCapture(GetDevice(id, role)));
        int waveInCount;
        try { waveInCount = WaveInEvent.DeviceCount; } catch { waveInCount = 0; }
        var numbers = new List<int> { -1 }; // WAVE_MAPPER
        for (var i = 0; i < waveInCount; i++) numbers.Add(i);
        foreach (var n in numbers)
            foreach (var (rate, ch) in new[] { (16000, 1), (44100, 1), (48000, 1), (48000, 2), (44100, 2) })
                yield return ($"WaveIn #{n} {rate}Hz x{ch}", () => new WaveInEvent { DeviceNumber = n, WaveFormat = new WaveFormat(rate, 16, ch), BufferMilliseconds = 100 });
    }

    private static NAudio.CoreAudioApi.MMDevice GetDevice(string? id, NAudio.CoreAudioApi.Role? role)
    {
        var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
        return id is not null ? en.GetDevice(id) : en.GetDefaultAudioEndpoint(NAudio.CoreAudioApi.DataFlow.Capture, role!.Value);
    }

    private static IWaveIn NewWasapi(string? id, NAudio.CoreAudioApi.Role? role, int? bits)
    {
        var dev = GetDevice(id, role);
        var cap = new NAudio.CoreAudioApi.WasapiCapture(dev, false, 100) { ShareMode = NAudio.CoreAudioApi.AudioClientShareMode.Shared };
        if (bits is int b)
        {
            var mix = cap.WaveFormat;
            cap.WaveFormat = new WaveFormat(mix.SampleRate, b, mix.Channels);
        }
        return cap;
    }

    private void Begin(IWaveIn cap, string name)
    {
        var raw = new MemoryStream();
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        cap.DataAvailable += (_, e) => { lock (raw) raw.Write(e.Buffer, 0, e.BytesRecorded); };
        cap.RecordingStopped += (_, e) =>
        {
            if (e.Exception is not null) Trace?.Invoke("Recording stopped with error: " + Describe(e.Exception));
            stopped.TrySetResult();
        };
        try { cap.StartRecording(); }
        catch { try { cap.Dispose(); } catch { } throw; }
        _raw = raw; _stopped = stopped;
        _format = cap.WaveFormat;
        _capture = cap;
        DeviceName = name;
        Trace?.Invoke($"Recording with {name}, format {_format.SampleRate}Hz x{_format.Channels} {_format.BitsPerSample}bit {_format.Encoding}");
    }

    /// <summary>بيوقف التسجيل ويرجع WAV بصيغة Whisper (16kHz، قناة واحدة).</summary>
    public async Task<byte[]> StopAsync()
    {
        if (_capture is null || _raw is null || _format is null) return [];
        try { _capture.StopRecording(); } catch (Exception e) { Trace?.Invoke("Stop error: " + Describe(e)); }
        if (_stopped is not null) await Task.WhenAny(_stopped.Task, Task.Delay(3000));
        try { _capture.Dispose(); } catch { }
        _capture = null;
        byte[] bytes;
        lock (_raw) bytes = _raw.ToArray();
        _raw = null;
        var samples = ToFloats(bytes, _format);
        Trace?.Invoke($"Recorded {samples.Length / (double)_format.SampleRate / _format.Channels:0.0}s, peak {Peak(samples):0.000}");
        return AudioFile.ToWav16kMono(samples, _format.SampleRate, _format.Channels);
    }

    public static float Peak(float[] s) { var p = 0f; foreach (var v in s) p = Math.Max(p, Math.Abs(v)); return p; }

    /// <summary>بيحوّل البايتات لأرقام حسب صيغة المايك (float أو PCM 16/24/32 بت).</summary>
    public static float[] ToFloats(byte[] b, WaveFormat f)
    {
        var isFloat = f.Encoding == WaveFormatEncoding.IeeeFloat
            || (f is WaveFormatExtensible x && x.SubFormat == NAudio.Dmo.AudioMediaSubtypes.MEDIASUBTYPE_IEEE_FLOAT);
        var bps = f.BitsPerSample / 8;
        if (bps == 0) return [];
        var n = b.Length / bps;
        var o = new float[n];
        for (var i = 0; i < n; i++)
        {
            var p = i * bps;
            o[i] = (isFloat, bps) switch
            {
                (true, 4) => BitConverter.ToSingle(b, p),
                (_, 2) => BitConverter.ToInt16(b, p) / 32768f,
                (_, 3) => ((b[p] | (b[p + 1] << 8) | (sbyte)b[p + 2] << 16)) / 8388608f,
                (_, 4) => BitConverter.ToInt32(b, p) / 2147483648f,
                _ => 0f,
            };
        }
        return o;
    }

    /// <summary>بيشغّل الكود على thread من نوع MTA (COM بتاع الصوت بيحب كده أكتر من الـUI thread).</summary>
    internal static T OnMta<T>(Func<T> f)
    {
        if (Thread.CurrentThread.GetApartmentState() == ApartmentState.MTA) return f();
        T result = default!;
        Exception? error = null;
        var t = new Thread(() => { try { result = f(); } catch (Exception e) { error = e; } });
        t.SetApartmentState(ApartmentState.MTA);
        t.IsBackground = true;
        t.Start();
        if (!t.Join(TimeSpan.FromSeconds(15))) throw new TimeoutException("المايك ما ردّش في 15 ثانية");
        if (error is not null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(error).Throw();
        return result;
    }

    /// <summary>
    /// تشخيص كامل: إعداد الخصوصية، كل أجهزة الصوت وصيغها، وتجربة كل طريقة تسجيل لمدة قصيرة مع مستوى الصوت.
    /// </summary>
    public static async Task<string> DiagnoseAsync(string? deviceId, Action<string>? progress = null, CancellationToken ct = default)
    {
        var sb = new System.Text.StringBuilder();
        void W(string s) { sb.AppendLine(s); progress?.Invoke(s); }
        W($"Windows {Environment.OSVersion.Version}, 64-bit process={Environment.Is64BitProcess}, thread={Thread.CurrentThread.GetApartmentState()}");
        if (!OperatingSystem.IsWindows()) { W("مش ويندوز."); return sb.ToString(); }
        var (allowed, privacy) = PrivacyCheck();
        W($"Privacy (Settings > Privacy > Microphone): {privacy} → {(allowed is null ? "مش معروف" : allowed.Value ? "مسموح" : "ممنوع")}");

        await Task.Run(() =>
        {
            try
            {
                using var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
                foreach (var role in new[] { NAudio.CoreAudioApi.Role.Communications, NAudio.CoreAudioApi.Role.Console })
                {
                    try { W($"Default ({role}): {en.GetDefaultAudioEndpoint(NAudio.CoreAudioApi.DataFlow.Capture, role).FriendlyName}"); }
                    catch (Exception e) { W($"Default ({role}): {Describe(e)}"); }
                }
                foreach (var d in en.EnumerateAudioEndPoints(NAudio.CoreAudioApi.DataFlow.Capture, NAudio.CoreAudioApi.DeviceState.All))
                {
                    string name; try { name = d.FriendlyName; } catch { name = "(no name)"; }
                    var line = $"WASAPI device: {name} | state={d.State} | id={d.ID}";
                    if (d.State == NAudio.CoreAudioApi.DeviceState.Active)
                    {
                        try
                        {
                            var mix = d.AudioClient.MixFormat;
                            line += $" | mix={mix.SampleRate}Hz x{mix.Channels} {mix.BitsPerSample}bit {mix.Encoding}";
                            try { line += $" | volume={d.AudioEndpointVolume.MasterVolumeLevelScalar:0.00} mute={d.AudioEndpointVolume.Mute}"; } catch { }
                        }
                        catch (Exception e) { line += " | mix error: " + Describe(e); }
                    }
                    W(line);
                }
            }
            catch (Exception e) { W("WASAPI enumeration failed: " + Describe(e)); }

            try
            {
                W($"WaveIn devices: {WaveInEvent.DeviceCount}");
                for (var i = 0; i < WaveInEvent.DeviceCount; i++)
                {
                    try { var c = WaveInEvent.GetCapabilities(i); W($"WaveIn #{i}: {c.ProductName} ({c.Channels} ch)"); }
                    catch (Exception e) { W($"WaveIn #{i}: {Describe(e)}"); }
                }
            }
            catch (Exception e) { W("WaveIn enumeration failed: " + Describe(e)); }
        }, ct);

        var worked = new List<string>();
        foreach (var (label, make) in Attempts(deviceId))
        {
            ct.ThrowIfCancellationRequested();
            var rec = new MicRecorder();
            try
            {
                OnMta(() => { rec.Begin(make(), label); return 0; });
                await Task.Delay(1500, ct);
                var wav = await rec.StopAsync();
                float peak;
                using (var r = new WaveFileReader(new MemoryStream(wav)))
                {
                    var buf = new byte[r.Length];
                    var read = r.Read(buf, 0, buf.Length);
                    var s = new float[read / 2];
                    for (var i = 0; i < s.Length; i++) s[i] = BitConverter.ToInt16(buf, i * 2) / 32768f;
                    peak = Peak(s);
                }
                var ok = peak > 0.0005f;
                W($"✓ {label}: اشتغل، مستوى الصوت {peak:0.000}{(ok ? "" : " (صامت تقريباً: ممكن الويندوز أو برنامج حماية مانع الصوت، أو المايك مكتوم)")}");
                worked.Add(label);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception e) { W($"✗ {label}: {Describe(e)}"); }
            finally { try { rec.Dispose(); } catch { } }
        }
        W(worked.Count > 0
            ? $"النتيجة: {worked.Count} طريقة اشتغلت. أول واحدة: {worked[0]}."
            : "النتيجة: ولا طريقة اشتغلت. " + MicUnavailableException.Advice(allowed));
        return sb.ToString();
    }

    public void Dispose() { try { _capture?.Dispose(); } catch { } _capture = null; }
}

/// <summary>
/// تسجيل WASAPI في الوضع الحصري (Exclusive) بحلقة polling بسيطة. بيشتغل حتى لو محرك الصوت المشترك في ويندوز
/// رافض أي Initialize (E_INVALIDARG)، لأنه بيكلّم الدرايفر مباشرة. WasapiCapture بتاع NAudio بيفشل في الحالة دي.
/// </summary>
internal sealed class ExclusiveWasapiCapture(NAudio.CoreAudioApi.MMDevice device) : IWaveIn
{
    private NAudio.CoreAudioApi.AudioClient? _client;
    private Thread? _thread;
    private volatile bool _stop;

    public WaveFormat WaveFormat { get; set; } = new(48000, 16, 2);
    public event EventHandler<WaveInEventArgs>? DataAvailable;
    public event EventHandler<StoppedEventArgs>? RecordingStopped;

    public void StartRecording()
    {
        var mix = device.AudioClient.MixFormat;
        var formats = new List<WaveFormat>
        {
            new(mix.SampleRate, 16, mix.Channels), new(48000, 16, 2), new(48000, 16, 1),
            new(44100, 16, 2), new(16000, 16, 1), new(mix.SampleRate, 32, mix.Channels),
        };
        const long duration = 1_000_000; // 100ms بوحدات 100ns
        Exception? last = null;
        foreach (var f in formats)
        {
            var client = device.AudioClient; // كل مرة AudioClient جديد: اللي فشل Initialize بتاعه ما ينفعش يتعاد
            try
            {
                client.Initialize(NAudio.CoreAudioApi.AudioClientShareMode.Exclusive, NAudio.CoreAudioApi.AudioClientStreamFlags.None, duration, duration, f, Guid.Empty);
                _client = client; WaveFormat = f;
                break;
            }
            catch (Exception e) { last = e; try { client.Dispose(); } catch { } }
        }
        if (_client is null) throw last ?? new InvalidOperationException("مفيش صيغة اشتغلت في الوضع الحصري");
        var capture = _client.AudioCaptureClient;
        _client.Start();
        _stop = false;
        _thread = new Thread(() => Loop(_client, capture)) { IsBackground = true, Name = "mic-exclusive" };
        _thread.SetApartmentState(ApartmentState.MTA);
        _thread.Start();
    }

    private void Loop(NAudio.CoreAudioApi.AudioClient client, NAudio.CoreAudioApi.AudioCaptureClient capture)
    {
        Exception? error = null;
        var buffer = new byte[WaveFormat.AverageBytesPerSecond];
        try
        {
            while (!_stop)
            {
                Thread.Sleep(10);
                while (capture.GetNextPacketSize() > 0)
                {
                    var ptr = capture.GetBuffer(out var frames, out var flags);
                    var bytes = frames * WaveFormat.BlockAlign;
                    if (bytes > buffer.Length) buffer = new byte[bytes];
                    if ((flags & NAudio.CoreAudioApi.AudioClientBufferFlags.Silent) != 0) Array.Clear(buffer, 0, bytes);
                    else System.Runtime.InteropServices.Marshal.Copy(ptr, buffer, 0, bytes);
                    capture.ReleaseBuffer(frames);
                    DataAvailable?.Invoke(this, new WaveInEventArgs(buffer, bytes));
                }
            }
        }
        catch (Exception e) { error = e; }
        try { client.Stop(); } catch { }
        RecordingStopped?.Invoke(this, new StoppedEventArgs(error));
    }

    public void StopRecording() => _stop = true;

    public void Dispose()
    {
        _stop = true;
        _thread?.Join(1000);
        try { _client?.Dispose(); } catch { }
        _client = null;
    }
}

/// <summary>كل طرق التسجيل فشلت. فيها نصيحة على حسب السبب الغالب.</summary>
public sealed class MicUnavailableException(bool? privacyAllowed, IReadOnlyList<string> errors)
    : Exception(Advice(privacyAllowed) + " (أول غلطة: " + (errors.Count > 0 ? errors[0] : "?") + ")")
{
    public IReadOnlyList<string> Errors { get; } = errors;

    public static string Advice(bool? privacyAllowed) => privacyAllowed == false
        ? "ويندوز مانع البرامج إنها تستخدم المايك. افتح Settings > Privacy & security > Microphone، وشغّل «Microphone access» و«Let desktop apps access your microphone»، وبعدين اقفل البرنامج وافتحه تاني."
        : "ويندوز رفض فتح المايك من كل الطرق. أغلب الوقت ده بيكون برنامج حماية (زي Kaspersky أو ESET أو Bitdefender) مانع البرامج الجديدة من المايك، فضيف EtaReceiptsDesktop.exe في الاستثناءات أو اسمح له بالمايك. اتأكد كمان إن «Let desktop apps access your microphone» شغال، وإن المايك مش متقفل من Sound settings، وإن مفيش برنامج تاني ماسكه لوحده.";
}
