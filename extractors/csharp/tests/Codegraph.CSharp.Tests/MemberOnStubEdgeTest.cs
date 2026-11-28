using Codegraph.CSharp.Model;

namespace Codegraph.CSharp.Tests;

/// <summary>
/// MM-6: an invocation, access or reference to a STUB names the member the
/// site wrote, by its simple name. Constructors, delegate calls, indexers,
/// operators, type uses and every edge to a corpus entity name none.
/// </summary>
public class MemberOnStubEdgeTest
{
    private static List<Edge> Of(ExtractedModel model, string kind, string from, string to) =>
        model.Edges.Where(e => e.Kind == kind && e.From.Render() == from && e.To.Render() == to)
            .OrderBy(e => e.Anchor.StartLine).ThenBy(e => e.Member ?? "", StringComparer.Ordinal).ToList();

    private static ExtractedModel Run(string body, string extra = "") =>
        Harness.Extract(("A.cs", "using System; using System.Linq; using System.Collections.Generic; using static System.Math;\n"
            + "namespace N {\n" + extra + "\npublic class A {\n" + body + "\n}\n}\n")).Model;

    [Fact]
    public void AMethodCallOnAStubNamesTheMethod()
    {
        var model = Run("public string R(System.Text.StringBuilder b) { b.Append(1); return b.ToString(); }");
        var calls = Of(model, "invocation", "csharp:N/A.R(System.Text.StringBuilder)", "csharp:System.Text/StringBuilder");
        Assert.Equal(["Append", "ToString"], calls.Select(e => e.Member));
    }

    [Fact]
    public void AStaticCallNamesTheMethodWithOrWithoutItsType()
    {
        var model = Run("public double R(double v) { Console.WriteLine(v); return Round(v); }");
        Assert.Equal(["WriteLine"], Of(model, "invocation", "csharp:N/A.R(System.Double)", "csharp:System/Console").Select(e => e.Member));
        Assert.Equal(["Round"], Of(model, "invocation", "csharp:N/A.R(System.Double)", "csharp:System/Math").Select(e => e.Member));
        // The receiver `Console` is a type use: a reference, naming nothing.
        Assert.All(Of(model, "reference", "csharp:N/A.R(System.Double)", "csharp:System/Console"), e => Assert.Null(e.Member));
    }

    [Fact]
    public void AFieldOrPropertyOfAStubIsAnAccessNamingIt()
    {
        var model = Run("public int R(List<int> xs, System.Text.StringBuilder b) {\nb.Length = 0;\nvar t = DateTime.Today;\nreturn xs.Count;\n}");
        const string from = "csharp:N/A.R(System.Collections.Generic.List`1<System.Int32>,System.Text.StringBuilder)";
        var length = Of(model, "access", from, "csharp:System.Text/StringBuilder").Single();
        Assert.Equal(("Length", false, true), (length.Member, length.IsRead, length.IsWrite));
        Assert.Equal(["Today"], Of(model, "access", from, "csharp:System/DateTime").Select(e => e.Member));
        Assert.Equal(["Count"], Of(model, "access", from, "csharp:System.Collections.Generic/List`1").Select(e => e.Member));
    }

    [Fact]
    public void AnEventOfAStubIsAnAccessNamingTheEvent()
    {
        var model = Run("public void R(EventHandler h) { AppDomain.CurrentDomain.ProcessExit += h; }");
        Assert.Equal(["CurrentDomain", "ProcessExit"], Of(model, "access", "csharp:N/A.R(System.EventHandler)", "csharp:System/AppDomain").Select(e => e.Member));
    }

    [Fact]
    public void AMethodGroupOfAStubIsAReferenceNamingTheMethod()
    {
        var model = Run("public Action<string> R() { Action<string> w = Console.WriteLine; return w; }");
        var refs = Of(model, "reference", "csharp:N/A.R()", "csharp:System/Console");
        Assert.Contains(refs, e => e.Member == "WriteLine");
        Assert.Contains(refs, e => e.Member is null); // the receiver `Console`, a type use
    }

