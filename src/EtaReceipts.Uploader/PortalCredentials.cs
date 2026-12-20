namespace EtaReceipts.Uploader;

/// <summary>
/// اليوزر والباسورد من ملف credentials.txt جنب التطبيق، اللي انت بتكتبه بنفسك على جهازك.
/// الشكل:
///   username=اليوزر
///   password=الباسورد
/// أو سطرين بس: اليوزر في الأول والباسورد في التاني. السطور اللي بتبدأ بـ# بتتجاهل.
/// التطبيق ما بيكتبش الملف ده ولا بيطبع محتواه في أي مكان.
/// </summary>
public sealed class PortalCredentials
{
    public const string FileName = "credentials.txt";

    public string Username { get; }
    internal string Password { get; }

    private PortalCredentials(string username, string password) { Username = username; Password = password; }

    public static string PathIn(string folder) => Path.Combine(folder, FileName);

    /// <summary>بيرجع null لو الملف مش موجود أو ناقص.</summary>
    public static PortalCredentials? TryLoad(string folder)
    {
        var path = PathIn(folder);
        return File.Exists(path) ? Parse(File.ReadAllText(path)) : null;
    }

    public static PortalCredentials? Parse(string text)
    {
        // الباسورد ممكن يكون فيه مسافات، فبنشيل بس نهاية السطر
        var lines = text.Replace("\r\n", "\n").Split('\n')
            .Select(l => l.TrimEnd('\r'))
            .Where(l => l.Trim().Length > 0 && !l.TrimStart().StartsWith('#'))
            .ToList();

        string? user = null, pass = null;
        foreach (var l in lines)
        {
            var i = l.IndexOf('=');
            if (i <= 0) continue;
            var key = l[..i].Trim().ToLowerInvariant();
            var value = l[(i + 1)..];
            if (key is "username" or "user" or "email") user = value.Trim();
            else if (key is "password" or "pass") pass = value;
        }
        if (user is null && pass is null && lines.Count >= 2)
        {
            user = lines[0].Trim();
            pass = lines[1];
        }
        return string.IsNullOrWhiteSpace(user) || string.IsNullOrEmpty(pass) ? null : new PortalCredentials(user, pass);
    }

    public override string ToString() => $"{Username} / ******";
}
