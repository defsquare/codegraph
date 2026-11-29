package dev.codegraph.spoon;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.codegraph.spoon.model.Edge;
import dev.codegraph.spoon.model.EdgeKind;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import spoon.Launcher;
import spoon.reflect.CtModel;

/**
 * MM-6 (docs/model-metamodel.md): an edge to a STUB names the member the site
 * wrote, by its simple name. Before it, {@code lines.add(x); lines.remove(x);}
 * folded into one edge to the {@code List} stub, and no reader could tell a read
 * of a store from a write.
 *
 * <p>Each test names one site kind; the last two hold the merge rule from both
 * sides: two members at one site stay two edges, and a read and a write of one
 * member at one site stay one access with both flags.
 */
class MemberOnStubEdgeTest {

  private static final String LEDGER_FILE = "com/acme/store/Ledger.java";

  private static final String LEDGER =
      """
      package com.acme.store;

      import com.nonexistent.ext.Counter;
      import java.util.ArrayList;
      import java.util.List;
      import java.util.function.Function;
      import java.util.logging.Logger;

      public class Ledger {

        static final Logger LOG = Logger.getLogger("ledger");

        static final Object SINK = System.out;

        private final List<String> lines = new ArrayList<>();

        void record(String line) {
          lines.add(line); lines.remove(line);
          System.out.println(System.err);
          Counter.total = Counter.total + 1;
          Counter.hits++;
          Function<String, Integer> parse = Integer::parseInt;
          List<String> copy = new ArrayList<String>(lines);
          Function<Integer, List<String>> make = ArrayList::new;
          own();
          Object type = Logger.class;
        }

        void own() {
        }
      }
      """;

  private static final String RECORD = "java:com.acme.store/Ledger.record(java.lang.String)";
  private static final String LIST = "java:java.util/List";
  private static final String SYSTEM = "java:java.lang/System";

  private record Run(List<Edge> edges, CorpusWhitelist whitelist) {}

  @Test
  void aCallOnAStubNamesTheMethodBySimpleName(@TempDir Path root) throws IOException {
    Edge add = only(run(root).edges(), EdgeKind.INVOCATION, RECORD, LIST, "add");
    assertEquals(lineOf("    lines.add(line); lines.remove(line);"), add.anchor().startLine());
  }

  @Test
  void twoMembersOfOneStubAtOneSiteAreTwoEdges(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    int line = lineOf("    lines.add(line); lines.remove(line);");
    List<String> members =
        edges.stream()
            .filter(e -> e.edge() == EdgeKind.INVOCATION && e.from().equals(RECORD) && e.to().equals(LIST))
            .filter(e -> e.anchor().startLine() == line)
            .map(Edge::member)
            .toList();
    assertEquals(List.of("add", "remove"), members, () -> "at line " + line + ":\n" + lines(edges));
  }

  @Test
  void aFieldOfAStubIsAnAccessNamingTheField(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    int line = lineOf("    System.out.println(System.err);");
    List<String> members =
        edges.stream()
            .filter(e -> e.edge() == EdgeKind.ACCESS && e.to().equals(SYSTEM) && e.anchor().startLine() == line)
            .map(Edge::member)
            .toList();
    assertEquals(List.of("err", "out"), members, () -> lines(edges));
    only(edges, EdgeKind.INVOCATION, RECORD, "java:java.io/PrintStream", "println");
  }

  /** {@code x = x + 1} and {@code x++} on a stub's field: one access per member, both flags. */
  @Test
  void aReadAndAWriteOfOneMemberAtOneSiteStayOneAccess(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    for (String member : List.of("total", "hits")) {
      Edge access = only(edges, EdgeKind.ACCESS, RECORD, "java:com.nonexistent.ext/Counter", member);
      assertTrue(access.isRead() && access.isWrite(), () -> member + " is read and written: " + access);
    }
  }

  @Test
  void aMethodReferenceToAStubNamesTheMethod(@TempDir Path root) throws IOException {
    only(run(root).edges(), EdgeKind.INVOCATION, RECORD, "java:java.lang/Integer", "parseInt");
  }

  /**
   * {@code new ArrayList<>(…)} and {@code ArrayList::new}: the edge to the type
   * already says everything the site wrote, so no member is named.
   */
  @Test
  void aConstructorCallOnAStubNamesNoMember(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    List<Edge> constructions =
        edges.stream()
            .filter(e -> e.to().equals("java:java.util/ArrayList") && e.edge() == EdgeKind.INVOCATION)
            .toList();
    assertEquals(2, constructions.size(), () -> lines(edges));
    constructions.forEach(e -> assertNull(e.member(), () -> "a constructor names no member: " + e));
  }

