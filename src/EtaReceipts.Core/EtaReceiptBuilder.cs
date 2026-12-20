namespace EtaReceipts.Core;

/// <summary>
/// بيبني مستند الإيصال بصيغة Receipt v1.2 (https://sdk.invoicing.eta.gov.eg/documents/receipt-v1-2/)
/// بنفس شكل وترتيب إيصال حقيقي طلع من تطبيق المصلحة على نفس الجهاز واتقبل Valid (20 ديسمبر 2026).
/// الـUUID حسب Receipt Issuance FAQ: نحط "uuid":"" ونعمل serialization ونحسب SHA-256.
/// الطريقة دي اتجربت على الإيصال الحقيقي وطلّعت نفس الـUUID اللي المصلحة قبلته.
/// </summary>
public static class EtaReceiptBuilder
{
    public sealed record Built(string Uuid, JObj Document, string Json, string Serialized);

    public static Built Build(SellerProfile seller, ReceiptHeader header, Buyer buyer, CalculatedReceipt receipt, string paymentMethod = PaymentMethods.Cash)
    {
        var doc = Document(seller, header, buyer, receipt, paymentMethod);
        var serialized = EtaSerializer.Serialize(doc);
        var uuid = EtaSerializer.Sha256Hex(serialized);
        ((JObj)doc["header"]!)["uuid"] = J.S(uuid);
        return new Built(uuid, doc, JsonWriter.Write(doc), serialized);
    }

    /// <summary>يعيد حساب الـUUID لمستند جاهز (للتحقق).</summary>
    public static string ComputeUuid(JObj document)
    {
        var copy = document.DeepCopy();
        ((JObj)copy["header"]!)["uuid"] = J.S("");
        return EtaSerializer.Sha256Hex(EtaSerializer.Serialize(copy));
    }

    private static JValue SOrNull(string? v) => string.IsNullOrEmpty(v) ? JNull.Instance : J.S(v);
    private static JNum Amt(decimal v) => J.N(Dec.Strip(Dec.R2(v)));

    private static JObj Document(SellerProfile seller, ReceiptHeader h, Buyer buyer, CalculatedReceipt r, string paymentMethod)
    {
        var header = J.Obj(
            ("dateTimeIssued", J.S(h.DateTimeIssuedUtc)),
            ("receiptNumber", J.S(h.ReceiptNumber)),
            ("uuid", J.S("")),
            ("previousUUID", J.S(h.PreviousUuid)),
            ("referenceOldUUID", J.S(h.ReferenceOldUuid)),
            ("currency", J.S(h.Currency)),
            ("exchangeRate", J.N(0m)));

        var a = seller.Address;
        var address = J.Obj(
            ("country", J.S(a.Country)),
            ("governate", J.S(a.Governate)),
            ("regionCity", J.S(a.RegionCity)),
            ("street", J.S(a.Street)),
            ("buildingNumber", J.S(a.BuildingNumber)),
            ("postalCode", J.S(a.PostalCode)),
            ("floor", SOrNull(a.Floor)),
            ("room", SOrNull(a.Room)),
            ("landmark", SOrNull(a.Landmark)),
            ("additionalInformation", J.S(string.IsNullOrEmpty(a.AdditionalInformation) ? " " : a.AdditionalInformation)));

        var sellerObj = J.Obj(
            ("rin", J.S(seller.Rin)),
            ("companyTradeName", J.S(seller.CompanyTradeName)),
            ("branchCode", J.S(seller.BranchCode)),
            ("branchAddress", address),
            ("deviceSerialNumber", J.S(seller.DeviceSerialNumber)),
            ("syndicateLicenseNumber", J.S(seller.SyndicateLicenseNumber)),
            ("activityCode", J.S(seller.ActivityCode)));

        var buyerObj = J.Obj(("type", J.S(buyer.Type)));
        if (!string.IsNullOrWhiteSpace(buyer.Id)) buyerObj["id"] = J.S(buyer.Id.Trim());
        if (!string.IsNullOrWhiteSpace(buyer.Name)) buyerObj["name"] = J.S(buyer.Name.Trim());
        if (!string.IsNullOrWhiteSpace(buyer.MobileNumber)) buyerObj["mobileNumber"] = J.S(buyer.MobileNumber.Trim());
        buyerObj["paymentNumber"] = J.S(buyer.PaymentNumber);

        var items = r.Lines.Select(l =>
        {
            var item = J.Obj(
                ("taxableItems", J.A(l.Taxes.Select(t => (JValue)J.Obj(
                    ("taxType", J.S(t.Rule.TaxType)),
                    ("amount", Amt(t.Amount)),
                    ("subType", J.S(t.Rule.SubType)),
                    ("rate", J.N(Dec.Strip(t.Rule.Rate))))))),
                ("internalCode", J.S(l.Input.InternalCode)),
                ("description", J.S(l.Input.Description)),
                ("itemType", J.S(l.Input.ItemType)),
                ("itemCode", J.S(l.Input.ItemCode)),
                ("unitType", J.S(l.Input.UnitType)),
                ("quantity", J.N(Dec.Strip(l.Input.Quantity))),
                ("unitPrice", Amt(l.Input.UnitPrice)),
                ("netSale", Amt(l.NetSale)),
                ("totalSale", Amt(l.TotalSale)),
                ("total", Amt(l.Total)),
                ("valueDifference", J.N(0m)));
            if (l.Input.DiscountAmount > 0)
            {
                item["commercialDiscountData"] = J.A([J.Obj(
                    ("amount", Amt(l.TotalSale - l.NetSale)),
                    ("description", J.S("خصم")))]);
            }
            return (JValue)item;
        });

        return J.Obj(
            ("header", header),
            ("seller", sellerObj),
            ("buyer", buyerObj),
            ("itemData", J.A(items)),
            ("taxTotals", J.A(r.TaxTotals.Select(t => (JValue)J.Obj(("taxType", J.S(t.Key)), ("amount", Amt(t.Value)))))),
            ("documentType", J.Obj(("receiptType", J.S("S")), ("typeVersion", J.S("1.2")))),
            ("totalSales", Amt(r.TotalSales)),
            ("totalCommercialDiscount", Amt(r.TotalCommercialDiscount)),
            ("totalItemsDiscount", J.N(0m)),
            ("netAmount", Amt(r.NetAmount)),
            ("feesAmount", J.N(0m)),
            ("totalAmount", Amt(r.TotalAmount)),
            ("paymentMethod", J.S(paymentMethod)),
            ("adjustment", J.N(0m)),
            ("contractor", new JObj()),
            ("beneficiary", new JObj()));
    }
}
