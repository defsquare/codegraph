package dev.codegraph.spoon;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.fasterxml.jackson.databind.JsonNode;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * MM-7 and MM-8 (contract 1.2.0) on the fixture corpus, every expectation
 * counted by hand from {@code fixtures/java/src}: the written type as a tree,
 * {@code TWithReceiver} on what needs an instance, and the receiver an access
 * goes through.
 */
class TypeExprAndReceiverTest {

  private static final String P = "java:com.acme.order/";
  private static final String LIST = "java:java.util/List";

  @TempDir static Path outputDirectory;

  private static Map<String, JsonNode> entities;
  private static List<JsonNode> accesses;
  private static String schemaVersion;

  @BeforeAll
  static void extract() {
    ExtractorHarness.Run run =
        ExtractorHarness.runOnFixtures(outputDirectory.resolve("model.jsonl")).succeeded();
    JsonNode model = run.model();
    schemaVersion = model.path("schemaVersion").asText();
    entities =
        ExtractorHarness.elements(model.path("entities")).stream()
            .collect(Collectors.toMap(e -> e.path("id").asText(), Function.identity()));
    accesses =
        ExtractorHarness.elements(model.path("edges")).stream()
            .filter(e -> e.path("edge").asText().equals("access"))
            .toList();
  }

  @Test
  void theHeaderStatesContract120() {
    assertEquals("1.2.0", schemaVersion);
  }

  // ---------------------------------------------------------------- typeExpr

  @Test
  void aPrimitiveIsItsKeyword() {
    // Basket: `private long total;`
    assertEquals("long", render(P + "Basket.total"));
    assertEquals("primitive", typeExpr(P + "Basket.total").path("k").asText());
  }

  @Test
  void aGenericKeepsItsArgument() {
    // Basket: `private final List<Line> lines` — the head is the declaredType too.
    JsonNode lines = typeExpr(P + "Basket.lines");
    assertEquals("named", lines.path("k").asText());
    assertEquals(LIST, lines.path("type").asText());
    assertEquals(1, lines.path("args").size());
    assertEquals(P + "Basket.Line", lines.path("args").path(0).path("type").asText());
    assertEquals(LIST, entities.get(P + "Basket.lines").path("declaredType").asText());
  }

  @Test
  void anArrayWrapsItsComponent() {
    // Batch: `int[] counts`, `Money[] prices`; Reporting.lines(String... rows) is varargs.
    assertEquals("array(int)", render(P + "Batch.counts"));
    assertEquals("array(" + P + "Money)", render(P + "Batch.prices"));
    assertEquals(
        "array(java:java.lang/String)", render(P + "Reporting.lines(java.lang.String[])#param:rows"));
  }

  @Test
  void aWildcardIsKeptAsItsText() {
    // OrderService.archive: `java.util.List<? extends Order> orders` — the only
    // wildcard in the corpus. The id stays erased, and the reference to Order stays.
    String orders = P + "OrderService.archive(java.util.List)#param:orders";
    assertEquals(LIST + "<«? extends Order»>", render(orders));
    assertEquals(LIST, entities.get(orders).path("declaredType").asText());
    long unevaluated =
        entities.values().stream().filter(e -> render(e).contains("«")).count();
    assertEquals(1, unevaluated, "the corpus writes one type this extractor does not structure");
  }

  @Test
  void aTypeVariableIsNamedNotErased() {
    // Reporting.max: returns T, takes List<T>, declares `T best` and `T value`;
    // Reporting.first: returns T, takes List<T>. Six carriers, every one named T.
    Set<String> carriers = new TreeSet<>();
    for (JsonNode entity : entities.values()) {
      if (render(entity).contains("$")) {
        carriers.add(entity.path("id").asText());
        assertTrue(render(entity).matches("[^$]*(\\$T[^$]*)+"), entity.path("id").asText());
      }
    }
    assertEquals(
        new TreeSet<>(
            List.of(
                P + "Reporting.max(java.util.List)",
                P + "Reporting.max(java.util.List)#param:values",
                P + "Reporting.max(java.util.List)#local:best:25",
                P + "Reporting.max(java.util.List)#local:value:26",
                P + "Reporting.first(java.util.List)",
                P + "Reporting.first(java.util.List)#param:values")),
        carriers);
    assertEquals("$T", render(P + "Reporting.first(java.util.List)"));
    assertEquals(LIST + "<$T>", render(P + "Reporting.first(java.util.List)#param:values"));
  }

  @Test
  void nothingIsInferred() {
    // A void return, a constructor and an implicitly typed lambda parameter
    // (Notifications: `order -> log(…)`) write no type.
    assertFalse(entities.get(P + "StockGuard.ensure(int)").has("typeExpr"));
    assertFalse(entities.get(P + "Order.<init>(java.lang.String)").has("typeExpr"));
    JsonNode lambdaParameter =
        entities.values().stream()
            .filter(e -> e.path("kind").asText().equals("parameter"))
            .filter(e -> e.path("id").asText().startsWith(P + "Notifications#"))
            .findFirst()
            .orElseThrow();
    assertFalse(lambdaParameter.has("typeExpr"));
    assertTrue(ExtractorHarness.traitsOf(lambdaParameter).contains("TTypedEntity"));
  }

