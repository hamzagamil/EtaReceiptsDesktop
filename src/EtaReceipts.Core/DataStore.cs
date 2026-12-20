using System.Text.Encodings.Web;
using System.Text.Json;

namespace EtaReceipts.Core;

/// <summary>
/// تخزين محلي في فولدر واحد (افتراضياً %AppData%\EtaReceiptsDesktop):
/// settings.json و items.json و receipts.json. الكتابة بتعدي على ملف مؤقت الأول عشان ما يبوظش لو الجهاز فصل.
/// </summary>
public sealed class DataStore(string folder)
{
    public string Folder { get; } = folder;

    private static readonly JsonSerializerOptions Options = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public static string DefaultFolder() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "EtaReceiptsDesktop");

    public AppSettings LoadSettings() => Load<AppSettings>("settings.json") ?? new AppSettings();
    public void SaveSettings(AppSettings s) => Save("settings.json", s);

    public List<CatalogItem> LoadItems() => Load<List<CatalogItem>>("items.json") ?? [];
    public void SaveItems(List<CatalogItem> items) => Save("items.json", items);

    public List<ReceiptRecord> LoadReceipts() => Load<List<ReceiptRecord>>("receipts.json") ?? [];
    public void SaveReceipts(List<ReceiptRecord> receipts) => Save("receipts.json", receipts);

    public List<ReceivedInvoice> LoadReceived() => Load<List<ReceivedInvoice>>("received.json") ?? [];
    public void SaveReceived(List<ReceivedInvoice> invoices) => Save("received.json", invoices);

    private T? Load<T>(string name)
    {
        var path = Path.Combine(Folder, name);
        if (!File.Exists(path)) return default;
        return JsonSerializer.Deserialize<T>(File.ReadAllText(path), Options);
    }

    private void Save<T>(string name, T value)
    {
        Directory.CreateDirectory(Folder);
        var path = Path.Combine(Folder, name);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(value, Options));
        File.Move(tmp, path, overwrite: true);
    }
}
