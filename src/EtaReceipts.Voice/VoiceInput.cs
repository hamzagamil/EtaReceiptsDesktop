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
/// تسجيل من المايك على ويندوز بـWASAPI بالصيغة الأصلية للمايك (غالباً 48kHz ستيريو float)،
/// وبعدين بنحوّلها في الكود لـ16kHz قناة واحدة. لو WASAPI ما اشتغلش، بنجرب WaveIn بكذا صيغة.
/// (طلب 16kHz مباشرة من waveInOpen هو اللي كان بيطلّع InvalidParameter على بعض الأجهزة.)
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

    /// <summary>المايكات الشغالة على الجهاز.</summary>
    public static List<MicDevice> ListDevices()
    {
        var list = new List<MicDevice>();
        if (!OperatingSystem.IsWindows()) return list;
        try
        {
            using var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
            foreach (var d in en.EnumerateAudioEndPoints(NAudio.CoreAudioApi.DataFlow.Capture, NAudio.CoreAudioApi.DeviceState.Active))
                list.Add(new MicDevice(d.ID, d.FriendlyName));
        }
        catch { }
        return list;
    }

    /// <summary>deviceId فاضي = المايك الافتراضي في ويندوز.</summary>
    public void Start(string? deviceId = null)
    {
        if (IsRecording) return;
        if (!OperatingSystem.IsWindows()) throw new InvalidOperationException("التسجيل من المايك شغال على ويندوز بس.");
        var errors = new List<string>();
        foreach (var attempt in Attempts(deviceId))
        {
            try
            {
                var (cap, name) = attempt();
                Begin(cap, name);
                return;
            }
            catch (Exception e) { errors.Add(e.Message); Trace?.Invoke("Mic attempt failed: " + e.Message); }
        }
        throw new InvalidOperationException("مفيش طريقة تسجيل نفعت: " + string.Join(" | ", errors));
    }

    private IEnumerable<Func<(IWaveIn, string)>> Attempts(string? deviceId)
    {
        // 1) WASAPI بالمايك المختار أو الافتراضي، بصيغته الأصلية
        yield return () =>
        {
            var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
            var dev = string.IsNullOrEmpty(deviceId)
                ? en.GetDefaultAudioEndpoint(NAudio.CoreAudioApi.DataFlow.Capture, NAudio.CoreAudioApi.Role.Communications)
                : en.GetDevice(deviceId);
            return (new NAudio.CoreAudioApi.WasapiCapture(dev) { ShareMode = NAudio.CoreAudioApi.AudioClientShareMode.Shared }, "WASAPI: " + dev.FriendlyName);
        };
        // 2) WASAPI بالمايك الافتراضي (لو المختار اتشال)
        if (!string.IsNullOrEmpty(deviceId))
            yield return () =>
            {
                var en = new NAudio.CoreAudioApi.MMDeviceEnumerator();
                var dev = en.GetDefaultAudioEndpoint(NAudio.CoreAudioApi.DataFlow.Capture, NAudio.CoreAudioApi.Role.Console);
                return (new NAudio.CoreAudioApi.WasapiCapture(dev), "WASAPI default: " + dev.FriendlyName);
            };
        // 3) WaveIn بصيغ شائعة
        foreach (var (rate, ch) in new[] { (48000, 1), (44100, 1), (48000, 2), (44100, 2), (16000, 1) })
            yield return () => (new WaveInEvent { WaveFormat = new WaveFormat(rate, 16, ch), BufferMilliseconds = 100 }, $"WaveIn {rate}Hz x{ch}");
    }

    private void Begin(IWaveIn cap, string name)
    {
        _raw = new MemoryStream();
        _format = cap.WaveFormat;
        _stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        cap.DataAvailable += (_, e) => _raw?.Write(e.Buffer, 0, e.BytesRecorded);
        cap.RecordingStopped += (_, e) =>
        {
            if (e.Exception is not null) Trace?.Invoke("Recording stopped with error: " + e.Exception.Message);
            _stopped?.TrySetResult();
        };
        try { cap.StartRecording(); }
        catch { cap.Dispose(); _raw = null; throw; }
        _capture = cap;
        DeviceName = name;
        Trace?.Invoke($"Recording with {name}, format {_format.SampleRate}Hz x{_format.Channels} {_format.BitsPerSample}bit {_format.Encoding}");
    }

    /// <summary>بيوقف التسجيل ويرجع WAV بصيغة Whisper (16kHz، قناة واحدة).</summary>
    public async Task<byte[]> StopAsync()
    {
        if (_capture is null || _raw is null || _format is null) return [];
        _capture.StopRecording();
        if (_stopped is not null) await Task.WhenAny(_stopped.Task, Task.Delay(3000));
        _capture.Dispose(); _capture = null;
        var bytes = _raw.ToArray();
        _raw = null;
        var samples = ToFloats(bytes, _format);
        Trace?.Invoke($"Recorded {samples.Length / (double)_format.SampleRate / _format.Channels:0.0}s");
        return AudioFile.ToWav16kMono(samples, _format.SampleRate, _format.Channels);
    }

    /// <summary>بيحوّل البايتات لأرقام حسب صيغة المايك (float أو PCM 16/24/32 بت).</summary>
    public static float[] ToFloats(byte[] b, WaveFormat f)
    {
        var isFloat = f.Encoding == WaveFormatEncoding.IeeeFloat
            || (f is WaveFormatExtensible x && x.SubFormat == NAudio.Dmo.AudioMediaSubtypes.MEDIASUBTYPE_IEEE_FLOAT);
        var bps = f.BitsPerSample / 8;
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

    public void Dispose() => _capture?.Dispose();
}
