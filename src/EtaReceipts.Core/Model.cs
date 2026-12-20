using System.Globalization;

namespace EtaReceipts.Core;

/// <summary>بيانات البائع (حسابك على منظومة الإيصال). القيم الحقيقية بتتكتب من شاشة الإعدادات.</summary>
public sealed record SellerProfile(
    string Rin,
    string CompanyTradeName,
    string BranchCode,
    string ActivityCode,
    string DeviceSerialNumber,
    BranchAddress Address,
    string? SyndicateLicenseNumber = null);

public sealed record BranchAddress(
    string Governate,
    string RegionCity,
    string Street,
    string BuildingNumber,
    string Country = "EG",
    string? PostalCode = null,
    string? Floor = null,
    string? Room = null,
    string? Landmark = null,
    string? AdditionalInformation = null);

/// <summary>المشتري: P شخص طبيعي، B شركة مصرية، F أجنبي.</summary>
public sealed record Buyer(string Type = "P", string? Id = null, string? Name = null, string? MobileNumber = null, string? PaymentNumber = null);

/// <summary>ضريبة على سطر: مثلاً T1 / V009 / 14 = ضريبة القيمة المضافة 14٪.</summary>
public sealed record TaxRule(string TaxType, string SubType, decimal Rate);

public sealed record LineInput(
    string Description,
    string InternalCode,
    string ItemType,
    string ItemCode,
    string UnitType,
    decimal Quantity,
    decimal UnitPrice,
    decimal DiscountAmount,
    IReadOnlyList<TaxRule> Taxes);

public sealed record TaxAmount(TaxRule Rule, decimal Amount);

public sealed record CalculatedLine(LineInput Input, decimal TotalSale, decimal NetSale, IReadOnlyList<TaxAmount> Taxes, decimal Total);

public sealed record CalculatedReceipt(
    IReadOnlyList<CalculatedLine> Lines,
    decimal TotalSales,
    decimal TotalCommercialDiscount,
    decimal NetAmount,
    IReadOnlyList<KeyValuePair<string, decimal>> TaxTotals,
    decimal TotalAmount);

/// <summary>بيانات رأس الإيصال.</summary>
public sealed record ReceiptHeader(
    string ReceiptNumber,
    string DateTimeIssuedUtc,
    string PreviousUuid,
    string Currency = "EGP",
    string? ReferenceOldUuid = null);

public static class PaymentMethods
{
    public const string Cash = "C";
    public const string Visa = "V";
}

public static class Defaults
{
    /// <summary>ضريبة القيمة المضافة 14٪ على السلع العامة.</summary>
    public static readonly TaxRule Vat14 = new("T1", "V009", 14m);
    public const string UnitEach = "EA";
}

public static class Dec
{
    /// <summary>تقريب لرقمين عشريين، والنتيجة دايماً بخانتين (285.00 مش 285).</summary>
    public static decimal R2(decimal v) => Scale(decimal.Round(v, 2, MidpointRounding.AwayFromZero), 2);

    public static decimal Scale(decimal v, int scale) =>
        decimal.Parse(v.ToString("F" + scale, CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);

    /// <summary>زي stripTrailingZeros: 3.000 → 3، 14.0 → 14.</summary>
    public static decimal Strip(decimal v) => v / 1.0000000000000000000000000000m;
}
