namespace EtaReceipts.Core;

/// <summary>
/// بيقرا إيصال قديم من البوابة (الـJSON اللي فيه rawDocument، أو المستند نفسه)
/// ويطلع منه بيانات البائع والـUUID والأصناف، عشان ما تكتبهمش بإيدك.
/// </summary>
public static class ReceiptImport
{
    public sealed record Result(string Uuid, string ReceiptNumber, string DateTimeIssued, string Status, string Channel, List<CatalogItem> Items, bool UuidVerified);

    public static JObj ReadDocument(string text, out JObj? outer)
    {
        var root = JsonReader.Parse(text.Trim()) as JObj ?? throw new FormatException("ده مش JSON إيصال");
        outer = null;
        if (root["rawDocument"] is JStr raw)
        {
            outer = root;
            return JsonReader.Parse(raw.Value) as JObj ?? throw new FormatException("rawDocument مش مستند");
        }
        if (root["header"] is JObj) return root;
        if (root["receipt"] is JObj inner && inner["uuid"] is JStr) throw new FormatException("محتاج الـJSON اللي فيه rawDocument");
        throw new FormatException("مش لاقي header أو rawDocument في الـJSON");
    }

    /// <summary>يملا الإعدادات من الإيصال ويرجع الأصناف اللي فيه.</summary>
    public static Result ApplyTo(AppSettings s, string text)
    {
        var doc = ReadDocument(text, out var outer);
        var header = (JObj)doc["header"]!;
        var seller = doc["seller"] as JObj ?? throw new FormatException("مفيش seller في الإيصال");
        var addr = seller["branchAddress"] as JObj ?? new JObj();

        s.Rin = seller.Str("rin");
        s.CompanyTradeName = seller.Str("companyTradeName");
        s.BranchCode = seller.Str("branchCode");
        s.ActivityCode = seller.Str("activityCode");
        s.DeviceSerialNumber = seller.Str("deviceSerialNumber");
        s.Governate = addr.Str("governate");
        s.RegionCity = addr.Str("regionCity");
        s.Street = addr.Str("street");
        s.BuildingNumber = addr.Str("buildingNumber");
        s.PostalCode = addr.Str("postalCode");
        s.AdditionalInformation = addr.Str("additionalInformation");
        var uuid = header.Str("uuid");
        s.FirstPreviousUuid = uuid;

        var items = ((doc["itemData"] as JArr)?.Items ?? []).OfType<JObj>().Select(o => new CatalogItem
        {
            Name = o.Str("description"),
            ItemType = o.Str("itemType"),
            ItemCode = o.Str("itemCode"),
            InternalCode = o.Str("internalCode"),
            UnitType = o.Str("unitType"),
            UnitPrice = o["unitPrice"] is JNum n ? decimal.Parse(n.Raw, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture) : 0,
            Taxes = ((o["taxableItems"] as JArr)?.Items ?? []).OfType<JObj>().Select(t => new TaxRule(
                t.Str("taxType"), t.Str("subType"),
                t["rate"] is JNum r ? decimal.Parse(r.Raw, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture) : 0)).ToList(),
        }).ToList();

        var receipt = outer?["receipt"] as JObj;
        return new Result(
            uuid,
            header.Str("receiptNumber"),
            header.Str("dateTimeIssued"),
            receipt?.Str("status") ?? "",
            outer?.Str("submissionChannel") ?? "",
            items,
            EtaReceiptBuilder.ComputeUuid(doc) == uuid);
    }
}
