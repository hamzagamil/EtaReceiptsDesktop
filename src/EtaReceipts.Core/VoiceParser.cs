using System.Globalization;
using System.Text;

namespace EtaReceipts.Core;

/// <summary>سطر طلع من الكلام.</summary>
public sealed record VoiceLine(CatalogItem Item, decimal Quantity, decimal? UnitPrice, string Heard, bool QuantitySaid, bool PriceSaid);

public sealed record VoiceResult(List<VoiceLine> Lines, List<string> Problems, List<string> Notes, string Normalized)
{
    /// <summary>اسم العميل لو اتقال ("اسم العميل احمد هشام").</summary>
    public string? CustomerName { get; set; }
    /// <summary>موبايل العميل لو اتقال ("موبايل 01001234567").</summary>
    public string? CustomerMobile { get; set; }
    /// <summary>السطور اللي كاملة (فيها سعر) وتنفع تتضاف على طول.</summary>
    public IEnumerable<VoiceLine> Ready => Lines.Where(l => l.UnitPrice is > 0);
}

/// <summary>
/// بيحوّل كلام عربي (مصري أو فصحى) لسطور إيصال: الصنف والكمية والسعر.
/// أمثلة: "اتنين كابريس بمية وتمانية جنيه، وعلبة بنادول بخمسين"
///        "تلاتة تيراميسو ب85 وكمان توصيل بتلاتين"
/// قواعد:
///  - الرقم اللي قبل الصنف = الكمية. "علبتين/شريطين" = 2.
///  - الرقم اللي بعد "ب" أو "بسعر" أو قبل "جنيه" = سعر الوحدة للصنف اللي قبله.
///  - لو الكمية ما اتقالتش: 1، مع ملاحظة. لو السعر ما اتقالش: سعر القايمة، ولو مفيش: تنبيه والسطر ما يتضافش.
///  - لو السعر المتقال = الكمية × سعر القايمة، بنعتبره إجمالي السطر.
///  - أي كلام ما اتفهمش أو صنف بأكتر من معنى بيطلع تنبيه.
/// </summary>
public static class VoiceParser
{
    // ===== تطبيع النص =====
    public static string Normalize(string text) => Normalize(text, true);

    /// <summary>fold = false: نفس التقطيع بالظبط بس من غير تغيير الحروف (أ/ة/ى)، عشان الأسماء تتكتب زي ما اتقالت.</summary>
    public static string Normalize(string text, bool fold)
    {
        var sb = new StringBuilder(text.Length + 8);
        foreach (var c0 in text)
        {
            var c = c0;
            if (c is >= '\u064B' and <= '\u0652' || c == '\u0640' || c == '\u0670') continue; // تشكيل وتطويل
            c = c switch
            {
                'أ' or 'إ' or 'آ' or 'ٱ' when fold => 'ا',
                'ة' when fold => 'ه',
                'ى' when fold => 'ي',
                'ؤ' when fold => 'و',
                'ئ' when fold => 'ي',
                >= '٠' and <= '٩' => (char)('0' + (c - '٠')),
                >= '۰' and <= '۹' => (char)('0' + (c - '۰')),
                '٫' => '.',
                _ => c,
            };
            // افصل الأرقام عن الحروف: ب50 → ب 50
            if (sb.Length > 0)
            {
                var prev = sb[^1];
                if ((char.IsAsciiDigit(c) && IsArabicLetter(prev)) || (IsArabicLetter(c) && char.IsAsciiDigit(prev))) sb.Append(' ');
            }
            if (c is '،' or ',' or '؛' or ';' or '\n' or '\r' or '؟' or '?' or '!') { sb.Append(" | "); continue; }
            if (c == '.' && !(sb.Length > 0 && char.IsAsciiDigit(sb[^1]))) { sb.Append(" | "); continue; }
            if (c is '-' or '_' or '(' or ')' or '"' or '\'' or ':' or '/' or '«' or '»') { sb.Append(' '); continue; }
            sb.Append(char.ToLowerInvariant(c));
        }
        // نقطة في آخر رقم (108.) = نهاية جملة
        return string.Join(' ', sb.ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(t => t.EndsWith('.') ? t.TrimEnd('.') + " |" : t));
    }

