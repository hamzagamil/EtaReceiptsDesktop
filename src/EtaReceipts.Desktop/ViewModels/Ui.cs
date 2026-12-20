using System.Globalization;

namespace EtaReceipts.Desktop.ViewModels;

/// <summary>الحاجات اللي محتاجة الشباك نفسه (الحافظة، اختيار فولدر، فتح فولدر).</summary>
public interface IUi
{
    Task CopyAsync(string text);
    Task<string?> PickFolderAsync(string? start);
    void OpenFolder(string path);
    Task<string?> PickAudioFileAsync();
}

public static class Num
{
    /// <summary>بيقبل أرقام عربي أو إنجليزي، والفاصلة العشرية نقطة أو ٫.</summary>
    public static bool TryParse(string? text, out decimal value)
    {
        var t = (text ?? "").Trim();
        var chars = t.Select(c => c switch
        {
            >= '٠' and <= '٩' => (char)('0' + (c - '٠')),
            >= '۰' and <= '۹' => (char)('0' + (c - '۰')),
            '٫' or ',' => '.',
            _ => c,
        }).ToArray();
        return decimal.TryParse(new string(chars), NumberStyles.Number, CultureInfo.InvariantCulture, out value);
    }

    public static string Show(decimal v) => v.ToString("#,0.00", CultureInfo.InvariantCulture);
}
