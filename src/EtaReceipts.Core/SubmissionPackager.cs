using System.IO.Compression;
using System.Text;

namespace EtaReceipts.Core;

/// <summary>حدود صفحة Upload Receipts زي ما ظاهرة على البوابة.</summary>
public sealed record UploadLimits(
    int MaxFilesPerZip = 100,
    int MaxReceiptsPerFile = 500,
    long MaxFileBytes = 2560 * 1024,
    long MaxZipBytes = 25L * 1024 * 1024);

public sealed record SubmissionFile(string Name, IReadOnlyList<ReceiptRecord> Receipts, string Json)
{
    public long Bytes => Encoding.UTF8.GetByteCount(Json);
}

public sealed record ZipPackage(string Path, IReadOnlyList<SubmissionFile> Files)
{
    public int ReceiptCount => Files.Sum(f => f.Receipts.Count);
}

/// <summary>
/// بيقسم الإيصالات على ملفات JSON (كل ملف = submission بنفس شكل جسم طلب الـAPI:
/// {"receipts":[...],"signatures":[]}) وبيحط الملفات في ZIP واحد أو أكتر جوه الحدود.
/// الترتيب محفوظ: الإيصالات بترتيب الإصدار، عشان سلسلة previousUUID.
/// حجم الـZIP بنحسبه على الحجم قبل الضغط، فالـZIP الحقيقي دايماً أصغر من الحد.
/// </summary>
public static class SubmissionPackager
{
    public static string SubmissionJson(IEnumerable<ReceiptRecord> receipts)
    {
        var sb = new StringBuilder("{\"receipts\":[");
        var first = true;
        foreach (var r in receipts)
        {
            if (!first) sb.Append(',');
            first = false;
            sb.Append(r.DocumentJson);
        }
        sb.Append("],\"signatures\":[]}");
        return sb.ToString();
    }

    public static List<SubmissionFile> SplitIntoFiles(IReadOnlyList<ReceiptRecord> receipts, UploadLimits limits)
    {
        var files = new List<SubmissionFile>();
        var current = new List<ReceiptRecord>();
        long overhead = Encoding.UTF8.GetByteCount(SubmissionJson([]));
        long size = overhead;

        void Flush()
        {
            if (current.Count == 0) return;
            files.Add(new SubmissionFile($"submission-{files.Count + 1:000}.json", current.ToList(), SubmissionJson(current)));
            current.Clear();
            size = overhead;
        }

        foreach (var r in receipts)
        {
            long add = Encoding.UTF8.GetByteCount(r.DocumentJson) + (current.Count > 0 ? 1 : 0);
            if (overhead + Encoding.UTF8.GetByteCount(r.DocumentJson) > limits.MaxFileBytes)
                throw new InvalidOperationException($"الإيصال {r.ReceiptNumber} لوحده أكبر من حد ملف الـJSON");
            if (current.Count >= limits.MaxReceiptsPerFile || size + add > limits.MaxFileBytes) Flush();
            add = Encoding.UTF8.GetByteCount(r.DocumentJson) + (current.Count > 0 ? 1 : 0);
            current.Add(r);
            size += add;
        }
        Flush();
        return files;
    }

    /// <summary>يجمّع الملفات في مجموعات، كل مجموعة = ZIP واحد.</summary>
    public static List<List<SubmissionFile>> GroupIntoZips(IReadOnlyList<SubmissionFile> files, UploadLimits limits)
    {
        var zips = new List<List<SubmissionFile>>();
        var current = new List<SubmissionFile>();
        long size = 0;
        foreach (var f in files)
        {
            if (current.Count >= limits.MaxFilesPerZip || (current.Count > 0 && size + f.Bytes > limits.MaxZipBytes))
            {
                zips.Add(current);
                current = [];
                size = 0;
            }
            current.Add(f);
            size += f.Bytes;
        }
        if (current.Count > 0) zips.Add(current);
        return zips;
    }

    /// <summary>يكتب ملفات الـZIP في الفولدر ويرجع قايمتها بالترتيب اللي لازم تترفع بيه.</summary>
    public static List<ZipPackage> Export(IReadOnlyList<ReceiptRecord> receipts, string folder, DateTimeOffset now, UploadLimits? limits = null)
    {
        limits ??= new UploadLimits();
        if (receipts.Count == 0) return [];
        Directory.CreateDirectory(folder);
        var files = SplitIntoFiles(receipts, limits);
        var groups = GroupIntoZips(files, limits);
        var stamp = now.ToLocalTime().ToString("yyyyMMdd-HHmmss", System.Globalization.CultureInfo.InvariantCulture);
        var result = new List<ZipPackage>();
        for (var i = 0; i < groups.Count; i++)
        {
            var path = System.IO.Path.Combine(folder, $"eta-receipts-{stamp}-{i + 1:00}.zip");
            // الأسماء جوه كل ZIP بتبدأ من 001
            var renamed = groups[i].Select((f, j) => f with { Name = $"submission-{j + 1:000}.json" }).ToList();
            using (var fs = File.Create(path))
            using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
            {
                foreach (var f in renamed)
                {
                    var entry = zip.CreateEntry(f.Name, CompressionLevel.Optimal);
                    using var w = new StreamWriter(entry.Open(), new UTF8Encoding(false));
                    w.Write(f.Json);
                }
            }
            if (new FileInfo(path).Length > limits.MaxZipBytes) throw new InvalidOperationException("ملف الـZIP طلع أكبر من 25 ميجا");
            result.Add(new ZipPackage(path, renamed));
        }
        return result;
    }
}
