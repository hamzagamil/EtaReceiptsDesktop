namespace EtaReceipts.Core;

/// <summary>
/// بيحسب كل سطر والإجماليات:
///   totalSale = quantity × unitPrice
///   netSale   = totalSale − discount
///   tax       = netSale × rate / 100   (تبسيط مناسب لـT1 لوحدها)
///   total     = netSale + مجموع الضرايب
/// كل المبالغ بتتقرّب لرقمين عشريين.
/// </summary>
public static class ReceiptCalculator
{
    public static CalculatedReceipt Calculate(IReadOnlyList<LineInput> lines)
    {
        if (lines.Count == 0) throw new ArgumentException("الإيصال لازم يكون فيه سطر واحد على الأقل");
        var calculated = lines.Select(line =>
        {
            if (line.Quantity <= 0) throw new ArgumentException("الكمية لازم تكون أكبر من صفر");
            if (line.UnitPrice < 0) throw new ArgumentException("السعر ما ينفعش يكون بالسالب");
            var totalSale = Dec.R2(line.Quantity * line.UnitPrice);
            var discount = Dec.R2(line.DiscountAmount);
            if (discount > totalSale) throw new ArgumentException("الخصم أكبر من قيمة السطر");
            var netSale = Dec.R2(totalSale - discount);
            var taxes = line.Taxes.Select(rule => new TaxAmount(rule, Dec.R2(netSale * rule.Rate / 100m))).ToList();
            var total = Dec.R2(netSale + taxes.Sum(t => t.Amount));
            return new CalculatedLine(line, totalSale, netSale, taxes, total);
        }).ToList();

        var taxTotals = new List<KeyValuePair<string, decimal>>();
        foreach (var t in calculated.SelectMany(l => l.Taxes))
        {
            var i = taxTotals.FindIndex(x => x.Key == t.Rule.TaxType);
            if (i < 0) taxTotals.Add(new(t.Rule.TaxType, Dec.R2(t.Amount)));
            else taxTotals[i] = new(t.Rule.TaxType, Dec.R2(taxTotals[i].Value + t.Amount));
        }

        return new CalculatedReceipt(
            calculated,
            Dec.R2(calculated.Sum(l => l.TotalSale)),
            Dec.R2(calculated.Sum(l => Dec.R2(l.Input.DiscountAmount))),
            Dec.R2(calculated.Sum(l => l.NetSale)),
            taxTotals,
            Dec.R2(calculated.Sum(l => l.Total)));
    }
}