    private static bool IsArabicLetter(char c) => c is >= '\u0600' and <= '\u06FF' && !(c is >= '٠' and <= '٩');

    // ===== الأرقام =====
    private enum Slot { Units, Tens, Hundreds, Thousands, Fraction }

    private static readonly Dictionary<string, (decimal Value, Slot[] Slots)> NumberWords = BuildNumbers();

    private static Dictionary<string, (decimal, Slot[])> BuildNumbers()
    {
        var d = new Dictionary<string, (decimal, Slot[])>();
        void Add(decimal v, Slot[] s, params string[] words) { foreach (var w in words) d[Normalize(w)] = (v, s); }
        Slot[] U = [Slot.Units], T = [Slot.Tens], UT = [Slot.Units, Slot.Tens], H = [Slot.Hundreds], K = [Slot.Thousands], F = [Slot.Fraction];
        Add(0, U, "صفر");
        Add(1, U, "واحد", "واحدة", "وحدة", "وحده");
        Add(2, U, "اتنين", "اثنين", "اثنان", "اتنان", "تنين");
        Add(3, U, "تلاتة", "ثلاثة", "تلات", "ثلاث", "تلاته");
        Add(4, U, "أربعة", "اربع", "أربع");
        Add(5, U, "خمسة", "خمس");
        Add(6, U, "ستة", "ست");
        Add(7, U, "سبعة", "سبع");
        Add(8, U, "تمانية", "ثمانية", "تمان", "ثمان", "تماني", "ثماني", "تمنية");
        Add(9, U, "تسعة", "تسع");
        Add(10, UT, "عشرة", "عشر");
        Add(11, UT, "حداشر", "احداشر", "إحدى عشر", "احدعشر");
        Add(12, UT, "اتناشر", "اثناشر", "اثنا عشر", "اثناعشر");
        Add(13, UT, "تلتاشر", "تلاتاشر", "ثلاثة عشر");
        Add(14, UT, "اربعتاشر", "أربعتاشر", "اربعطاشر");
        Add(15, UT, "خمستاشر", "خمسطاشر");
        Add(16, UT, "ستاشر", "سطاشر");
        Add(17, UT, "سبعتاشر", "سبعطاشر");
        Add(18, UT, "تمنتاشر", "تمانتاشر", "تمنطاشر");
        Add(19, UT, "تسعتاشر", "تسعطاشر");
        Add(20, T, "عشرين", "عشرون");
        Add(30, T, "تلاتين", "ثلاثين", "ثلاثون");
        Add(40, T, "أربعين", "اربعين", "أربعون");
        Add(50, T, "خمسين", "خمسون");
        Add(60, T, "ستين", "ستون");
        Add(70, T, "سبعين", "سبعون");
        Add(80, T, "تمانين", "ثمانين", "ثمانون");
        Add(90, T, "تسعين", "تسعون");
        Add(100, H, "مية", "ميه", "مائة", "مئة", "مايه", "ميت");
        Add(200, H, "ميتين", "مائتين", "مئتين", "مايتين", "مائتان");
        Add(300, H, "تلتمية", "تلاتمية", "ثلاثمائة", "ثلثمية", "تلتميت");
        Add(400, H, "ربعمية", "اربعمية", "أربعمائة", "ربعميت");
        Add(500, H, "خمسمية", "خمسمائة", "خمسميت");
        Add(600, H, "ستمية", "ستمائة", "ستميت");
        Add(700, H, "سبعمية", "سبعمائة", "سبعميت");
        Add(800, H, "تمنمية", "تمانمية", "ثمانمائة", "تمنميت");
        Add(900, H, "تسعمية", "تسعمائة", "تسعميت");
        Add(1000, K, "ألف", "الف");
        Add(2000, K, "ألفين", "الفين");
        Add(0.5m, F, "نص", "نصف");
        Add(0.25m, F, "ربع");
        return d;
    }

