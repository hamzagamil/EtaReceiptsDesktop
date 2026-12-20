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
    // صفحات الأكواد اللي البوابة نفسها طلبتها وانت بتتنقل فيها (زي تبويب All usage): المسار → آخر عنوان كامل
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, Uri> _codeLists = new(StringComparer.OrdinalIgnoreCase);
    // طلبات أكواد شفناها بس شكل ردها مش مفهوم (عشان تبعتها لو حاجة ناقصة). المسار بس، من غير بيانات.
    private readonly System.Collections.Concurrent.ConcurrentDictionary<string, byte> _unknownCodePaths = new(StringComparer.OrdinalIgnoreCase);
    public IReadOnlyCollection<string> UnknownCodePaths => _unknownCodePaths.Keys.Except(_codeLists.Keys, StringComparer.OrdinalIgnoreCase).ToList();
    private const string ApprovedPath = "/api/v1.0/codetypes/requests/my";
    // آخر قايمة مستندات البوابة طلبتها وانت بتتنقل فيها
    private Uri? _portalDocList;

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
        _context.Response += async (_, resp) =>
        {
            try
            {
                var u = new Uri(resp.Url);
                if (!u.Host.EndsWith("eta.gov.eg", StringComparison.OrdinalIgnoreCase)) return;
                if (!u.AbsolutePath.Contains("/api/", StringComparison.OrdinalIgnoreCase)) return;
                var isDocs = u.AbsolutePath.Contains("/documents", StringComparison.OrdinalIgnoreCase);
                if (isDocs) Trace?.Invoke($"Portal request: {resp.Request.Method} {u.GetLeftPart(UriPartial.Path)}{u.Query} → {resp.Status}");
                if (resp.Request.Method != "GET" || resp.Status != 200) return;
                if (!(resp.Headers.TryGetValue("content-type", out var ct) && ct.Contains("json", StringComparison.OrdinalIgnoreCase))) return;
                if (isDocs && !u.AbsolutePath.EndsWith("/raw", StringComparison.OrdinalIgnoreCase) && !u.AbsolutePath.EndsWith("/details", StringComparison.OrdinalIgnoreCase))
                {
                    // قايمة مستندات البوابة نفسها طلبتها (زي صفحة المستندات): بنحفظ العنوان عشان نعيده بكل الصفحات والفترات
                    var body = await resp.TextAsync();
                    var n = Purchases.ParseSearch(body).Items.Count;
                    Trace?.Invoke($"Portal document list: {n} parsed. Body starts: {Snip(body)}");
                    if (n > 0) _portalDocList = u;
                    return;
                }
                if (!u.AbsolutePath.Contains("code", StringComparison.OrdinalIgnoreCase)) return;
                var (codes, _) = PortalCodes.Parse(await resp.TextAsync());
                if (codes.Count > 0) _codeLists[u.AbsolutePath] = u;
                else _unknownCodePaths[u.AbsolutePath] = 0;
            }
            catch { /* أي رد مش مفهوم بنتجاهله */ }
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

    public sealed record CodeSource(string Path, int Pages, int Codes);

    /// <summary>
    /// بيقرا أكوادك من البوابة (GET بس، ما بيغيرش حاجة):
    ///  1) طلبات الأكواد المعتمدة: GET {api}/api/v1.0/codetypes/requests/my?Status=Approved
    ///  2) أي قايمة أكواد تانية البوابة عرضتها وانت بتتنقل (زي تبويب All usage)، بكل صفحاتها.
    /// بيستخدم نفس صلاحية الجلسة اللي البوابة بتبعتها بعد ما تسجل دخول.
    /// </summary>
    public async Task<(List<PortalCode> Codes, List<CodeSource> Sources)> FetchMyCodesAsync(IProgress<string>? progress = null)
    {
        if (_context is null || !IsOpen) throw new InvalidOperationException("افتح البوابة وسجّل دخول الأول.");
        for (var i = 0; i < 20 && _apiAuth is null; i++) await Task.Delay(500);
        if (_apiAuth is null || _apiBase is null)
            throw new InvalidOperationException("لسه ما شفتش البوابة بتكلم السيرفر بتاعها بعد الدخول. افتح أي صفحة جوه البوابة (زي صفحة الأكواد) وجرب تاني.");

        var all = new List<PortalCode>();
        var sources = new List<CodeSource>();

        var approved = new Uri($"{_apiBase}{ApprovedPath}?Status=Approved&Ps=100&Pn=1");
        var (a, ap) = await ReadAllPagesAsync(approved, progress, "الأكواد المعتمدة");
        all.AddRange(a);
        sources.Add(new CodeSource(ApprovedPath, ap, a.Count));

        foreach (var (path, url) in _codeLists.Where(x => !x.Key.Equals(ApprovedPath, StringComparison.OrdinalIgnoreCase)).ToList())
        {
            var (c, cp) = await ReadAllPagesAsync(url, progress, path);
            all.AddRange(c);
            sources.Add(new CodeSource(path, cp, c.Count));
        }
        return (all, sources);
    }

    private static readonly string[] PageKeys = ["Pn", "PageNumber", "pageIndex", "page", "pageNo"];
    private static readonly string[] SizeKeys = ["Ps", "PageSize", "size", "limit", "pageLength"];

    /// <summary>بيلف على صفحات نفس الطلب بتغيير رقم الصفحة بس، لحد ما الصفحات تخلص.</summary>
    private async Task<(List<PortalCode>, int)> ReadAllPagesAsync(Uri template, IProgress<string>? progress, string label)
    {
        var query = System.Web.HttpUtility.ParseQueryString(template.Query);
        string? pageKey = query.AllKeys.FirstOrDefault(k => k is not null && PageKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
        string? sizeKey = query.AllKeys.FirstOrDefault(k => k is not null && SizeKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
        pageKey ??= "Pn";
        sizeKey ??= "Ps";
        var startPage = int.TryParse(query[pageKey], out var sp) && sp == 0 ? 0 : 1;
        var size = int.TryParse(query[sizeKey], out var sz) ? Math.Max(sz, 100) : 100;

        var codes = new List<PortalCode>();
        var pagesRead = 0;
        for (var pn = startPage; pn < startPage + 500; pn++)
        {
            query[pageKey] = pn.ToString(System.Globalization.CultureInfo.InvariantCulture);
            query[sizeKey] = size.ToString(System.Globalization.CultureInfo.InvariantCulture);
            var url = new UriBuilder(template) { Query = query.ToString() }.Uri.ToString();
            var resp = await _context!.APIRequest.GetAsync(url, new()
            {
                Headers = new Dictionary<string, string> { ["Authorization"] = _apiAuth!, ["Accept"] = "application/json", ["Accept-Language"] = "ar" },
                Timeout = 60_000,
            });
            if (resp.Status == 400 && pn == startPage && size > 10) { size = 10; pn--; continue; }
            if (resp.Status == 401 || resp.Status == 403)
                throw new InvalidOperationException("البوابة رفضت الطلب (انتهت الجلسة أو مفيش صلاحية). سجّل دخول تاني وجرب.");
            if (!resp.Ok) throw new InvalidOperationException($"البوابة ردت بـ{resp.Status} في {label} صفحة {pn}.");
            var (page, pages) = PortalCodes.Parse(await resp.TextAsync());
            pagesRead++;
            // لو البوابة رجّعت نفس الصفحة تاني (مش بتفهم رقم الصفحة)، نوقف
            if (page.Count > 0 && codes.Count >= page.Count && page.Select(x => x.ItemCode).SequenceEqual(codes.TakeLast(page.Count).Select(x => x.ItemCode))) break;
            codes.AddRange(page);
            progress?.Report($"{label}: صفحة {pagesRead}، {codes.Count} كود");
            if (page.Count == 0 || (pages is int p && pn - startPage + 1 >= p) || (pages is null && page.Count < size)) break;
        }
        return (codes, pagesRead);
    }

    // ===================== الفواتير المستلمة (المشتريات) =====================

    private static readonly System.Text.RegularExpressions.Regex DocumentsLink =
        new("^\\s*(Documents|المستندات|الوثائق)\\s*$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    private static readonly System.Text.RegularExpressions.Regex InvoicesMenu =
        new("^\\s*(Invoices|الفواتير)\\s*$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static bool IsDocListResponse(IResponse r)
    {
        try
        {
            var u = new Uri(r.Url);
            return u.Host.EndsWith("eta.gov.eg", StringComparison.OrdinalIgnoreCase)
                && u.AbsolutePath.Contains("/documents/", StringComparison.OrdinalIgnoreCase)
                && (u.AbsolutePath.EndsWith("/recent", StringComparison.OrdinalIgnoreCase) || u.AbsolutePath.EndsWith("/search", StringComparison.OrdinalIgnoreCase));
        }
        catch (UriFormatException) { return false; }
    }

    /// <summary>
    /// بيروح لصفحة المستندات في البوابة (INVOICES ← Documents)، اللي فيها الفواتير المستلمة:
    /// بيدوس على «Documents» في القايمة، ولو مش ظاهر بيفتح قسم «INVOICES» الأول، ولو برضه مش لاقيه بيفتح عنوان الصفحة على طول.
    /// بيرجع true لما قايمة المستندات تحمّل.
    /// </summary>
    public async Task<bool> OpenReceivedPageAsync()
    {
        if (_context is null || !IsOpen) throw new InvalidOperationException("افتح البوابة وسجّل دخول الأول.");
        var page = _context.Pages.LastOrDefault(p => !p.IsClosed) ?? throw new InvalidOperationException("مفيش صفحة مفتوحة في المتصفح.");
        await page.BringToFrontAsync();
        var loaded = page.WaitForResponseAsync(IsDocListResponse, new() { Timeout = 20_000 });

        async Task<bool> Click(System.Text.RegularExpressions.Regex text)
        {
            var l = page.Locator("a:visible, button:visible, [role=menuitem]:visible, li:visible > span, mat-list-item:visible").Filter(new() { HasTextRegex = text });
            if (await l.CountAsync() == 0) return false;
            try { await l.Last.ClickAsync(new() { Timeout = 8_000 }); return true; } catch (PlaywrightException) { return false; }
        }

        var how = "menu";
        if (!await Click(DocumentsLink))
        {
            if (await Click(InvoicesMenu)) await Task.Delay(800);
            if (!await Click(DocumentsLink))
            {
                how = "url";
                var origin = new Uri(page.Url).GetLeftPart(UriPartial.Authority);
                if (!origin.Contains("eta.gov.eg", StringComparison.OrdinalIgnoreCase)) origin = "https://invoicing.eta.gov.eg";
                try { await page.GotoAsync(origin + "/documents", new() { WaitUntil = WaitUntilState.DOMContentLoaded, Timeout = 60_000 }); }
                catch (PlaywrightException e) { Trace?.Invoke("Goto documents failed: " + e.Message); }
            }
        }
        try
        {
            var r = await loaded;
            Trace?.Invoke($"Documents page loaded via {how}: {page.Url} ({r.Url})");
            return true;
        }
        catch (TimeoutException)
        {
            Trace?.Invoke($"Documents page not confirmed via {how}: {page.Url}");
            return page.Url.Contains("/documents", StringComparison.OrdinalIgnoreCase);
        }
    }


    private DateTime _lastSearch = DateTime.MinValue;

    /// <summary>GET بنفس صلاحية الجلسة. لو البوابة قالت «استنى» (429) بيستنى ويعيد.</summary>
    private async Task<(int Status, string Body)> GetAsync(string url, CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            ct.ThrowIfCancellationRequested();
            var resp = await _context!.APIRequest.GetAsync(url, new()
            {
                Headers = new Dictionary<string, string> { ["Authorization"] = _apiAuth!, ["Accept"] = "application/json", ["Accept-Language"] = "ar" },
                Timeout = 90_000,
            });
            if (resp.Status == 429 && attempt < 5) { await Task.Delay(TimeSpan.FromSeconds(5 * (attempt + 1)), ct); continue; }
            if (resp.Status is 401 or 403)
                throw new InvalidOperationException("البوابة رفضت الطلب (انتهت الجلسة أو مفيش صلاحية). سجّل دخول تاني وجرب.");
            return (resp.Status, resp.Ok ? await resp.TextAsync() : "");
        }
    }

    /// <summary>البوابة بتسمح بطلب بحث واحد كل ثانيتين.</summary>
    private async Task ThrottleSearchAsync(CancellationToken ct)
    {
        var wait = _lastSearch.AddSeconds(2.2) - DateTime.UtcNow;
        if (wait > TimeSpan.Zero) await Task.Delay(wait, ct);
        _lastSearch = DateTime.UtcNow;
    }

    private async Task EnsureSessionAsync()
    {
        if (_context is null || !IsOpen) throw new InvalidOperationException("افتح البوابة وسجّل دخول الأول.");
        for (var i = 0; i < 20 && _apiAuth is null; i++) await Task.Delay(500);
        if (_apiAuth is null || _apiBase is null)
            throw new InvalidOperationException("لسه ما شفتش البوابة بتكلم السيرفر بتاعها بعد الدخول. افتح أي صفحة جوه البوابة (زي المستندات المستلمة) وجرب تاني.");
    }

    /// <summary>
    /// بيجيب ملخصات كل المستندات المستلمة (direction=Received) اللي اتقدمت بين from و to:
    ///  1) Search documents الرسمي، على فترات 30 يوم، بكل الصفحات (continuationToken).
    ///  2) لو رجّع صفر أو فشل: نفس طلب القايمة اللي البوابة عملته في صفحة Documents، بفتراتنا وبكل الصفحات.
    ///  3) لو البوابة ما عملتش طلب زي ده: Recent documents بأرقام الصفحات.
    /// كل طلب ورده (أول 400 حرف) بيتكتب في الـlog.
    /// GET بس، ما بيغيرش أي حاجة على البوابة.
    /// </summary>
    public async Task<List<ReceivedInvoice>> SearchReceivedAsync(DateTime fromUtc, DateTime toUtc, IProgress<string>? progress = null, CancellationToken ct = default)
    {
        await EnsureSessionAsync();
        var windows = Purchases.Windows(fromUtc, toUtc);
        static string D(DateTime d) => d.ToString("yyyy-MM-ddTHH:mm:ss", System.Globalization.CultureInfo.InvariantCulture);
        var notes = new List<string>();

        // 1) Search documents الرسمي
        var official = new Dictionary<string, ReceivedInvoice>();
        for (var w = 0; w < windows.Count; w++)
        {
            var (from, to) = windows[w];
            string? token = "";
            var failed = false;
            for (var pageNo = 1; token is not null && pageNo <= 1000; pageNo++)
            {
                await ThrottleSearchAsync(ct);
                var url = $"{_apiBase}/api/v1.0/documents/search?submissionDateFrom={D(from)}&submissionDateTo={D(to)}&direction=Received&pageSize=100" +
                          $"&continuationToken={Uri.EscapeDataString(token)}";
                var (status, body) = await GetAsync(url, ct);
                var (items, next, _) = status == 200 ? Purchases.ParseSearch(body) : ([], null, null);
                Trace?.Invoke($"Search {D(from)}..{D(to)} page {pageNo}: {status}, {items.Count} parsed. Body starts: {Snip(body)}");
                if (status != 200) { notes.Add($"search رد بـ{status}"); failed = true; break; }
                foreach (var i in items) official[i.Uuid] = i;
                progress?.Report($"الفترة {w + 1} من {windows.Count} ({from:yyyy-MM-dd} لـ{to:yyyy-MM-dd})، صفحة {pageNo}: لقيت {official.Count} مستند");
                token = items.Count == 0 ? null : next;
            }
            if (failed) break;
        }
        if (official.Count > 0) return official.Values.ToList();
        if (notes.Count == 0) notes.Add("search رجّع صفر مستند");

        // 2) نفس طلب القايمة اللي البوابة عملته في صفحة المستندات، بفتراتنا وبكل الصفحات
        if (_portalDocList is not null)
        {
            var viaPortal = await ReplayPortalListAsync(_portalDocList, windows, progress, ct);
            Trace?.Invoke($"Portal list replay: {viaPortal.Count} documents");
            return viaPortal.Where(i => _sellerRin is null || i.IssuerId != _sellerRin).ToList();
        }

        // 3) Recent documents
        var recent = new Dictionary<string, ReceivedInvoice>();
        for (var w = 0; w < windows.Count; w++)
        {
            var (from, to) = windows[w];
            var failed = false;
            for (var pageNo = 1; pageNo <= 100; pageNo++)
            {
                await ThrottleSearchAsync(ct);
                var url = $"{_apiBase}/api/v1.0/documents/recent?pageNo={pageNo}&pageSize=100&submissionDateFrom={D(from)}&submissionDateTo={D(to)}&direction=Received";
                var (status, body) = await GetAsync(url, ct);
                var (items, _, pages) = status == 200 ? Purchases.ParseSearch(body) : ([], null, null);
                Trace?.Invoke($"Recent {D(from)}..{D(to)} page {pageNo}: {status}, {items.Count} parsed. Body starts: {Snip(body)}");
                if (status != 200) { notes.Add($"recent رد بـ{status}"); failed = true; break; }
                foreach (var i in items) recent[i.Uuid] = i;
                progress?.Report($"(recent) الفترة {w + 1} من {windows.Count}، صفحة {pageNo}: لقيت {recent.Count} مستند");
                if (items.Count == 0 || (pages is int p && pageNo >= p) || (pages is null && items.Count < 100)) break;
            }
            if (failed) break;
        }
        if (recent.Count > 0) return recent.Values.ToList();

        throw new InvalidOperationException($"البوابة ما رجّعتش مستندات ({string.Join("، ", notes.Distinct())}). " +
            "افتح صفحة Documents في البوابة واستنى القايمة تظهر، وبعدين دوس «هات الفواتير» تاني عشان أعيد نفس الطلب اللي البوابة بتعمله.");
    }

    private static readonly string[] TokenKeys = ["continuationToken", "ContinuationToken"];

    /// <summary>
    /// بيعيد طلب قايمة المستندات اللي البوابة عملته: بيغيّر خانات التاريخ (أي خانة اسمها فيه Date و From/To) لكل فترة،
    /// وبيلف على الصفحات (رقم صفحة أو continuationToken).
    /// </summary>
    private async Task<List<ReceivedInvoice>> ReplayPortalListAsync(Uri template, List<(DateTime From, DateTime To)> windows, IProgress<string>? progress, CancellationToken ct)
    {
        var all = new Dictionary<string, ReceivedInvoice>();
        var baseQuery = System.Web.HttpUtility.ParseQueryString(template.Query);
        var keys = baseQuery.AllKeys.Where(k => k is not null).Cast<string>().ToList();
        bool Has(string k, params string[] parts) => parts.Any(p => k.Contains(p, StringComparison.OrdinalIgnoreCase));
        var fromKeys = keys.Where(k => Has(k, "date") && Has(k, "from", "start")).ToList();
        var toKeys = keys.Where(k => Has(k, "date") && Has(k, "to", "end") && !fromKeys.Contains(k)).ToList();
        var pageKey = keys.FirstOrDefault(k => PageKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
        var sizeKey = keys.FirstOrDefault(k => SizeKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
        var tokenKey = keys.FirstOrDefault(k => TokenKeys.Contains(k, StringComparer.OrdinalIgnoreCase));
        Trace?.Invoke($"Portal list template: {template.AbsolutePath} keys=[{string.Join(",", keys)}] from=[{string.Join(",", fromKeys)}] to=[{string.Join(",", toKeys)}] page={pageKey} size={sizeKey} token={tokenKey}");

        string Fmt(string original, DateTime d)
        {
            var f = original.Contains('T') ? "yyyy-MM-ddTHH:mm:ss" + (original.Contains('.') ? ".fff" : "") : "yyyy-MM-dd";
            return d.ToString(f, System.Globalization.CultureInfo.InvariantCulture) + (original.EndsWith('Z') ? "Z" : "");
        }

        // لو مفيش خانات تاريخ، بنلف على الطلب زي ما هو مرة واحدة
        var spans = fromKeys.Count > 0 && toKeys.Count > 0 ? windows : [(DateTime.MinValue, DateTime.MinValue)];
        var startPage = pageKey is not null && int.TryParse(baseQuery[pageKey], out var sp) && sp == 0 ? 0 : 1;
        var origSize = sizeKey is not null ? baseQuery[sizeKey] : null;
        for (var w = 0; w < spans.Count; w++)
        {
            var (from, to) = spans[w];
            var q = System.Web.HttpUtility.ParseQueryString(template.Query);
            if (from != DateTime.MinValue)
            {
                foreach (var k in fromKeys) q[k] = Fmt(baseQuery[k] ?? "", from);
                foreach (var k in toKeys) q[k] = Fmt(baseQuery[k] ?? "", to);
            }
            if (sizeKey is not null) q[sizeKey] = "100";
            string? token = tokenKey is not null ? "" : null;
            for (var n = 0; n < 1000; n++)
            {
                if (pageKey is not null) q[pageKey] = (startPage + n).ToString(System.Globalization.CultureInfo.InvariantCulture);
                if (tokenKey is not null) q[tokenKey] = token ?? "";
                var url = new UriBuilder(template) { Query = q.ToString() }.Uri.ToString();
                await ThrottleSearchAsync(ct);
                var (status, body) = await GetAsync(url, ct);
                if (status == 400 && n == 0 && sizeKey is not null && q[sizeKey] != origSize)
                {
                    q[sizeKey] = origSize; n--; continue; // البوابة مش قابلة 100 في الصفحة
                }
                var (items, next, pages) = status == 200 ? Purchases.ParseSearch(body) : ([], null, null);
                Trace?.Invoke($"Portal list {(from == DateTime.MinValue ? "" : $"{from:yyyy-MM-dd}..{to:yyyy-MM-dd} ")}page {n + 1}: {status}, {items.Count} parsed. Body starts: {Snip(body)}");
                if (status != 200) throw new InvalidOperationException($"البوابة ردت بـ{status} في قايمة المستندات (صفحة {n + 1}).");
                var before = all.Count;
                foreach (var i in items) all[i.Uuid] = i;
                progress?.Report($"(قايمة البوابة) الفترة {w + 1} من {spans.Count}، صفحة {n + 1}: لقيت {all.Count} مستند");
                if (items.Count == 0 || all.Count == before) break;
                if (tokenKey is not null) { if (next is null) break; token = next; continue; }
                if (pageKey is null || (pages is int p && n + 1 >= p)) break;
            }
        }
        return all.Values.ToList();
    }

    public Action<string>? Trace { get; set; }

    private static string Snip(string s) =>
        System.Text.RegularExpressions.Regex.Replace(s.Length > 400 ? s[..400] + "…" : s, "\\s+", " ");

    private string? _sellerRin;
    /// <summary>رقم التسجيل بتاعك، عشان لو قايمة البوابة فيها مستندات مرسلة منك ما تتحسبش مشتريات.</summary>
    public void SetSellerRin(string? rin) => _sellerRin = string.IsNullOrWhiteSpace(rin) ? null : rin.Trim();

    /// <summary>بيجيب المستند كامل (السطور) ويملا بيه الفاتورة: /raw، ولو مش متاح /details.</summary>
    public async Task FillLinesAsync(ReceivedInvoice inv, CancellationToken ct = default)
    {
        await EnsureSessionAsync();
        var id = Uri.EscapeDataString(inv.Uuid);
        Exception? last = null;
        foreach (var path in new[] { "raw", "details" })
        {
            var (status, body) = await GetAsync($"{_apiBase}/api/v1.0/documents/{id}/{path}", ct);
            if (status != 200) { last = new InvalidOperationException($"البوابة ردت بـ{status} على المستند {inv.InternalId}"); Trace?.Invoke($"Document {inv.Uuid}/{path}: {status}"); continue; }
            try { Purchases.FillFromDocument(inv, body); return; }
            catch (Exception e) when (e is FormatException or System.Xml.XmlException)
            {
                last = e;
                Trace?.Invoke($"Document {inv.Uuid}/{path}: {e.Message}. Body starts: {Snip(body)}");
            }
        }
        throw last ?? new InvalidOperationException("مفيش رد");
    }

    public async ValueTask DisposeAsync()
    {
        try { if (_context is not null) await _context.CloseAsync(); } catch { }
        try { if (_browser is not null) await _browser.CloseAsync(); } catch { }
        _playwright?.Dispose();
        _context = null; _browser = null; _playwright = null; _apiAuth = null; _apiBase = null; _codeLists.Clear(); _unknownCodePaths.Clear(); _portalDocList = null;
    }
}
