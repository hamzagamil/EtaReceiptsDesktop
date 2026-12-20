using EtaReceipts.Core;
using Microsoft.Playwright;

namespace EtaReceipts.Uploader;

public enum SignInResult
{
    /// <summary>مفيش credentials.txt أو ناقص: انت بتسجل بنفسك.</summary>
    NoCredentials,
    /// <summary>ما لقيناش خانة الباسورد في الصفحة.</summary>
    NoForm,
    /// <summary>اتملت الخانات بس الصفحة فيها captcha، فما دوسناش دخول.</summary>
    FilledCaptchaPresent,
    /// <summary>اتملت الخانات واتداس دخول، والصفحة لسه بتطلب حاجة (كود، أو بيانات غلط).</summary>
    SubmittedNeedsAttention,
    /// <summary>اتملت الخانات واتداس دخول، وخانة الباسورد اختفت.</summary>
    Submitted,
}

/// <summary>
/// بيفتح بوابة المصلحة في متصفح ظاهر (Edge أو Chrome المتسطب على الجهاز).
///  - لو فيه credentials.txt جنب التطبيق، بيملا اليوزر والباسورد ويدوس دخول.
///    أي كود تحقق أو captcha بيقف عندها وانت اللي بتكمّل.
///  - لو مفيش، تسجيل الدخول عليك انت.
///  - كل مرة بيفتح جلسة جديدة ونضيفة، ولما تقفل المتصفح الجلسة بتتمسح.
///  - بعد ما تفتح صفحة Upload Receipts، التطبيق بيختار ملف الـZIP في خانة الرفع بس.
///    زرار الرفع نفسه انت اللي بتدوس عليه.
/// </summary>
public sealed class PortalUploader : IAsyncDisposable
{
    private IPlaywright? _playwright;
    private IBrowser? _browser;
    private IBrowserContext? _context;

    // الصلاحية اللي البوابة نفسها بتبعتها مع طلباتها لما تكون مسجل. بتفضل في الذاكرة بس لحد ما المتصفح يتقفل.
    private string? _apiBase;
    private string? _apiAuth;

    public bool IsOpen => _browser is { IsConnected: true };
    public string BrowserName { get; private set; } = "";

    public event Action? Closed;

