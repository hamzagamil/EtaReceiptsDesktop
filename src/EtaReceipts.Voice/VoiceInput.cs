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

/// <summary>تسجيل من المايك (ويندوز) بصيغة Whisper: 16kHz، 16 بت، قناة واحدة.</summary>
public sealed class MicRecorder : IDisposable
{
    private WaveInEvent? _wave;
    private MemoryStream? _buffer;
    private WaveFileWriter? _writer;
    private TaskCompletionSource? _stopped;

    public bool IsRecording => _wave is not null;
    public TimeSpan Elapsed => _writer is null ? TimeSpan.Zero : _writer.TotalTime;

    public static int DeviceCount
    {
        get { try { return WaveInEvent.DeviceCount; } catch { return 0; } }
    }

    public void Start()
    {
        if (IsRecording) return;
        if (DeviceCount == 0) throw new InvalidOperationException("مفيش مايك متوصل بالجهاز.");
        _buffer = new MemoryStream();
        var format = new WaveFormat(16000, 16, 1);
        _writer = new WaveFileWriter(new IgnoreDisposeStream(_buffer), format);
        _stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _wave = new WaveInEvent { WaveFormat = format, BufferMilliseconds = 100 };
        _wave.DataAvailable += (_, e) => _writer?.Write(e.Buffer, 0, e.BytesRecorded);
        _wave.RecordingStopped += (_, _) => _stopped?.TrySetResult();
        _wave.StartRecording();
    }

    /// <summary>بيوقف التسجيل ويرجع ملف WAV.</summary>
    public async Task<byte[]> StopAsync()
    {
        if (_wave is null || _writer is null || _buffer is null) return [];
        _wave.StopRecording();
        if (_stopped is not null) await Task.WhenAny(_stopped.Task, Task.Delay(2000));
        _wave.Dispose(); _wave = null;
        _writer.Dispose(); _writer = null;
        var bytes = _buffer.ToArray();
        _buffer = null;
        return bytes;
    }

    public void Dispose()
    {
        _wave?.Dispose();
        _writer?.Dispose();
    }

    private sealed class IgnoreDisposeStream(Stream inner) : Stream
    {
        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => inner.CanSeek;
        public override bool CanWrite => inner.CanWrite;
        public override long Length => inner.Length;
        public override long Position { get => inner.Position; set => inner.Position = value; }
        public override void Flush() => inner.Flush();
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);
        public override void SetLength(long value) => inner.SetLength(value);
        public override void Write(byte[] buffer, int offset, int count) => inner.Write(buffer, offset, count);
        protected override void Dispose(bool disposing) { }
    }
}