  /** Outside every invocable the call and the access degrade to a reference, which keeps the member. */
  @Test
  void aSiteInAFieldInitializerIsAReferenceNamingTheMember(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    only(edges, EdgeKind.REFERENCE, "java:com.acme.store/Ledger.LOG", "java:java.util.logging/Logger", "getLogger");
    only(edges, EdgeKind.REFERENCE, "java:com.acme.store/Ledger.SINK", SYSTEM, "out");
  }

  /** {@code Logger.class} is a class literal, not a field of Logger: no member. */
  @Test
  void aClassLiteralNamesNoMember(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    int line = lineOf("    Object type = Logger.class;");
    List<Edge> literal =
        edges.stream()
            .filter(e -> e.to().equals("java:java.util.logging/Logger") && e.anchor().startLine() == line)
            .toList();
    assertTrue(!literal.isEmpty(), () -> lines(edges));
    literal.forEach(e -> assertNull(e.member(), () -> "a class literal names no member: " + e));
  }

  /** A written type use names no member: there is none at the site. */
  @Test
  void aTypeReferenceNamesNoMember(@TempDir Path root) throws IOException {
    List<Edge> edges = run(root).edges();
    List<Edge> declarations =
        edges.stream()
            .filter(e -> e.edge() == EdgeKind.REFERENCE && e.to().equals("java:java.util.function/Function"))
            .toList();
    assertTrue(!declarations.isEmpty(), () -> lines(edges));
    declarations.forEach(e -> assertNull(e.member(), () -> e.toString()));
  }

  /** Core's integrity rule, held here: a member only on the three kinds, only to a stub. */
  @Test
  void aMemberIsNamedOnlyOnAnEdgeToAStub(@TempDir Path root) throws IOException {
    Run run = run(root);
    Set<EdgeKind> legal = Set.of(EdgeKind.INVOCATION, EdgeKind.ACCESS, EdgeKind.REFERENCE);
    List<Edge> named = run.edges().stream().filter(e -> e.member() != null).toList();
    assertTrue(named.size() >= 8, () -> "members named: " + lines(run.edges()));
    for (Edge edge : named) {
      assertTrue(legal.contains(edge.edge()), () -> "illegal kind: " + edge);
      assertTrue(!run.whitelist().declares(edge.to()), () -> "a member on an edge to a corpus entity: " + edge);
    }
    assertTrue(
        run.edges().stream().anyMatch(e -> e.to().equals("java:com.acme.store/Ledger.own()") && e.member() == null),
        "a call to a corpus method carries no member");
  }

  // ------------------------------------------------------------------ plumbing

  private static Edge only(List<Edge> edges, EdgeKind kind, String from, String to, String member) {
    List<Edge> matches =
        edges.stream()
            .filter(e -> e.edge() == kind && e.from().equals(from) && e.to().equals(to))
            .filter(e -> Objects.equals(e.member(), member))
            .toList();
    if (matches.size() != 1) {
      throw new AssertionError(
          "expected one " + kind + " " + from + " -> " + to + " member=" + member + ", got "
              + matches.size() + " in\n" + lines(edges));
    }
    return matches.get(0);
  }

  private static Run run(Path root) throws IOException {
    Path file = root.resolve(LEDGER_FILE);
    Files.createDirectories(file.getParent());
    Files.writeString(file, LEDGER);
    Launcher launcher = new Launcher();
    launcher.getEnvironment().setNoClasspath(true);
    launcher.getEnvironment().setComplianceLevel(17);
    launcher.addInputResource(root.toString());
    CtModel model = launcher.buildModel();
    CorpusWhitelist whitelist = EdgeExtractorTest.whitelistOf(model, root);
    return new Run(new EdgeExtractor(whitelist, new Anchors(root)).extract(model), whitelist);
  }

  private static int lineOf(String text) {
    List<String> source = List.of(LEDGER.split("\n", -1));
    int index = source.indexOf(text);
    if (index < 0) {
      throw new AssertionError("no line [" + text + "]");
    }
    return index + 1;
  }

  private static String lines(List<Edge> edges) {
    List<String> out = new ArrayList<>();
    for (Edge e : edges) {
      out.add(
          e.edge().json() + " " + e.from() + " -> " + e.to()
              + (e.member() == null ? "" : " ." + e.member())
              + " @" + e.anchor().startLine()
              + (e.isRead() == null ? "" : " r=" + e.isRead() + " w=" + e.isWrite()));
    }
    return String.join("\n", out);
  }
}
