using System.Security.Cryptography;
using System.Text;

namespace EtaReceipts.Core;

/// <summary>
/// تنفيذ "Document Serialization Approach" بتاع المصلحة:
/// https://sdk.invoicing.eta.gov.eg/document-serialization-approach
///  - أسماء الخصائص بتتحول UPPERCASE (culture invariant) وبتتحط بين علامتين تنصيص.
///  - القيم البسيطة بتتاخد زي ما هي بالظبط وبتتحط بين علامتين تنصيص.
///  - الـarray: اسم الخاصية مرة، وبعدين قبل كل عنصر اسم الخاصية تاني.
/// </summary>
public static class EtaSerializer
{
    public static string Serialize(JObj root)
    {
        var sb = new StringBuilder();
        Obj(root, sb);
        return sb.ToString();
    }

    private static void Obj(JObj o, StringBuilder sb)
    {
        foreach (var (k, v) in o.Fields)
        {
            var name = k.ToUpperInvariant();
            sb.Append('"').Append(name).Append('"');
            if (v is JArr arr)
            {
                foreach (var item in arr.Items)
                {
                    sb.Append('"').Append(name).Append('"');
                    Value(item, sb);
                }
            }
            else Value(v, sb);
        }
    }

    private static void Value(JValue v, StringBuilder sb)
    {
        switch (v)
        {
            case JObj o: Obj(o, sb); break;
            case JArr a: foreach (var i in a.Items) Value(i, sb); break;
            case JStr s: sb.Append('"').Append(s.Value).Append('"'); break;
            case JNum n: sb.Append('"').Append(n.Raw).Append('"'); break;
            case JBool b: sb.Append('"').Append(b.Value ? "true" : "false").Append('"'); break;
            // متطابق مع إيصال حقيقي Valid من تطبيق المصلحة: null بيتكتب "null"
            case JNull: sb.Append("\"null\""); break;
        }
    }

    public static string Sha256Hex(string text) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();
}