    /// <summary>يفتح المتصفح على عنوان البوابة، ولو فيه بيانات دخول يحاول يسجل بيها.</summary>
    public async Task<SignInResult> OpenAsync(string portalUrl, PortalCredentials? credentials = null)
    {
        if (!portalUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("عنوان البوابة لازم يبدأ بـhttps://");

        if (IsOpen && _context is not null)
        {
            var p = _context.Pages.LastOrDefault() ?? await _context.NewPageAsync();
            await p.BringToFrontAsync();
            return credentials is null ? SignInResult.NoCredentials : await SignInAsync(p, credentials);
        }

        await DisposeAsync();
        _playwright = await Playwright.CreateAsync();
        Exception? last = null;
        foreach (var (channel, name) in new[] { ("msedge", "Microsoft Edge"), ("chrome", "Google Chrome") })
        {
            try
            {
                _browser = await _playwright.Chromium.LaunchAsync(new() { Headless = false, Channel = channel });
                BrowserName = name;
                break;
            }
            catch (PlaywrightException e) { last = e; }
        }
        if (_browser is null)
            throw new InvalidOperationException("مش لاقي Microsoft Edge ولا Google Chrome على الجهاز. سطّب واحد منهم وجرب تاني.", last);

        _browser.Disconnected += (_, _) => { _apiAuth = null; _apiBase = null; Closed?.Invoke(); };
        _context = await _browser.NewContextAsync(new() { Locale = "ar-EG", ViewportSize = ViewportSize.NoViewport, AcceptDownloads = true });
        _context.Request += (_, req) =>
        {
            try
            {
                var u = new Uri(req.Url);
                if (!u.Host.EndsWith("eta.gov.eg", StringComparison.OrdinalIgnoreCase) || !u.AbsolutePath.Contains("/api/", StringComparison.OrdinalIgnoreCase)) return;
                if (req.Headers.TryGetValue("authorization", out var a) && a.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                {
                    _apiAuth = a;
                    _apiBase = $"{u.Scheme}://{u.Authority}";
                }
            }
            catch (UriFormatException) { }
        };
        var page = await _context.NewPageAsync();
        await page.GotoAsync(portalUrl, new() { WaitUntil = WaitUntilState.DOMContentLoaded, Timeout = 60_000 });
        return credentials is null ? SignInResult.NoCredentials : await SignInAsync(page, credentials);
    }

    private static readonly string[] UserSelectors =
    [
        "input[type=email]", "input[name*=user i]", "input[id*=user i]", "input[name*=email i]", "input[id*=email i]",
        "input[name*=login i]", "input[autocomplete=username]", "input[type=text]", "input:not([type])",
    ];

    private static readonly string[] SubmitSelectors =
    [
        "button[type=submit]", "input[type=submit]",
        "button:has-text('Login')", "button:has-text('Log in')", "button:has-text('Sign in')", "button:has-text('تسجيل الدخول')", "button:has-text('دخول')",
    ];

    /// <summary>
    /// بيدور على خانة باسورد ظاهرة (في الصفحة أو أي frame). لو مش ظاهرة، بيدوس على زرار/لينك
    /// "تسجيل الدخول" مرة واحدة ويستنى صفحة الدخول. بعدها يملا اليوزر والباسورد ويدوس دخول.
    /// لو فيه captcha ما بيدوسش، ولو بعد الدخول طلع كود تحقق بيسيبه لك.
    /// </summary>
    private async Task<SignInResult> SignInAsync(IPage page, PortalCredentials creds)
    {
        var form = await FindPasswordAsync(page, TimeSpan.FromSeconds(15));
        if (form is null)
        {
            var login = page.Locator("a, button").Filter(new() { HasTextRegex = new System.Text.RegularExpressions.Regex("تسجيل الدخول|دخول|Log ?in|Sign ?in", System.Text.RegularExpressions.RegexOptions.IgnoreCase) });
            if (await login.CountAsync() > 0)
            {
                try { await login.First.ClickAsync(new() { Timeout = 10_000 }); } catch (PlaywrightException) { }
                page = _context!.Pages.LastOrDefault(p => !p.IsClosed) ?? page;
                form = await FindPasswordAsync(page, TimeSpan.FromSeconds(30));
            }
        }
        if (form is null) return SignInResult.NoForm;
        var (frame, password) = form.Value;

        // اليوزر بندوّر عليه جوه نفس الفورم اللي فيه الباسورد الأول
        var forms = frame.Locator("form:has(input[type=password])");
        ILocator scope = await forms.CountAsync() > 0 ? forms.First : frame.Locator("body");
        ILocator? user = null;
        foreach (var sel in UserSelectors)
        {
            var l = scope.Locator(sel + ":visible");
            if (await l.CountAsync() > 0) { user = l.First; break; }
        }
        if (user is not null) await user.FillAsync(creds.Username);
        await password.FillAsync(creds.Password);

        if (await HasCaptchaAsync(page)) return SignInResult.FilledCaptchaPresent;

        var pressed = false;
        foreach (var sel in SubmitSelectors)
        {
            var b = scope.Locator(sel + ":visible");
            if (await b.CountAsync() == 0) continue;
            try { await b.First.ClickAsync(new() { Timeout = 5_000 }); pressed = true; break; } catch (PlaywrightException) { }
        }
        if (!pressed) await password.PressAsync("Enter");

        try { await page.WaitForLoadStateAsync(LoadState.NetworkIdle, new() { Timeout = 20_000 }); } catch (TimeoutException) { } catch (PlaywrightException) { }
        var still = await FindPasswordAsync(_context!.Pages.LastOrDefault(p => !p.IsClosed) ?? page, TimeSpan.FromSeconds(2));
        return still is null ? SignInResult.Submitted : SignInResult.SubmittedNeedsAttention;
    }

    private async Task<(IFrame Frame, ILocator Password)?> FindPasswordAsync(IPage page, TimeSpan wait)
    {
        var until = DateTime.UtcNow + wait;
        do
        {
            foreach (var p in _context!.Pages.Where(x => !x.IsClosed).Reverse())
                foreach (var f in p.Frames)
                {
                    try
                    {
                        var l = f.Locator("input[type=password]:visible");
                        if (await l.CountAsync() > 0) return (f, l.First);
                    }
                    catch (PlaywrightException) { }
                }
            await Task.Delay(500);
        } while (DateTime.UtcNow < until);
        return null;
    }

    private static async Task<bool> HasCaptchaAsync(IPage page)
    {
        if (page.Frames.Any(f => f.Url.Contains("captcha", StringComparison.OrdinalIgnoreCase))) return true;
        try
        {
            return await page.Locator("[class*=captcha i]:visible, [id*=captcha i]:visible, img[src*=captcha i]:visible, input[name*=captcha i]:visible").CountAsync() > 0;
        }
        catch (PlaywrightException) { return false; }
    }

    /// <summary>
    /// يدور على خانة اختيار الملف في الصفحة اللي قدامك (وأي frame جواها) ويحط فيها ملف الـZIP.
    /// ما بيدوسش على أي زرار.
    /// </summary>
    public async Task<string> AttachZipAsync(string zipPath)
    {
        if (_context is null || !IsOpen) throw new InvalidOperationException("افتح البوابة الأول.");
        if (!File.Exists(zipPath)) throw new FileNotFoundException("ملف الـZIP مش موجود", zipPath);

        // الصفحة اللي اتفتحت آخر حاجة غالباً هي اللي انت واقف عليها
        foreach (var page in _context.Pages.Reverse())
        {
            if (page.IsClosed) continue;
            foreach (var frame in page.Frames)
            {
                var inputs = frame.Locator("input[type=file]");
                var count = await inputs.CountAsync();
                if (count == 0) continue;
                // لو فيه أكتر من خانة، نفضل اللي بتقبل zip
                var target = inputs.First;
                for (var i = 0; i < count; i++)
                {
                    var accept = await inputs.Nth(i).GetAttributeAsync("accept") ?? "";
                    if (accept.Contains("zip", StringComparison.OrdinalIgnoreCase)) { target = inputs.Nth(i); break; }
                }
                await target.SetInputFilesAsync(zipPath);
                await page.BringToFrontAsync();
                return page.Url;
            }
        }
        throw new InvalidOperationException("مش لاقي خانة اختيار ملف في الصفحة. افتح صفحة Receipts ثم Upload Receipts وجرب تاني.");
    }

    /// <summary>
    /// بيقرا كل الأكواد المعتمدة بتاعتك من البوابة (GET بس، ما بيغيرش حاجة):
    /// GET {api}/api/v1.0/codetypes/requests/my?Status=Approved&amp;Ps=..&amp;Pn=..
    /// بيستخدم نفس الصلاحية اللي البوابة بتبعتها بعد ما تسجل دخول، فلازم تكون فتحت أي صفحة جوه البوابة.
    /// </summary>
    public async Task<List<PortalCode>> FetchMyCodesAsync(IProgress<string>? progress = null)
    {
        if (_context is null || !IsOpen) throw new InvalidOperationException("افتح البوابة وسجّل دخول الأول.");
        for (var i = 0; i < 20 && _apiAuth is null; i++) await Task.Delay(500);
        if (_apiAuth is null || _apiBase is null)
            throw new InvalidOperationException("لسه ما شفتش البوابة بتكلم السيرفر بتاعها بعد الدخول. افتح أي صفحة جوه البوابة (زي صفحة الأكواد أو الإيصالات) وجرب تاني.");

        var all = new List<PortalCode>();
        var pageSize = 100;
        for (var pn = 1; pn <= 500; pn++)
        {
            var url = $"{_apiBase}/api/v1.0/codetypes/requests/my?Status=Approved&Ps={pageSize}&Pn={pn}";
            var resp = await _context.APIRequest.GetAsync(url, new()
            {
                Headers = new Dictionary<string, string> { ["Authorization"] = _apiAuth, ["Accept"] = "application/json", ["Accept-Language"] = "ar" },
                Timeout = 60_000,
            });
            if (resp.Status == 400 && pn == 1 && pageSize > 10) { pageSize = 10; pn = 0; continue; }
            if (resp.Status == 401 || resp.Status == 403)
                throw new InvalidOperationException("البوابة رفضت الطلب (انتهت الجلسة أو مفيش صلاحية). سجّل دخول تاني وجرب.");
            if (!resp.Ok) throw new InvalidOperationException($"البوابة ردت بـ{resp.Status} في صفحة {pn}.");
            var (codes, pages) = PortalCodes.Parse(await resp.TextAsync());
            all.AddRange(codes);
            progress?.Report($"صفحة {pn}: {codes.Count} كود (المجموع {all.Count})");
            if (codes.Count == 0 || (pages is int p && pn >= p) || (pages is null && codes.Count < pageSize)) break;
        }
        return all;
    }

    public async ValueTask DisposeAsync()
    {
        try { if (_context is not null) await _context.CloseAsync(); } catch { }
        try { if (_browser is not null) await _browser.CloseAsync(); } catch { }
        _playwright?.Dispose();
        _context = null; _browser = null; _playwright = null; _apiAuth = null; _apiBase = null;
    }
}
