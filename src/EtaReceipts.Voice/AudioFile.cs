using System.Diagnostics;
using System.Text;
using Concentus;
using Concentus.Oggfile;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;
using NVorbis;

namespace EtaReceipts.Voice;

/// <summary>
/// بيحوّل ملف صوت لـWAV بالصيغة اللي Whisper عايزها (16kHz، 16 بت، قناة واحدة).
///  - ogg/opus (زي فويس الواتساب) و ogg/vorbis: مكتبات .NET جوه التطبيق.
///  - wav: NAudio.
///  - mp3 و m4a و aac و wma وغيرهم: Media Foundation بتاع ويندوز.
///  - أي صيغة تانية: ffmpeg لو موجود جنب التطبيق أو في PATH.
/// </summary>
public static class AudioFile
{
    public static readonly string[] Extensions = ["ogg", "opus", "oga", "mp3", "m4a", "aac", "wav", "wma", "flac", "amr", "3gp", "webm", "mp4", "mkv"];

    /// <summary>سطر لكل خطوة، بيتكتب في الـlog بتاع التطبيق.</summary>
    public static Action<string>? Trace { get; set; }

    public static byte[] ToWhisperWav(string path, CancellationToken ct = default)
    {
        if (!File.Exists(path)) throw new FileNotFoundException("ملف الصوت مش موجود", path);
        Trace?.Invoke($"Decode start: {Path.GetFileName(path)} ({new FileInfo(path).Length} bytes)");
        var sw = Stopwatch.StartNew();
        var errors = new List<string>();
        try
        {
            // القراءة جوه التطبيق ليها مهلة لوحدها (45 ثانية)، ولو علّقت بنجرب ويندوز أو ffmpeg
            using var local = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var task = Task.Run(() => DecodeManaged(path, local.Token), local.Token);
            if (!task.Wait(TimeSpan.FromSeconds(45), ct))
            {
                local.Cancel();
                throw new TimeoutException("القراءة جوه التطبيق علّقت أكتر من 45 ثانية");
            }
            var decoded = task.Result;
            if (decoded is not null)
            {
                var secs = decoded.Value.Samples.Length / (double)decoded.Value.Rate / decoded.Value.Channels;
                Trace?.Invoke($"Decoded ({decoded.Value.How}) {secs:0.0}s of audio, {decoded.Value.Rate}Hz x{decoded.Value.Channels}, in {sw.Elapsed.TotalSeconds:0.0}s");
                if (secs < 0.3) throw new InvalidOperationException("الملف اتقرا بس طلع فاضي تقريباً");
                return ToWav16kMono(decoded.Value.Samples, decoded.Value.Rate, decoded.Value.Channels);
            }
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { throw; }
        catch (AggregateException ae) when (ae.InnerException is not null) { errors.Add(ae.InnerException.Message); Trace?.Invoke("Managed decode failed: " + ae.InnerException); }
        catch (Exception e) { errors.Add(e.Message); Trace?.Invoke("Managed decode failed: " + e); }

        // ويندوز نفسه (Media Foundation) ممكن يقرا ogg لو "Web Media Extensions" متسطبة
        if (OperatingSystem.IsWindows() && errors.Count > 0)
        {
            try
            {
                using var r = new MediaFoundationReader(path);
                var (smp, rate, ch) = ReadAll(r.ToSampleProvider(), ct);
                Trace?.Invoke($"Decoded with Media Foundation: {smp.Length / (double)rate / ch:0.0}s");
                return ToWav16kMono(smp, rate, ch);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception e) { errors.Add("Windows: " + e.Message); Trace?.Invoke("Media Foundation failed: " + e.Message); }
        }

        var ffmpeg = FindFfmpeg();
        if (ffmpeg is not null)
        {
            try { Trace?.Invoke("Trying ffmpeg: " + ffmpeg); return WithFfmpeg(ffmpeg, path, ct); }
            catch (OperationCanceledException) { throw; }
            catch (Exception e) { errors.Add("ffmpeg: " + e.Message); }
        }
        throw new InvalidOperationException(
            "ما قدرتش أقرا ملف الصوت ده." + (ffmpeg is null ? " للصيغ دي حط ffmpeg.exe جنب التطبيق أو سطّبه." : "") +
            (errors.Count > 0 ? " (" + string.Join("؛ ", errors) + ")" : ""));
    }

    private static (float[] Samples, int Rate, int Channels, string How)? DecodeManaged(string path, CancellationToken ct)
    {
        var head = new byte[512];
        int n;
        using (var f = File.OpenRead(path)) n = f.Read(head, 0, head.Length);
        var headText = Encoding.ASCII.GetString(head, 0, n);

        if (headText.StartsWith("OggS", StringComparison.Ordinal))
        {
            var opus = headText.IndexOf("OpusHead", StringComparison.Ordinal);
            if (opus >= 0) { var (a, b, c) = DecodeOpus(path, opus + 9 < n ? head[opus + 9] : 1, ct); return (a, b, c, "opus"); }
            if (headText.Contains("vorbis", StringComparison.Ordinal)) { var (a, b, c) = DecodeVorbis(path, ct); return (a, b, c, "vorbis"); }
        }
        if (headText.StartsWith("RIFF", StringComparison.Ordinal))
        {
            using var r = new WaveFileReader(path);
            var (a, b, c) = ReadAll(r.ToSampleProvider(), ct);
            return (a, b, c, "wav");
        }
        if (OperatingSystem.IsWindows())
        {
            using var r = new MediaFoundationReader(path);
            var (a, b, c) = ReadAll(r.ToSampleProvider(), ct);
            return (a, b, c, "media foundation");
        }
        return null;
    }

    private static (float[], int, int) DecodeOpus(string path, int channels, CancellationToken ct)
    {
        channels = Math.Clamp(channels, 1, 2);
        OpusCodecFactory.AttemptToUseNativeLibrary = false;
        var decoder = OpusCodecFactory.CreateDecoder(48000, channels, null);
        using var fs = File.OpenRead(path);
        var ogg = new OpusOggReadStream(decoder, fs);
        var all = new List<float>();
        // حماية من اللف للأبد: المكتبة ممكن تفضل تقول فيه packets وهي مش بتطلّع حاجة لو الملف فيه حاجة غريبة
        var emptyInARow = 0;
        var maxSamples = 48000L * channels * 60 * 30; // نص ساعة صوت كحد أقصى
        long lastPos = -1; var samePos = 0;
        while (ogg.HasNextPacket)
        {
            ct.ThrowIfCancellationRequested();
            var pcm = ogg.DecodeNextPacket();
            if (pcm is null || pcm.Length == 0)
            {
                if (++emptyInARow > 200) throw new InvalidOperationException("ملف opus ما بيطلّعش صوت" + (ogg.LastError is { Length: > 0 } le ? ": " + le : ""));
            }
            else
            {
                emptyInARow = 0;
                foreach (var s in pcm) all.Add(s / 32768f);
                if (all.Count > maxSamples) throw new InvalidOperationException("الملف أطول من نص ساعة");
            }
            var pos = ogg.PagePosition;
            if (pos == lastPos) { if (++samePos > 5000) throw new InvalidOperationException("قراءة ملف opus واقفة في نفس المكان"); }
            else { lastPos = pos; samePos = 0; }
        }
        if (all.Count == 0) throw new InvalidOperationException("ملف opus فاضي" + (ogg.LastError is { Length: > 0 } e ? ": " + e : ""));
        return (all.ToArray(), 48000, channels);
    }

    private static (float[], int, int) DecodeVorbis(string path, CancellationToken ct)
    {
        using var v = new VorbisReader(path);
        var all = new List<float>();
        var buf = new float[v.SampleRate * v.Channels];
        int read;
        while ((read = v.ReadSamples(buf, 0, buf.Length)) > 0) { ct.ThrowIfCancellationRequested(); all.AddRange(buf.AsSpan(0, read).ToArray()); }
        return (all.ToArray(), v.SampleRate, v.Channels);
    }

    private static (float[], int, int) ReadAll(ISampleProvider p, CancellationToken ct = default)
    {
        var all = new List<float>();
        var buf = new float[p.WaveFormat.SampleRate * p.WaveFormat.Channels];
        int read;
        while ((read = p.Read(buf, 0, buf.Length)) > 0) { ct.ThrowIfCancellationRequested(); all.AddRange(buf.AsSpan(0, read).ToArray()); }
        return (all.ToArray(), p.WaveFormat.SampleRate, p.WaveFormat.Channels);
    }

    /// <summary>بيدمج القنوات، ويغيّر التردد لـ16kHz، ويكتب WAV.</summary>
    public static byte[] ToWav16kMono(float[] interleaved, int rate, int channels)
    {
        var frames = interleaved.Length / channels;
        var mono = new float[frames];
        for (var i = 0; i < frames; i++)
        {
            float sum = 0;
            for (var c = 0; c < channels; c++) sum += interleaved[i * channels + c];
            mono[i] = sum / channels;
        }
        ISampleProvider src = new ArraySampleProvider(mono, rate);
        if (rate != 16000) src = new WdlResamplingSampleProvider(src, 16000);
        using var ms = new MemoryStream();
        using (var w = new WaveFileWriter(new KeepOpen(ms), new WaveFormat(16000, 16, 1)))
        {
            var buf = new float[16000];
            int read;
            while ((read = src.Read(buf, 0, buf.Length)) > 0)
                for (var i = 0; i < read; i++)
                {
                    var v = Math.Clamp(buf[i], -1f, 1f);
                    w.WriteSample(v);
                }
        }
        return ms.ToArray();
    }

    private static string? FindFfmpeg()
    {
        var exe = OperatingSystem.IsWindows() ? "ffmpeg.exe" : "ffmpeg";
        var local = Path.Combine(AppContext.BaseDirectory, exe);
        if (File.Exists(local)) return local;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try { var p = Path.Combine(dir.Trim('"'), exe); if (File.Exists(p)) return p; } catch { }
        }
        return null;
    }

