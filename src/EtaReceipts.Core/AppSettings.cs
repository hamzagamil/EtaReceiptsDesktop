namespace EtaReceipts.Core;

/// <summary>إعدادات التطبيق. مفيش فيها أي باسورد أو secret، ومش هيبقى فيها.</summary>
public sealed class AppSettings
{
    public string Rin { get; set; } = "";
    public string CompanyTradeName { get; set; } = "";
    public string BranchCode { get; set; } = "0";
    public string ActivityCode { get; set; } = "";
    /// <summary>سيريال الجهاز المسجل عند المصلحة. التطبيق بيصدر بيه.</summary>
    public string DeviceSerialNumber { get; set; } = "";

    public string Governate { get; set; } = "";
    public string RegionCity { get; set; } = "";
    public string Street { get; set; } = "";
    public string BuildingNumber { get; set; } = "";
    public string PostalCode { get; set; } = "";
    public string AdditionalInformation { get; set; } = "";

    public string ReceiptPrefix { get; set; } = "D-";
    public long NextReceiptNumber { get; set; } = 1;

    /// <summary>
    /// UUID آخر إيصال طلع من تطبيق المصلحة على الجهاز. أول إيصال هنا بيتربط بيه كـpreviousUUID.
    /// اختياري: تطبيق المصلحة نفسه بيبعت previousUUID فاضي والإيصال بيتقبل Valid.
    /// </summary>
    public string FirstPreviousUuid { get; set; } = "";
    /// <summary>
    /// لو شغال: كل إيصال previousUUID بتاعه = UUID الإيصال اللي قبله من التطبيق ده (زي مواصفات المصلحة).
    /// لو مقفول: previousUUID فاضي دايماً، زي ما تطبيق المصلحة بيعمل.
    /// </summary>
    public bool ChainPreviousUuid { get; set; } = true;

    /// <summary>كل كام يوم يحدّث الأكواد من البوابة تلقائياً لما تفتحها من التطبيق. 0 = بإيدك بس.</summary>
    public int CodeSyncEveryDays { get; set; } = 7;
    public string LastCodeSyncUtc { get; set; } = "";

    /// <summary>آخر مرة اتجابت فيها الفواتير المستلمة (UTC). الجلب الجاي بيبدأ قبلها بـ3 أيام.</summary>
    public string LastReceivedSyncUtc { get; set; } = "";

    /// <summary>موديل تحويل الكلام لنص: Small أو Medium أو LargeV3Turbo.</summary>
    public string VoiceModel { get; set; } = "LargeV3Turbo";
    /// <summary>المايك المختار (ID بتاع ويندوز). فاضي = الافتراضي.</summary>
    public string MicDeviceId { get; set; } = "";

    public string PortalUrl { get; set; } = "https://invoicing.eta.gov.eg";
    public string ExportFolder { get; set; } = "";

    public SellerProfile ToSeller() => new(
        Rin.Trim(), CompanyTradeName.Trim(), BranchCode.Trim(), ActivityCode.Trim(), DeviceSerialNumber.Trim(),
        new BranchAddress(Governate.Trim(), RegionCity.Trim(), Street.Trim(), BuildingNumber.Trim(),
            PostalCode: PostalCode.Trim(), AdditionalInformation: AdditionalInformation));

    /// <summary>اللي ناقص قبل ما ينفع نصدر إيصال.</summary>
    public List<string> Problems()
    {
        var p = new List<string>();
        void Need(string v, string name) { if (string.IsNullOrWhiteSpace(v)) p.Add($"{name} فاضي"); }
        Need(Rin, "رقم التسجيل الضريبي (RIN)");
        Need(CompanyTradeName, "الاسم التجاري");
        Need(BranchCode, "كود الفرع");
        Need(ActivityCode, "كود النشاط");
        Need(DeviceSerialNumber, "سيريال الجهاز");
        Need(Governate, "المحافظة");
        Need(RegionCity, "المدينة/المنطقة");
        Need(Street, "الشارع");
        Need(BuildingNumber, "رقم المبنى");
        Need(ReceiptPrefix, "بادئة رقم الإيصال");
        if (NextReceiptNumber < 1) p.Add("رقم الإيصال الجاي لازم يكون 1 أو أكتر");
        var prev = FirstPreviousUuid.Trim();
        if (prev.Length > 0 && !IsUuid(prev)) p.Add("UUID آخر إيصال لازم يكون 64 حرف (0-9 و a-f)");
        foreach (var (v, name) in new[] { (Rin, "RIN"), (BranchCode, "كود الفرع"), (ActivityCode, "كود النشاط"), (DeviceSerialNumber, "السيريال") })
            if (!EtaFormat.HasOnlyLatinDigits(v)) p.Add($"{name} فيه أرقام عربي، اكتبه بأرقام إنجليزي");
        return p;
    }

    public static bool IsUuid(string s) => s.Length == 64 && s.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
}