  @Test
  void everyTypedEntityThatWritesATypeCarriesOne() {
    // Typed entities with no typeExpr, by hand: the eight void methods
    // (Basket.add, Notifications.log/notifyShipped, OrderService.archive ×2,
    // StockGuard.ensure/check, LedgerAdapter.post) and the one lambda parameter.
    List<String> without =
        entities.values().stream()
            .filter(e -> ExtractorHarness.traitsOf(e).contains("TTypedEntity"))
            .filter(e -> !e.has("typeExpr"))
            .map(e -> e.path("id").asText())
            .sorted()
            .toList();
    assertEquals(9, without.size(), without.toString());
  }

  // ------------------------------------------------------------ TWithReceiver

  @Test
  void anInstanceMemberHasAReceiverAndAStaticOneDoesNot() {
    // Order: `static final int MAX_LINES` vs `private final Channel channel`;
    // Money: `static Money zero()` vs `Money times(int)`; Channel.WEB is a constant.
    assertTrue(hasReceiver(P + "Order.channel"));
    assertFalse(hasReceiver(P + "Order.MAX_LINES"));
    assertTrue(hasReceiver(P + "Money.times(int)"));
    assertFalse(hasReceiver(P + "Money.zero()"));
    assertFalse(hasReceiver(P + "Channel.WEB"));
    // A record component, an abstract interface method, an annotation element
    // and a constructor all need an instance.
    assertTrue(hasReceiver(P + "Money.cents"));
    assertTrue(hasReceiver(P + "Priceable.price()"));
    assertTrue(hasReceiver(P + "Audited.value()"));
    assertTrue(hasReceiver(P + "Order.<init>(java.lang.String)"));
    // A lambda and a parameter never do.
    for (JsonNode entity : entities.values()) {
      String kind = entity.path("kind").asText();
      if (Set.of("lambda", "parameter", "localVariable", "class", "package").contains(kind)) {
        assertFalse(hasReceiver(entity.path("id").asText()), entity.path("id").asText());
      }
    }
  }

  // ----------------------------------------------------------------- receiver

  @Test
  void anAccessSaysWhichReceiverItWentThrough() {
    // Order(String, Channel): `this.channel = channel` — written `this`.
    assertEquals("self", receiverOf(P + "Order.<init>(java.lang.String,com.acme.order.Channel)", P + "Order.channel"));
    // Order.discount: `total.times(…)` — implied `this`, a field inherited from AbstractOrder.
    assertEquals("self", receiverOf(P + "Order.discount(int)", P + "AbstractOrder.total"));
    // Basket.Cursor.next: `lines.get(index++)` — `index` is the cursor's own,
    // `lines` the OUTER basket's: another object.
    assertEquals("self", receiverOf(P + "Basket.Cursor.next()", P + "Basket.Cursor.index"));
    assertEquals("other", receiverOf(P + "Basket.Cursor.next()", P + "Basket.lines"));
    // Order(String): `Channel.WEB` is static, `System.out` a stub: neither names one.
    assertEquals("-", receiverOf(P + "Order.<init>(java.lang.String)", P + "Channel.WEB"));
    assertEquals("-", receiverOf(P + "Notifications.log(java.lang.String)", "java:java.lang/System"));
  }

  @Test
  void receiversCountedByHand() {
    // 33 accesses: 29 through the accessor's own `this` (written, implied or
    // inherited), 1 through the outer basket, 3 with none (Channel.WEB is
    // static; System.out and LedgerClient.AUDIT_TAG are stubs).
    Map<String, Integer> counts = new TreeMap<>();
    for (JsonNode access : accesses) {
      counts.merge(access.path("receiver").asText("-"), 1, Integer::sum);
    }
    assertEquals(Map.of("self", 29, "other", 1, "-", 3), counts);
  }

  // ----------------------------------------------------------------- helpers

  private static JsonNode typeExpr(String id) {
    JsonNode entity = entities.get(id);
    assertNotNull(entity, "no entity " + id);
    assertTrue(entity.has("typeExpr"), id + " carries no typeExpr");
    return entity.path("typeExpr");
  }

  private static String render(String id) {
    return render(typeExpr(id));
  }

  /** A compact rendering: `«…»` an unevaluated text, `$T` a variable. */
  private static String render(JsonNode node) {
    if (node.has("typeExpr")) {
      return render(node.path("typeExpr"));
    }
    switch (node.path("k").asText()) {
      case "named":
        if (!node.has("args")) {
          return node.path("type").asText();
        }
        return node.path("type").asText()
            + "<"
            + ExtractorHarness.elements(node.path("args")).stream()
                .map(TypeExprAndReceiverTest::render)
                .collect(Collectors.joining(","))
            + ">";
      case "primitive":
        return node.path("name").asText();
      case "array":
        return "array(" + render(node.path("of")) + ")";
      case "variable":
        return "$" + node.path("name").asText();
      case "unevaluated":
        return "«" + node.path("source").asText() + "»";
      default:
        return "";
    }
  }

  private static boolean hasReceiver(String id) {
    JsonNode entity = entities.get(id);
    assertNotNull(entity, "no entity " + id);
    return ExtractorHarness.traitsOf(entity).contains("TWithReceiver");
  }

  private static String receiverOf(String from, String to) {
    List<JsonNode> found =
        accesses.stream()
            .filter(e -> e.path("from").asText().equals(from) && e.path("to").asText().equals(to))
            .toList();
    assertEquals(1, found.size(), "accesses " + from + " -> " + to);
    return found.get(0).path("receiver").asText("-");
  }
}