    private static readonly string[] Prefixes = ["وب", "وال", "بال", "و", "ب", "ال", "لل"];

    /// <summary>كلمة رقم، بعد شيل و/ب/ال من أولها. بيرجع كمان هل كان قبلها "ب" (يعني سعر).</summary>
    private static bool TryNumberWord(string token, out decimal value, out Slot[] slots, out bool priceMark, out bool andMark)
    {
        priceMark = false; andMark = false;
        foreach (var p in new[] { "" }.Concat(Prefixes))
        {
            if (p.Length > 0 && (!token.StartsWith(p, StringComparison.Ordinal) || token.Length <= p.Length + 1)) continue;
            var w = token[p.Length..];
            if (NumberWords.TryGetValue(w, out var nv) || TryDigits(w, out nv))
            {
                value = nv.Value; slots = nv.Slots;
                priceMark = p.Contains('ب');
                andMark = p.StartsWith('و');
                return true;
            }
        }
        value = 0; slots = [];
        return false;
    }

    private static bool TryDigits(string w, out (decimal Value, Slot[] Slots) nv)
    {
        nv = default;
        if (w.Length == 0 || !char.IsAsciiDigit(w[0])) return false;
        if (!decimal.TryParse(w, NumberStyles.Number, CultureInfo.InvariantCulture, out var v)) return false;
        nv = (v, [Slot.Units, Slot.Tens, Slot.Hundreds, Slot.Thousands, Slot.Fraction]);
        return true;
    }

    // وحدات بتتقال مع الكمية: "علبة" = 1، "علبتين" = 2، "تلات علب"
    private static readonly HashSet<string> UnitNouns = new(new[]
    {
        "علبه", "علب", "شريط", "شرايط", "كيس", "اكياس", "قطعه", "قطع", "حبه", "حبايه", "حبات", "ازازه", "قزازه", "زجاجه", "ازايز",
        "كرتونه", "كراتين", "عبوه", "عبوات", "اقراص", "قرص", "حبوب", "كبسول", "كبسوله", "كبسولات", "لبوس", "اكياس", "فوار", "برطمان", "برطمانات", "كوبايه", "باكو", "بواكي", "صندوق", "كيلو", "نص", "امبول", "امبولات", "حقنه", "حقن",
    }.Select(Normalize));

    private static readonly HashSet<string> UnitDuals = new(new[]
    {
        "علبتين", "شريطين", "كيسين", "قطعتين", "حبتين", "ازازتين", "قزازتين", "زجاجتين", "كرتونتين", "عبوتين", "برطمانين", "كوبايتين", "باكوين", "كيلوين", "امبولتين", "حقنتين",
    }.Select(Normalize));

    private static readonly HashSet<string> CurrencyWords = new(new[] { "جنيه", "جنيهات", "ج", "جم", "جنية", "ليره", "قرش" }.Select(Normalize));
    private static readonly HashSet<string> PriceWords = new(new[] { "بسعر", "سعر", "سعره", "سعرها", "السعر", "ب", "بـ", "حسابه", "تمنه", "تمنها", "بتمن" }.Select(Normalize));
    private static readonly HashSet<string> QtyWords = new(new[] { "عدد", "كميه", "الكميه" }.Select(Normalize));
    private static readonly HashSet<string> Fillers = new(new[]
    {
        "و", "كمان", "عايز", "عاوز", "عايزين", "هات", "هاتلي", "ادي", "اديني", "اديله", "لو", "سمحت", "من", "ده", "دي", "دول", "بتاع", "بتاعه",
        "يا", "فيه", "في", "على", "علي", "مع", "بس", "خلاص", "تمام", "اوك", "يعني", "حاجه", "حاجات", "الف", "شكرا", "ايصال", "فاتوره", "اكتب",
        "حط", "ضيف", "زود", "الاجمالي", "المجموع", "كل", "واحده", "اللي", "ال", "ـ", "|", "بقي", "بقى", "برضه", "تاني", "كده", "انا", "احنا", "هو", "هي",
        "اسم", "الاسم", "دوا", "الدوا", "دواء", "الدواء", "صنف", "الصنف", "منتج", "المنتج", "الادويه", "ادويه", "والدوا", "والصنف",
    }.Select(Normalize));

