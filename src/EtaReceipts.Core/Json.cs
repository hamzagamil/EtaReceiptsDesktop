using System.Globalization;
using System.Text;

namespace EtaReceipts.Core;

/// <summary>
/// نموذج JSON مرتب وبسيط. منه بيطلع الـJSON اللي بيتبعت للمصلحة، ومنه بيطلع النص المُسلسل
/// اللي بيتحسب منه الـUUID. الأرقام بتتخزن كنص جاهز (Raw) عشان 1.50 تفضل 1.50 في الاتنين.
/// </summary>
public abstract class JValue { }

public sealed class JStr(string value) : JValue { public string Value { get; } = value; }
public sealed class JNum(string raw) : JValue
{
    public string Raw { get; } = raw;
    public static JNum Of(decimal d) => new(d.ToString(CultureInfo.InvariantCulture));
}
public sealed class JBool(bool value) : JValue { public bool Value { get; } = value; }
public sealed class JNull : JValue { public static readonly JNull Instance = new(); private JNull() { } }
public sealed class JArr(IEnumerable<JValue> items) : JValue { public List<JValue> Items { get; } = items.ToList(); }

public sealed class JObj : JValue
{
    private readonly List<KeyValuePair<string, JValue>> _fields = new();
    public IReadOnlyList<KeyValuePair<string, JValue>> Fields => _fields;

    public JValue? this[string key]
    {
        get => _fields.FirstOrDefault(f => f.Key == key).Value;
        set
        {
            ArgumentNullException.ThrowIfNull(value);
            var i = _fields.FindIndex(f => f.Key == key);
            if (i >= 0) _fields[i] = new(key, value); else _fields.Add(new(key, value));
        }
    }

    public string Str(string key) => (this[key] as JStr)?.Value ?? "";

    public JObj DeepCopy()
    {
        var o = new JObj();
        foreach (var (k, v) in _fields) o[k] = Copy(v);
        return o;
    }

    private static JValue Copy(JValue v) => v switch
    {
        JObj o => o.DeepCopy(),
        JArr a => new JArr(a.Items.Select(Copy)),
        _ => v,
    };
}

public static class J
{
    public static JObj Obj(params (string Key, JValue Value)[] pairs)
    {
        var o = new JObj();
        foreach (var (k, v) in pairs) o[k] = v;
        return o;
    }
    public static JStr S(string? v) => new(v ?? "");
    public static JNum N(decimal v) => JNum.Of(v);
    public static JArr A(IEnumerable<JValue> items) => new(items);
}

public static class JsonWriter
{
    public static string Write(JValue v)
    {
        var sb = new StringBuilder();
        Write(v, sb);
        return sb.ToString();
    }

    private static void Write(JValue v, StringBuilder sb)
    {
        switch (v)
        {
            case JStr s: Quote(s.Value, sb); break;
            case JNum n: sb.Append(n.Raw); break;
            case JBool b: sb.Append(b.Value ? "true" : "false"); break;
            case JNull: sb.Append("null"); break;
            case JArr a:
                sb.Append('[');
                for (var i = 0; i < a.Items.Count; i++) { if (i > 0) sb.Append(','); Write(a.Items[i], sb); }
                sb.Append(']');
                break;
            case JObj o:
                sb.Append('{');
                var first = true;
                foreach (var (k, value) in o.Fields)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    Quote(k, sb); sb.Append(':'); Write(value, sb);
                }
                sb.Append('}');
                break;
        }
    }

    public static void Quote(string s, StringBuilder sb)
    {
        sb.Append('"');
        foreach (var c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
    }
}

/// <summary>قارئ JSON صغير بيحافظ على نص الأرقام زي ما هو.</summary>
public static class JsonReader
{
    public static JValue Parse(string text)
    {
        var p = new Parser(text);
        var v = p.Value();
        p.Ws();
        if (p.I != text.Length) throw new FormatException($"JSON فيه حروف زيادة عند {p.I}");
        return v;
    }

    private sealed class Parser(string s)
    {
        public int I;
        public void Ws() { while (I < s.Length && char.IsWhiteSpace(s[I])) I++; }

        public JValue Value()
        {
            Ws();
            if (I >= s.Length) throw new FormatException("JSON ناقص");
            var c = s[I];
            switch (c)
            {
                case '{': return Obj();
                case '[': return Arr();
                case '"': return new JStr(Str());
                case 't': Expect("true"); return new JBool(true);
                case 'f': Expect("false"); return new JBool(false);
                case 'n': Expect("null"); return JNull.Instance;
                default:
                    if (c == '-' || char.IsAsciiDigit(c)) return Num();
                    throw new FormatException($"حرف غير متوقع '{c}' عند {I}");
            }
        }

        private void Expect(string w)
        {
            if (string.CompareOrdinal(s, I, w, 0, w.Length) != 0) throw new FormatException($"متوقع {w} عند {I}");
            I += w.Length;
        }

        private JObj Obj()
        {
            I++; var o = new JObj(); Ws();
            if (s[I] == '}') { I++; return o; }
            while (true)
            {
                Ws(); var k = Str(); Ws();
                if (s[I] != ':') throw new FormatException($"متوقع : عند {I}");
                I++;
                o[k] = Value(); Ws();
                if (s[I] == ',') { I++; continue; }
                if (s[I] == '}') { I++; return o; }
                throw new FormatException($"متوقع , أو }} عند {I}");
            }
        }

        private JArr Arr()
        {
            I++; var items = new List<JValue>(); Ws();
            if (s[I] == ']') { I++; return new JArr(items); }
            while (true)
            {
                items.Add(Value()); Ws();
                if (s[I] == ',') { I++; continue; }
                if (s[I] == ']') { I++; return new JArr(items); }
                throw new FormatException($"متوقع , أو ] عند {I}");
            }
        }

        private JNum Num()
        {
            var start = I;
            while (I < s.Length && (char.IsAsciiDigit(s[I]) || "+-.eE".Contains(s[I]))) I++;
            return new JNum(s[start..I]);
        }

        private string Str()
        {
            if (s[I] != '"') throw new FormatException($"متوقع \" عند {I}");
            I++;
            var sb = new StringBuilder();
            while (true)
            {
                var c = s[I++];
                if (c == '"') return sb.ToString();
                if (c != '\\') { sb.Append(c); continue; }
                var e = s[I++];
                switch (e)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'u': sb.Append((char)int.Parse(s.AsSpan(I, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture)); I += 4; break;
                    default: throw new FormatException($"escape غير معروف \\{e}");
                }
            }
        }
    }
}