    [Fact]
    public void ExtensionCallsOnOneLineAreOneEdgePerMember()
    {
        var model = Run("public long R(IEnumerable<long> xs) => xs.Select(x => x).DefaultIfEmpty(0L).Max();");
        var calls = Of(model, "invocation", "csharp:N/A.R(System.Collections.Generic.IEnumerable`1<System.Int64>)", "csharp:System.Linq/Enumerable");
        Assert.Equal(["DefaultIfEmpty", "Max", "Select"], calls.Select(e => e.Member));
    }

    [Fact]
    public void AnIndexerADelegateCallAndAnOperatorNameNone()
    {
        var model = Run("public TimeSpan R(List<int> xs, Func<int, int> f, DateTime a, DateTime b) {\nvar x = xs[0];\nf(x);\nf.Invoke(x);\nreturn a - b;\n}");
        const string from = "csharp:N/A.R(System.Collections.Generic.List`1<System.Int32>,System.Func`2<System.Int32,System.Int32>,System.DateTime,System.DateTime)";
        Assert.Null(Of(model, "access", from, "csharp:System.Collections.Generic/List`1").Single().Member);
        // `f(x)` writes no member; `f.Invoke(x)` writes `Invoke`.
        Assert.Equal([null, "Invoke"], Of(model, "invocation", from, "csharp:System/Func`2").Select(e => e.Member));
        Assert.Null(Of(model, "invocation", from, "csharp:System/DateTime").Single().Member);
    }

    [Fact]
    public void ConstructorsTypeUsesAndAttributesNameNone()
    {
        var model = Harness.Extract(("A.cs", """
            namespace N {
              public class E : System.Exception { public E(string m) : base(m) {} }
              [System.Obsolete("x")]
              public class A {
                private readonly System.Text.StringBuilder b = new();
                public System.Type R() { var s = new System.Text.StringBuilder(); var n = nameof(System.Console); return typeof(System.Console); }
              }
            }
            """)).Model;
        var toStubs = model.Edges.Where(e => e.To.Module is "System" or "System.Text").ToList();
        Assert.NotEmpty(toStubs);
        Assert.All(toStubs, e => Assert.Null(e.Member));
    }

    [Fact]
    public void AnEdgeToACorpusEntityNamesNone()
    {
        var model = Run("""
            public bool R(M m, M n) { Helper(); var c = m.Cents; return m.Equals(n); }
            private static void Helper() {}
            """, "public record M(long Cents);");
        Assert.All(model.Edges, e => Assert.True(e.Member is null || !model.Entities.Any(x => x.Key.Equals(e.To)),
            $"{e.Kind} {e.From.Render()} -> {e.To.Render()} names {e.Member}"));
        // `m.Equals` is a synthesized member: its edge goes to the corpus record M, naming nothing.
        Assert.All(Of(model, "invocation", "csharp:N/A.R(N.M,N.M)", "csharp:N/M"), e => Assert.Null(e.Member));
    }

    [Fact]
    public void TwoMembersOfOneStubAtOneSiteAreTwoEdges()
    {
        var model = Run("public int R(List<int> xs) => xs.Count + xs.Capacity;");
        Assert.Equal(["Capacity", "Count"], Of(model, "access", "csharp:N/A.R(System.Collections.Generic.List`1<System.Int32>)", "csharp:System.Collections.Generic/List`1").Select(e => e.Member));
    }

    [Fact]
    public void OneMemberAtOneSiteMergesAsBefore()
    {
        var model = Run("public void R(System.Text.StringBuilder b) { b.Length = b.Length + b.Length; }");
        var accesses = Of(model, "access", "csharp:N/A.R(System.Text.StringBuilder)", "csharp:System.Text/StringBuilder");
        // Two reads of Length merge into one; the write stays its own fact, as it did before MM-6.
        Assert.Equal(2, accesses.Count);
        Assert.All(accesses, e => Assert.Equal("Length", e.Member));
        Assert.Single(accesses, e => e.IsRead == true && e.IsWrite == false);
        Assert.Single(accesses, e => e.IsRead == false && e.IsWrite == true);
    }