    // كلمات في أسماء الأصناف ما بتميزش الصنف (وحدات وأوزان)
    private static readonly HashSet<string> NameNoise = new(new[]
    {
        "ملج", "مجم", "مج", "مل", "جم", "جرام", "كجم", "اقراص", "قرص", "كبسول", "كبسولات", "شريط", "علبه", "صندوق", "مربع", "محلي", "مستورد",
        "tab", "tabs", "cap", "caps", "mg", "ml", "box", "x", "سم", "لتر", "شراب", "اكياس", "كيس", "اقراص", "فوار", "اقراص", "حقن",
        "دواء", "دوا", "ادويه", "ادوية", "عدد", "استحلاب",
    }.Select(Normalize));

    private sealed record ItemKey(CatalogItem Item, string[] Tokens, HashSet<string> All);

    /// <summary>كل كلمات اسم الصنف (أرقام ووحدات كمان)، عشان "200 مجم" اللي بتتقال بعد الاسم تبقى جزء منه.</summary>
    private static HashSet<string> AllTokens(string name) => new(Normalize(name).Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(t => t != "|").Select(StripAl));

    private static string StripAl(string t) =>
        t.StartsWith("ال", StringComparison.Ordinal) && t.Length > 4 ? t[2..] : t;

    private static string[] KeyTokens(string name) => Normalize(name).Split(' ', StringSplitOptions.RemoveEmptyEntries)
        .Where(t => t != "|" && !t.Any(char.IsAsciiDigit) && !NameNoise.Contains(t) && t.Length >= 2)
        .Select(StripAl).Take(3).ToArray();

