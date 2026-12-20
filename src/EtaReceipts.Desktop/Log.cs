using System.Text;

namespace EtaReceipts.Desktop;

/// <summary>
/// ملف log جنب التطبيق: logs\app-yyyyMMdd.log. لو الفولدر ده مش بيتكتب فيه (زي Program Files)،
/// بيكتب في فولدر البيانات. ما بيكتبش أي باسورد أو بيانات دخول.
/// </summary>
public static class Log
{
    private static readonly object Gate = new();
    private static string? _folder;

    public static string Folder => _folder ??= PickFolder();

    public static string CurrentFile => Path.Combine(Folder, $"app-{DateTime.Now:yyyyMMdd}.log");

    private static string PickFolder()
    {
        foreach (var f in new[] { Path.Combine(AppContext.BaseDirectory, "logs"), Path.Combine(App.DataFolder, "logs") })
        {
            try
            {
                Directory.CreateDirectory(f);
                var probe = Path.Combine(f, ".write-test");
                File.WriteAllText(probe, "");
                File.Delete(probe);
                return f;
            }
            catch { }
        }
        return Path.GetTempPath();
    }

    public static void Info(string message) => Write("INFO", message, null);
    public static void Error(string message, Exception? e = null) => Write("ERROR", message, e);

    private static void Write(string level, string message, Exception? e)
    {
        try
        {
            var sb = new StringBuilder();
            sb.Append(DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", System.Globalization.CultureInfo.InvariantCulture)).Append(' ').Append(level).Append(' ').Append(message);
            if (e is not null) sb.AppendLine().Append(e);
            sb.AppendLine();
            lock (Gate) File.AppendAllText(CurrentFile, sb.ToString());
        }
        catch { /* الـlog ما يوقعش التطبيق أبداً */ }
    }
}
