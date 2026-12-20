using Avalonia;
using Avalonia.Headless;
using Avalonia.Threading;
using EtaReceipts.Core;
using EtaReceipts.Desktop;
using EtaReceipts.Desktop.ViewModels;
using EtaReceipts.Desktop.Views;

// تجربة الشاشات من غير شاشة: بتفتح التطبيق، تستورد إيصال، تصدر إيصالين، تعمل ZIP، وتصوّر كل تبويب.
// الاستخدام: UiSmoke <مجلد الصور> [ملف إيصال JSON اختياري]
var outDir = args.Length > 0 ? args[0] : "shots";
var sample = args.Length > 1 ? File.ReadAllText(args[1]) : null;
Directory.CreateDirectory(outDir);

AppBuilder.Configure<App>().UseSkia().UseHeadless(new AvaloniaHeadlessPlatformOptions { UseHeadlessDrawing = false }).SetupWithoutStarting();

var data = Path.Combine(Path.GetTempPath(), "eta-ui-" + Guid.NewGuid().ToString("N"));
var export = Path.Combine(data, "zips");
var window = new MainWindow { Width = 1180, Height = 780 };
var vm = new MainViewModel(new ReceiptBook(new DataStore(data)), new NoUi());
window.DataContext = vm;
window.Show();

void Shot(int tab, string name)
{
    vm.SelectedTab = tab;
    Dispatcher.UIThread.RunJobs();
    window.UpdateLayout();
    var frame = window.CaptureRenderedFrame();
    frame?.Save(Path.Combine(outDir, name + ".png"));
    Console.WriteLine("shot " + name + (frame is null ? " (null)" : ""));
}

Shot(0, "1-settings-empty");
var s = vm.SettingsPage;
if (sample is not null)
{
    s.ImportText = sample;
    s.ImportCommand.Execute(null);
}
else
{
    s.Model.Rin = "123456789"; s.Model.CompanyTradeName = "نشاط تجريبي"; s.Model.ActivityCode = "4772";
    s.Model.Governate = "القاهرة"; s.Model.RegionCity = "مدينة نصر"; s.Model.Street = "شارع تجريبي"; s.Model.BuildingNumber = "1";
}
s.Model.ExportFolder = export;
s.SaveCommand.Execute(null);
Console.WriteLine("settings: " + s.Message.Replace('\n', ' ') + " | " + s.ImportMessage.Replace('\n', ' ') + " | problems=" + s.Problems);
Shot(0, "2-settings-filled");

var items = vm.ItemsPage;
items.NewCommand.Execute(null);
items.Name = "صنف تجريبي بضريبة"; items.ItemType = "EGS"; items.ItemCode = $"EG-{vm.Book.Settings.Rin}-100"; items.UnitType = "EA"; items.PriceText = "٨٥"; items.Vat14 = true;
items.SaveCommand.Execute(null);
Console.WriteLine("item: " + items.Message + " count=" + vm.Book.Items.Count);
Shot(1, "3-items");

var nr = vm.NewReceiptPage;
// بحث + سعر مكتوب
nr.Search = "كابري"; Console.WriteLine("search: " + nr.MatchesInfo);
nr.SelectedMatch = nr.Matches[0]; nr.QuantityText = "2"; nr.PriceText = "110"; nr.SavePrice = false; nr.AddLineCommand.Execute(null);
Console.WriteLine("line1 price: " + nr.Lines[0].PriceText + " msg=" + nr.Message);
nr.Search = "تجريبي"; nr.SelectedMatch = nr.Matches[0]; nr.QuantityText = "1"; nr.DiscountText = "5"; nr.AddLineCommand.Execute(null);
// تعديل السعر في سطر
nr.SelectedLine = nr.Lines[0]; nr.PriceText = "108"; nr.UpdateLineCommand.Execute(null);
Console.WriteLine("edited: " + nr.Lines[0].PriceText + " " + nr.Message);
// الصوت من نص مكتوب، زي جملة صيدلية حقيقية
items.NewCommand.Execute(null);
items.Name = "دواء دوسباتلين ريتارد 200 مجم"; items.ItemType = "GS1"; items.ItemCode = "6221025012345"; items.UnitType = "BOX"; items.PriceText = ""; items.Vat14 = false;
items.SaveCommand.Execute(null);
nr.Refresh();
nr.Transcript = "اسم العميل أحمد هشام، اسم الدوا دوسباتلين ريتارد 200 مجم اقراص، واتنين كابريس بمية وتمانية، وتلاتة فولتارين بتلاتين";
nr.ApplyTranscriptCommand.Execute(null);
Console.WriteLine("voice: " + nr.VoiceNotes.Replace('\n', ' ') + " || " + nr.VoiceProblems.Replace('\n', ' '));
Console.WriteLine("buyer: " + nr.BuyerName + " | msg: " + nr.Message);
Shot(2, "4a-voice-pharmacy");
nr.IssueCommand.Execute(null);
Console.WriteLine("issue blocked: " + nr.Message);
nr.PriceText = "22"; nr.SavePrice = false; nr.UpdateLineCommand.Execute(null);
Shot(2, "4-new-receipt");
await nr.UploadAudioCommand.ExecuteAsync(null);
Console.WriteLine("upload without model: " + nr.VoiceStatus + " | needModel=" + nr.NeedModel);
Shot(2, "4b-voice-no-model");
nr.IssueCommand.Execute(null);
Console.WriteLine("issue1: " + nr.Message);
nr.Search = ""; nr.SelectedMatch = nr.Matches[0]; nr.QuantityText = "1"; nr.PriceText = "108"; nr.AddLineCommand.Execute(null);
nr.IssueCommand.Execute(null);
Console.WriteLine("issue2: " + nr.Message);

vm.ReceiptsPage.Selected = vm.ReceiptsPage.Rows[0];
vm.ReceiptsPage.CheckChainCommand.Execute(null);
Console.WriteLine("chain: " + vm.ReceiptsPage.Message);
Shot(3, "5-receipts");

vm.ExportPage.ExportCommand.Execute(null);
Console.WriteLine("export: " + vm.ExportPage.Message);
Shot(4, "6-export");

foreach (var r in vm.Book.Receipts) Console.WriteLine($"{r.ReceiptNumber} prev={r.PreviousUuid[..Math.Min(8, r.PreviousUuid.Length)]} uuid={r.Uuid[..8]} zip={r.ExportedZip}");
Console.WriteLine("data folder: " + data);

sealed class NoUi : IUi
{
    public Task CopyAsync(string text) => Task.CompletedTask;
    public Task<string?> PickFolderAsync(string? start) => Task.FromResult<string?>(null);
    public void OpenFolder(string path) { }
    public Task<string?> PickAudioFileAsync() => Task.FromResult<string?>(null);
}