    private static List<ItemKey> Keys(IEnumerable<CatalogItem> items)
    {
        var keys = new List<ItemKey>();
        foreach (var i in items)
        {
            var k = KeyTokens(i.Name);
            var all = AllTokens(i.Name);
            if (k.Length > 0) keys.Add(new ItemKey(i, k, all));
            foreach (var alias in (i.VoiceAliases ?? "").Split(new[] { '،', ',' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                var a = Normalize(alias).Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(StripAl).Take(3).ToArray();
                if (a.Length > 0) keys.Add(new ItemKey(i, a, all));
            }
        }
        return keys;
    }

    /// <summary>تشابه كلمتين: لازم يبقوا متطابقين للكلمات القصيرة، ويسمح بغلطة أو اتنين للطويلة.</summary>
    private static bool Similar(string spoken, string key)
    {
        foreach (var p in new[] { "", "و", "ب", "وب", "وال", "بال" })
        {
            if (p.Length > 0 && !spoken.StartsWith(p, StringComparison.Ordinal)) continue;
            var s = StripAl(spoken[p.Length..]);
            if (s == key) return true;
            if (key.Length >= 4 && s.Length >= 3)
            {
                var allowed = key.Length >= 7 ? 2 : 1;
                if (Levenshtein(s, key) <= allowed) return true;
            }
        }
        return false;
    }

    private static int Levenshtein(string a, string b)
    {
        var d = new int[b.Length + 1];
        for (var j = 0; j <= b.Length; j++) d[j] = j;
        for (var i = 1; i <= a.Length; i++)
        {
            var prev = d[0]; d[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                var tmp = d[j];
                d[j] = Math.Min(Math.Min(d[j] + 1, d[j - 1] + 1), prev + (a[i - 1] == b[j - 1] ? 0 : 1));
                prev = tmp;
            }
        }
        return d[b.Length];
    }

    // ===== عناصر الكلام =====
    private abstract record El(int Start, int End);
    private sealed record ItemEl(int Start, int End, CatalogItem Item, List<CatalogItem> Others) : El(Start, End);
    private sealed record AmbiguousEl(int Start, int End, string Word, List<CatalogItem> Candidates) : El(Start, End);
    private sealed record NumEl(int Start, int End, decimal Value, bool Price, bool Currency, bool Qty) : El(Start, End);
    private sealed record SepEl(int Start, int End) : El(Start, End);
    private sealed record UnknownEl(int Start, int End, string Word) : El(Start, End);

    public static VoiceResult Parse(string text, IReadOnlyList<CatalogItem> catalog)
    {
        var norm = Normalize(text);
        var tokens = norm.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var keys = Keys(catalog);
        var els = new List<El>();
        string? customer = null, mobile = null;
        var shown = Normalize(text, false).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (shown.Length != tokens.Length) shown = tokens;

        var i = 0;
        while (i < tokens.Length)
        {
            var t = tokens[i];
            if (t == "|") { els.Add(new SepEl(i, i)); i++; continue; }

            // "اسم العميل احمد هشام" → خانة اسم العميل، مش صنف
            if (CustomerWords.Contains(t))
            {
                var j = i + 1;
                var name = new List<string>();
                while (j < tokens.Length && name.Count < 4)
                {
                    var w = tokens[j];
                    if (w == "|" || NameStops.Contains(w) || w.Any(char.IsAsciiDigit) || TryNumberWord(w, out _, out _, out _, out _) || BestItem(tokens, j, keys) is not null) break;
                    name.Add(shown[j]);
                    j++;
                }
                if (name.Count > 0) customer = string.Join(' ', name);
                i = j;
                continue;
            }
            // "موبايل 010 ..." أو بالأرقام كلمة كلمة
            if (PhoneWords.Contains(t))
            {
                var j = i + 1;
                var digits = new StringBuilder();
                while (j < tokens.Length)
                {
                    var w = tokens[j];
                    if (w.All(char.IsAsciiDigit)) { digits.Append(w); j++; continue; }
                    if (DigitWords.TryGetValue(StripPrefix(w), out var dw) || DigitWords.TryGetValue(w, out dw)) { digits.Append(dw); j++; continue; }
                    if (w is "و" or "رقم") { j++; continue; }
                    break;
                }
                if (digits.Length >= 7) { mobile = digits.ToString(); i = j; continue; }
            }

            // صنف؟ (بنجرب قبل الأرقام، عشان اسم زي "سبع" ممكن يبقى صنف)
            var best = BestItem(tokens, i, keys);
            if (best is not null)
            {
                var (len, score, matches) = best.Value;
                var items = matches.Select(m => m.Item).Distinct().ToList();
                // الاسم اتقال كامل (كل الكلمات المميزة) = أولى من صنف اسمه أطول
                var full = matches.Where(m => m.Tokens.Length == score).Select(m => m.Item).Distinct().ToList();
                if (full.Count == 1) els.Add(new ItemEl(i, i + len - 1, full[0], []));
                else if (items.Count == 1) els.Add(new ItemEl(i, i + len - 1, items[0], []));
                else els.Add(new AmbiguousEl(i, i + len - 1, string.Join(' ', tokens[i..(i + len)]), full.Count > 1 ? full : items));
                i += len;
                continue;
            }

            // رقم (ممكن يكون كلمات متوصلة بـ"و")
            if (TryNumberWord(t, out var v, out var slots, out var pm, out _))
            {
                var start = i;
                var used = new HashSet<Slot>(slots);
                var priceMark = pm || (i > 0 && PriceWords.Contains(tokens[i - 1]));
                decimal total = 0, current = v;
                if (slots.Contains(Slot.Thousands)) { total = v; current = 0; }
                i++;
                while (i < tokens.Length)
                {
                    var nt = tokens[i];
                    var joiner = nt == "و";
                    var look = joiner && i + 1 < tokens.Length ? tokens[i + 1] : nt;
                    if (!TryNumberWord(look, out var v2, out var s2, out var pm2, out var and2)) break;
                    if (!joiner && !and2)
                    {
                        // "الف" ممكن يتقال من غير "و" بعد رقم: "تلات الف"
                        var thousandWord = s2.Contains(Slot.Thousands) && v2 == 1000;
                        // "ميتين خمسة وخمسين": بعد الميات والألوف بيتقال الباقي من غير "و" أحياناً،
                        // بنقبله بس لو اللي بعده بيكمّل رقم ("وخمسين") أو بعده "جنيه"
                        var afterBig = (used.Contains(Slot.Hundreds) || used.Contains(Slot.Thousands)) && !s2.Contains(Slot.Hundreds) && !s2.Contains(Slot.Thousands)
                            && i + 1 < tokens.Length && (CurrencyWords.Contains(tokens[i + 1])
                                || (TryNumberWord(tokens[i + 1], out _, out var s3, out var pm3, out var and3) && and3 && !pm3 && !s3.Any(used.Contains) && !s3.Intersect(s2).Any()));
                        if (!thousandWord && !afterBig) break;
                    }
                    if (pm2) break; // "ب" جديدة = رقم جديد
                    if (s2.Contains(Slot.Thousands) && v2 == 1000 && !joiner && !and2)
                    {
                        total += (current == 0 ? 1 : current) * 1000; current = 0;
                        used.Clear(); used.Add(Slot.Thousands);
                        i++; continue;
                    }
                    if (s2.Any(used.Contains)) break; // نفس الخانة اتقالت = رقم تاني
                    foreach (var s in s2) used.Add(s);
                    if (s2.Contains(Slot.Thousands)) { total += v2; }
                    else current += v2;
                    i += joiner ? 2 : 1;
                }
                total += current;
                var currency = i < tokens.Length && CurrencyWords.Contains(tokens[i]);
                if (currency)
                {
                    i++;
                    // "جنيه ونص"
                    if (i < tokens.Length && TryNumberWord(tokens[i], out var fr, out var fs, out _, out var fand) && fand && fs.Contains(Slot.Fraction)) { total += fr; i++; }
                }
                var qtyMark = start > 0 && QtyWords.Contains(tokens[start - 1]);
                els.Add(new NumEl(start, i - 1, total, priceMark && !qtyMark, currency, qtyMark));
                continue;
            }

            if (UnitDuals.Contains(t) || UnitDuals.Contains(StripPrefix(t))) { els.Add(new NumEl(i, i, 2, false, false, true)); i++; continue; }
            if (UnitNouns.Contains(t) || UnitNouns.Contains(StripPrefix(t)) || Fillers.Contains(t) || PriceWords.Contains(t) || CurrencyWords.Contains(t) || QtyWords.Contains(t))
            { i++; continue; }
            els.Add(new UnknownEl(i, i, t));
            i++;
        }

        var result = Assign(els, norm);
        result.CustomerName = customer;
        result.CustomerMobile = mobile;
        if (customer is not null) result.Notes.Insert(0, $"اسم العميل: {customer}");
        if (mobile is not null) result.Notes.Insert(0, $"موبايل العميل: {mobile}");
        return result;
    }

    private static readonly HashSet<string> CustomerWords = new(new[] { "العميل", "عميل", "للعميل", "الزبون", "زبون", "للزبون", "الزبونه", "العميله", "باسم" }.Select(Normalize));
    private static readonly HashSet<string> NameStops = new(new[] { "اسم", "دوا", "الدوا", "دواء", "صنف", "الصنف", "موبايل", "الموبايل", "رقم", "تليفون", "و", "عايز", "عاوز", "هات", "الطلب", "طلب", "طلبات", "عنده", "عايزه" }.Select(Normalize));
    private static readonly HashSet<string> PhoneWords = new(new[] { "موبايل", "الموبايل", "موبايله", "تليفون", "التليفون", "رقمه", "رقم", "تلفون", "فون" }.Select(Normalize));
    private static readonly Dictionary<string, string> DigitWords = new()
    {
        [Normalize("صفر")] = "0", [Normalize("واحد")] = "1", [Normalize("اتنين")] = "2", [Normalize("تلاته")] = "3", [Normalize("اربعه")] = "4",
        [Normalize("خمسه")] = "5", [Normalize("سته")] = "6", [Normalize("سبعه")] = "7", [Normalize("تمانيه")] = "8", [Normalize("تسعه")] = "9",
    };

    private static string StripPrefix(string t)
    {
        foreach (var p in Prefixes) if (t.StartsWith(p, StringComparison.Ordinal) && t.Length > p.Length + 1) return t[p.Length..];
        return t;
    }

    /// <summary>
    /// أحسن تطابق لصنف يبدأ عند الكلمة دي. بيعدّي على الكلمات اللي جوه اسم الصنف (زي "200 مجم" أو "20 اقراص")
    /// عشان ما تتحسبش كمية أو صنف جديد. Len = عدد الكلمات اللي اتاكلت، والترتيب بعدد كلمات الاسم المميزة اللي اتطابقت.
    /// </summary>
    private static (int Len, int Score, List<ItemKey> Matches)? BestItem(string[] tokens, int at, List<ItemKey> keys)
    {
        if (tokens[at] == "|" || Fillers.Contains(tokens[at])) return null;
        var bestScore = 0;
        var bestLen = 0;
        var best = new List<ItemKey>();
        foreach (var k in keys)
        {
            var n = 0; var j = at;
            if (!Similar(tokens[j], k.Tokens[0])) continue;
            while (j < tokens.Length && tokens[j] != "|")
            {
                if (n < k.Tokens.Length && Similar(tokens[j], k.Tokens[n])) { n++; j++; continue; }
                var bare = StripAl(StripPrefix(tokens[j]));
                if (k.All.Contains(tokens[j]) || k.All.Contains(bare)) { j++; continue; }
                break;
            }
            // الكلمة الأولى لوحدها لازم تبقى مميزة (3 حروف على الأقل) أو الاسم كله كلمة واحدة
            if (n == 1 && k.Tokens[0].Length < 3 && k.Tokens.Length > 1) continue;
            var len = j - at;
            if (n > bestScore || (n == bestScore && len > bestLen)) { bestScore = n; bestLen = len; best = [k]; }
            else if (n == bestScore && len == bestLen) best.Add(k);
        }
        if (bestScore == 0) return null;
        return (bestLen, bestScore, best);
    }

    private sealed class Draft(CatalogItem? item, string heard)
    {
        public CatalogItem? Item = item;
        public string Heard = heard;
        public decimal? Qty;
        public decimal? Price;
    }

    private static VoiceResult Assign(List<El> els, string norm)
    {
        var drafts = new List<Draft>();
        var problems = new List<string>();
        var notes = new List<string>();
        Draft? current = null;
        decimal? pendingQty = null, pendingPrice = null;
        Draft? unknownDraft = null;

        void FlushUnknown() => unknownDraft = null;

        for (var k = 0; k < els.Count; k++)
        {
            var e = els[k];
            switch (e)
            {
                case SepEl:
                    FlushUnknown();
                    if (pendingQty is not null) { problems.Add($"اتقال رقم {Show(pendingQty.Value)} من غير صنف بعده."); pendingQty = null; }
                    break;
                case UnknownEl u:
                    if (unknownDraft is not null && ReferenceEquals(current, unknownDraft) && k > 0 && els[k - 1] is UnknownEl)
                    {
                        unknownDraft.Heard += " " + u.Word;
                        break;
                    }
                    // كلمة مش معروفة = غالباً صنف مش في القايمة: بتاخد الكمية والسعر اللي حواليها
                    unknownDraft = new Draft(null, u.Word) { Qty = pendingQty, Price = pendingPrice };
                    drafts.Add(unknownDraft);
                    current = unknownDraft;
                    pendingQty = null; pendingPrice = null;
                    break;
                case AmbiguousEl a:
                    FlushUnknown();
                    problems.Add($"\"{a.Word}\" ممكن يكون: {string.Join(" أو ", a.Candidates.Take(4).Select(c => c.Name))}. قول الاسم كامل أو ضيفه بإيدك.");
                    current = null; pendingQty = null; pendingPrice = null;
                    break;
                case ItemEl it:
                    FlushUnknown();
                    current = new Draft(it.Item, it.Item.Name) { Qty = pendingQty, Price = pendingPrice };
                    drafts.Add(current);
                    pendingQty = null; pendingPrice = null;
                    break;
                case NumEl n:
                    FlushUnknown();
                    var nextIsItem = NextMeaningful(els, k) is ItemEl or AmbiguousEl or UnknownEl;
                    if (n.Price || n.Currency)
                    {
                        if (current is not null && current.Price is null) current.Price = n.Value;
                        else if (nextIsItem) pendingPrice = n.Value;
                        else problems.Add($"سعر {Show(n.Value)} اتقال من غير صنف قبله.");
                    }
                    else if (n.Qty && current is not null && current.Qty is null && !nextIsItem) current.Qty = n.Value;
                    else if (nextIsItem) pendingQty = n.Value;
                    else if (current is not null && current.Qty is null) current.Qty = n.Value;
                    else if (current is not null && current.Price is null) current.Price = n.Value;
                    else problems.Add($"الرقم {Show(n.Value)} مش عارف أربطه بصنف.");
                    break;
            }
        }
        FlushUnknown();
        if (pendingQty is not null) problems.Add($"اتقال رقم {Show(pendingQty.Value)} في الآخر من غير صنف.");

        var lines = new List<VoiceLine>();
        foreach (var d in drafts.Where(d => d.Item is null))
        {
            var extra = new List<string>();
            if (d.Qty is not null) extra.Add($"كمية {Show(d.Qty.Value)}");
            if (d.Price is not null) extra.Add($"سعر {Show(d.Price.Value)}");
            problems.Add($"ما عرفتش أطابق \"{d.Heard}\" على صنف في القايمة{(extra.Count > 0 ? " (" + string.Join("، ", extra) + ")" : "")}. دوّر عليه وضيفه بإيدك.");
        }
        foreach (var d in drafts.Where(d => d.Item is not null))
        {
            var item = d.Item!;
            var qtySaid = d.Qty is not null;
            var qty = d.Qty is > 0 ? d.Qty.Value : 1m;
            if (!qtySaid) notes.Add($"{item.Name}: الكمية ما اتقالتش، حطيت 1.");
            if (d.Qty is 0) problems.Add($"{item.Name}: الكمية صفر، حطيت 1.");
            decimal? price = d.Price;
            var priceSaid = price is not null;
            if (priceSaid && qty > 1 && item.UnitPrice > 0 && price == Dec.R2(qty * item.UnitPrice))
            {
                notes.Add($"{item.Name}: السعر {Show(price!.Value)} = {Show(qty)} × {Show(item.UnitPrice)}، فاعتبرته إجمالي السطر.");
                price = item.UnitPrice;
            }
            else if (priceSaid && item.UnitPrice > 0 && price != item.UnitPrice)
                notes.Add($"{item.Name}: السعر اللي اتقال {Show(price!.Value)} غير سعر القايمة {Show(item.UnitPrice)}. اتحسب باللي اتقال.");
            if (!priceSaid)
            {
                if (item.UnitPrice > 0) { price = item.UnitPrice; notes.Add($"{item.Name}: السعر ما اتقالش، خدت سعر القايمة {Show(item.UnitPrice)}."); }
                else problems.Add($"{item.Name}: السعر ما اتقالش ومش متسجل. اتضاف من غير سعر، اكتب سعره.");
            }
            if (price is <= 0 && priceSaid) problems.Add($"{item.Name}: السعر صفر. السطر ما اتضافش.");
            if (item.Taxes.Count > 0 && priceSaid) notes.Add($"{item.Name}: عليه ضريبة، والسعر اللي اتقال اتحسب قبل الضريبة.");
            lines.Add(new VoiceLine(item, qty, price, d.Heard, qtySaid, priceSaid));
        }
        if (lines.Count == 0 && problems.Count == 0) problems.Add("ما لقيتش أي صنف في الكلام.");
        return new VoiceResult(lines, problems, notes, norm);
    }

    private static El? NextMeaningful(List<El> els, int k)
    {
        for (var j = k + 1; j < els.Count; j++)
        {
            if (els[j] is SepEl) return null;
            return els[j];
        }
        return null;
    }

    private static string Show(decimal v) => Dec.Strip(v).ToString(CultureInfo.InvariantCulture);
}