    // ------------------------------------------------- unbound receivers --

    private static List<Edge> ToUnresolved(ExtractedModel model, string from, string stub) =>
        Of(model, "reference", from, "csharp:<unresolved>/" + stub);

    [Fact]
    public void AnUnboundReceiverNamesTheOneNameWrittenAfterIt()
    {
        var model = Run("public object R(object o, string s) {\nvar a = JsonConvert.SerializeObject(o);\nvar b = JsonConvert.Settings;\nreturn JsonConvert.Deserialize<object>(s);\n}");
        const string from = "csharp:N/A.R(System.Object,System.String)";
        Assert.Equal(["SerializeObject", "Settings", "Deserialize"], ToUnresolved(model, from, "JsonConvert").Select(e => e.Member));
    }

    [Fact]
    public void ALongerChainNamesOnlyTheFirstNameAfterTheUnboundReceiver()
    {
        var model = Run("public void R() { Ledger.Client.Post(1); }");
        Assert.Equal(["Client"], ToUnresolved(model, "csharp:N/A.R()", "Ledger").Select(e => e.Member));
        Assert.DoesNotContain(model.Edges, e => e.Member is "Post");
    }

    [Fact]
    public void TwoMembersOfOneUnboundReceiverAtOneSiteAreTwoEdges()
    {
        var model = Run("public string R(object o) => JsonConvert.SerializeObject(o) + JsonConvert.ToString(o);");
        Assert.Equal(["SerializeObject", "ToString"], ToUnresolved(model, "csharp:N/A.R(System.Object)", "JsonConvert").Select(e => e.Member));
    }

    [Fact]
    public void AnUnboundTypeUseNamesNone()
    {
        var model = Run("""
            [Audit] public object R(Unbound u) {
              Unbound v = new Unbound();
              var t = typeof(Unbound);
              var xs = new List<Unbound>();
              return v;
            }
            """);
        var refs = model.Edges.Where(e => e.To.Module == NaturalKey.UnresolvedModule).ToList();
        Assert.NotEmpty(refs);
        Assert.All(refs, e => Assert.Null(e.Member));
    }

    // ------------------------------------------------------------ writer --

    [Fact]
    public void TheWriterPutsMemberRightAfterProvenance()
    {
        var model = Run("public void R(System.Text.StringBuilder b) { b.Append(1); }");
        var line = JsonlWriter.Lines(model).Single(l => l.Contains("\"member\":"));
        Assert.Matches("^\\{\"t\":\"x\",\"k\":\\d+,\"f\":\\d+,\"o\":\\d+,\"p\":\\d+,\"member\":\"Append\",\"anchor\":\\[", line);
    }

    [Fact]
    public void MemberIsTheLastTiebreakAbsentFirstThenOrdinal()
    {
        var model = Run("public void R(System.Text.StringBuilder b) { b.Append(1); }");
        var call = model.Edges.Single(e => e.Member == "Append");
        var written = JsonlWriter.Lines(model).Single(l => l.Contains("\"member\":\"Append\""));
        model.Edges.Remove(call);
        // Inserted in the reverse of the expected order; culture order would put "alpha" before "Zeta".
        model.Edges.Add(call with { Member = "alpha" });
        model.Edges.Add(call with { Member = "Zeta" });
        model.Edges.Add(call with { Member = null });
        var bare = written.Replace(",\"member\":\"Append\"", "");
        var expected = new[] { bare, written.Replace("Append", "Zeta"), written.Replace("Append", "alpha") };
        var tied = JsonlWriter.Lines(model).Where(l => expected.Contains(l)).ToList();
        Assert.Equal(expected, tied);
    }

    [Fact]
    public void TheHeaderStatesSchemaVersionOneOneZero()
    {
        Assert.Contains("\"schemaVersion\":\"1.1.0\"", JsonlWriter.Lines(Run("")).First());
    }
}