    private static byte[] WithFfmpeg(string ffmpeg, string path, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(ffmpeg) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "-nostdin", "-loglevel", "error", "-i", path, "-vn", "-ar", "16000", "-ac", "1", "-f", "s16le", "-" })
            psi.ArgumentList.Add(a);
        using var p = Process.Start(psi) ?? throw new InvalidOperationException("ما اشتغلش");
        using var ms = new MemoryStream();
        using var reg = ct.Register(() => { try { p.Kill(true); } catch { } });
        var err = p.StandardError.ReadToEndAsync();
        p.StandardOutput.BaseStream.CopyTo(ms);
        p.WaitForExit();
        ct.ThrowIfCancellationRequested();
        if (p.ExitCode != 0 || ms.Length < 100) throw new InvalidOperationException(err.Result.Trim());
        // PCM خام 16 بت: نحوله لأرقام ونكتب WAV بهيدر سليم
        var raw = ms.ToArray();
        var samples = new float[raw.Length / 2];
        for (var i = 0; i < samples.Length; i++) samples[i] = BitConverter.ToInt16(raw, i * 2) / 32768f;
        return ToWav16kMono(samples, 16000, 1);
    }

    private sealed class ArraySampleProvider(float[] data, int rate) : ISampleProvider
    {
        private int _pos;
        public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(rate, 1);
        public int Read(float[] buffer, int offset, int count)
        {
            var n = Math.Min(count, data.Length - _pos);
            Array.Copy(data, _pos, buffer, offset, n);
            _pos += n;
            return n;
        }
    }

    private sealed class KeepOpen(Stream inner) : Stream
    {
        public override bool CanRead => inner.CanRead;
        public override bool CanSeek => inner.CanSeek;
        public override bool CanWrite => inner.CanWrite;
        public override long Length => inner.Length;
        public override long Position { get => inner.Position; set => inner.Position = value; }
        public override void Flush() => inner.Flush();
        public override int Read(byte[] b, int o, int c) => inner.Read(b, o, c);
        public override long Seek(long o, SeekOrigin s) => inner.Seek(o, s);
        public override void SetLength(long v) => inner.SetLength(v);
        public override void Write(byte[] b, int o, int c) => inner.Write(b, o, c);
        protected override void Dispose(bool disposing) { }
    }
}
