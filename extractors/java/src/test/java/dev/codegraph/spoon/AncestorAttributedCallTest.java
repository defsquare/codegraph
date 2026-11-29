package dev.codegraph.spoon;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.codegraph.spoon.model.Edge;
import dev.codegraph.spoon.model.EdgeKind;
import dev.codegraph.spoon.model.Provenance;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import spoon.Launcher;
import spoon.reflect.CtModel;

/**
 * A call to a method a corpus type inherits from a library type has no declaring
 * type Spoon can name without the library's jar: {@code owners.save(owner)} on an
 * {@code OwnerRepository extends JpaRepository<Owner, Integer>} left no edge at all
 * (spring-petclinic: five write sites, while the reads the interface redeclares
 * resolved). When nothing in the corpus declares the name and exactly ONE library
 * type of the receiver's supertype closure could answer, the call is that type's —
 * an inference by elimination, so {@code derived}, naming the member (MM-6).
 *
 * <p>The real pass 1 builds the whitelist here, so what is asserted is what the
 * extractor would write. Every {@code com.nonexistent} type is on no classpath.
 */
class AncestorAttributedCallTest {

  private static final String PACKAGE = "java:com.acme.shop/";
  private static final String STORE = "java:com.nonexistent.store/CrudStore";
  private static final String BASE = "java:com.nonexistent.web/BaseController";

  private static final Map<String, String> SOURCES = new LinkedHashMap<>();

  static {
    SOURCES.put(
        "com/acme/shop/Owner.java",
        """
        package com.acme.shop;

        public class Owner {}
        """);
    SOURCES.put(
        "com/acme/shop/OwnerStore.java",
        """
        package com.acme.shop;

        import com.nonexistent.store.CrudStore;

        public interface OwnerStore extends CrudStore<Owner, Integer> {
          Owner findById(Integer id);
        }
        """);
    SOURCES.put(
        "com/acme/shop/OwnerController.java",
        """
        package com.acme.shop;

        public class OwnerController {

          private final OwnerStore owners;

          private final Object initial = owners.count();

          OwnerController(OwnerStore owners) {
            this.owners = owners;
          }

          void viaField(Owner owner) {
            this.owners.save(owner);
          }

          void viaBareField(Owner owner) {
            owners.saveAndFlush(owner);
          }

          void viaParameter(OwnerStore store, Owner owner) {
            store.save(owner);
          }

          void viaTypedLocal(Owner owner) {
            OwnerStore local = owners;
            local.delete(owner);
          }

          void viaInferredLocal(Owner owner) {
            var inferred = owners;
            inferred.flush();
          }

          Owner read(Integer id) {
            return this.owners.findById(id);
          }
        }
        """);
  }

  // ----------------------------------------------- condition 1: the receiver

  @Test
  void aCallOnAFieldTypedByACorpusInterfaceReachesItsOneLibraryAncestor(@TempDir Path root) throws IOException {
    Extraction run = extract(root);
    Edge edge = single(run, PACKAGE + "OwnerController.viaField(com.acme.shop.Owner)", STORE, "save");
    assertEquals(EdgeKind.INVOCATION, edge.edge());
    assertEquals(Provenance.DERIVED, edge.provenance());
    assertEquals(lineOf("com/acme/shop/OwnerController.java", "    this.owners.save(owner);"), edge.anchor().startLine());
    single(run, PACKAGE + "OwnerController.viaBareField(com.acme.shop.Owner)", STORE, "saveAndFlush");
  }

  @Test
  void aParameterAndAnExplicitlyTypedLocalAreReceiversAsWell(@TempDir Path root) throws IOException {
    Extraction run = extract(root);
    single(run, PACKAGE + "OwnerController.viaParameter(com.acme.shop.OwnerStore,com.acme.shop.Owner)", STORE, "save");
    single(run, PACKAGE + "OwnerController.viaTypedLocal(com.acme.shop.Owner)", STORE, "delete");
  }

  /** Outside every invocable the fact degrades to a reference, as any call folded to a stub does. */
  @Test
  void aCallInAFieldInitializerIsAReferenceNamingTheMember(@TempDir Path root) throws IOException {
    Edge edge = single(extract(root), PACKAGE + "OwnerController.initial", STORE, "count");
    assertEquals(EdgeKind.REFERENCE, edge.edge());
    assertEquals(Provenance.DERIVED, edge.provenance());
  }

  /** {@code var} writes no type: the receiver's type is ECJ's inference, not the corpus's word. */
  @Test
  void aReceiverWhoseTypeIsNotWrittenStaysDropped(@TempDir Path root) throws IOException {
    Extraction run = extract(root);
    assertTrue(
        from(run, PACKAGE + "OwnerController.viaInferredLocal(com.acme.shop.Owner)").stream()
            .noneMatch(e -> e.edge() == EdgeKind.INVOCATION),
        () -> "a var receiver was attributed: " + run.edges());
  }

  /** The read the corpus interface redeclares resolved before and must stay byte-identical. */
  @Test
  void aCallTheCorpusDeclaresIsUnchanged(@TempDir Path root) throws IOException {
    List<Edge> read = from(extract(root), PACKAGE + "OwnerController.read(java.lang.Integer)");
    List<Edge> calls = read.stream().filter(e -> e.edge() == EdgeKind.INVOCATION).toList();
    assertEquals(1, calls.size(), () -> "invocations from read: " + read);
    assertEquals(PACKAGE + "OwnerStore.findById(java.lang.Integer)", calls.get(0).to());
    assertEquals(Provenance.DECLARED, calls.get(0).provenance());
    assertEquals(null, calls.get(0).member());
  }

  // ------------------------------- condition 1: this, super, and no receiver

  private static final String CONTROLLER = PACKAGE + "PetController";

  /** A corpus class with one library superclass: the enclosing class is the receiver's type. */
  private static final Map<String, String> CONTROLLER_SOURCES =
      Map.of(
          "com/acme/shop/PetController.java",
          """
          package com.acme.shop;

          import com.nonexistent.web.BaseController;
          import com.nonexistent.web.Callback;

          public class PetController extends BaseController {

            void unqualified() {
              redirect("/pets");
            }

            void explicitThis() {
              this.render("pets");
            }

            @Override
            public void handle(Object request) {
              super.handle(request);
            }

            Callback inALambdaEcjCouldNotType() {
              return event -> refresh();
            }

            class Inner {
              void outerAncestor() {
                redirect("/inner");
              }
            }
          }
          """,
          "com/acme/shop/MockedController.java",
          """
          package com.acme.shop;

          import static com.nonexistent.mock.Mocks.*;

          import com.nonexistent.web.BaseController;

          public class MockedController extends BaseController {

            void staticallyImported() {
              mock(Owner.class);
            }

            void qualified() {
              this.render("mocked");
            }
          }
          """,
          "com/acme/shop/Owner.java",
          "package com.acme.shop;\n\npublic class Owner {}\n");

  @Test
  void anUnqualifiedCallAndAThisCallReachTheEnclosingClassesLibraryAncestor(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CONTROLLER_SOURCES);
    Edge bare = single(run, CONTROLLER + ".unqualified()", BASE, "redirect");
    assertEquals(EdgeKind.INVOCATION, bare.edge());
    assertEquals(Provenance.DERIVED, bare.provenance());
    single(run, CONTROLLER + ".explicitThis()", BASE, "render");
  }

  /** {@code super.m()} skips the class itself: its own override of {@code handle} is no evidence against it. */
  @Test
  void aSuperCallReachesTheLibrarySuperclassDespiteTheOverride(@TempDir Path root) throws IOException {
    single(extract(root, CONTROLLER_SOURCES), CONTROLLER + ".handle(java.lang.Object)", BASE, "handle");
  }

  /** JLS §15.12.1 looks through the enclosing classes: the inner class has no ancestor of its own. */
  @Test
  void anUnqualifiedCallInAnInnerClassReachesTheOuterClassesAncestor(@TempDir Path root) throws IOException {
    single(extract(root, CONTROLLER_SOURCES), CONTROLLER + ".Inner.outerAncestor()", BASE, "redirect");
  }

  @Test
  void anUnqualifiedCallInALambdaEcjCouldNotTypeIsAttributedToo(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CONTROLLER_SOURCES);
    List<Edge> fromLambda =
        run.edges().stream()
            .filter(e -> e.from().startsWith(CONTROLLER + "#com/acme/shop/PetController.java:"))
            .filter(e -> e.to().equals(BASE) && "refresh".equals(e.member()))
            .toList();
    assertEquals(1, fromLambda.size(), () -> "edges: " + run.edges().stream().map(AncestorAttributedCallTest::render).toList());
    assertEquals(Provenance.DERIVED, fromLambda.get(0).provenance());
  }

  /**
   * A static on-demand import may bind the name ({@code mock} from Mockito
   * arrives exactly like an inherited call): "nothing in the corpus declares it"
   * no longer points at the ancestor, so an unqualified call there stays dropped.
   * A qualified {@code this.m()} in the same file is unaffected.
   */
  @Test
  void aStaticOnDemandImportKeepsAnUnqualifiedCallDropped(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CONTROLLER_SOURCES);
    assertTrue(
        from(run, PACKAGE + "MockedController.staticallyImported()").stream()
            .noneMatch(e -> e.edge() == EdgeKind.INVOCATION),
        () -> "a statically importable name was attributed: " + from(run, PACKAGE + "MockedController.staticallyImported()"));
    single(run, PACKAGE + "MockedController.qualified()", BASE, "render");
  }

  // --------------------- condition 2: nothing in the corpus declares the name

  private static final Map<String, String> REDECLARED_SOURCES =
      Map.of(
          "com/acme/shop/Owner.java",
          "package com.acme.shop;\n\npublic class Owner {}\n",
          "com/acme/shop/Renamable.java",
          """
          package com.acme.shop;

          public interface Renamable {
            void rename(String name);
          }
          """,
          "com/acme/shop/OwnerStore.java",
          """
          package com.acme.shop;

          import com.nonexistent.store.CrudStore;

          public interface OwnerStore extends CrudStore<Owner, Integer>, Renamable {
            Owner findById(Integer id);
          }
          """,
          "com/acme/shop/Redeclaring.java",
          """
          package com.acme.shop;

          import com.nonexistent.web.BaseController;
          import com.nonexistent.web.Callback;

          public class Redeclaring extends BaseController {

            private OwnerStore owners;

            void sameInterface() {
              owners.findById(1, "two");
            }

            Callback sameInterfaceInALambda() {
              return event -> owners.findById(7);
            }

            Callback corpusSuperinterfaceInALambda() {
              return event -> owners.rename("x");
            }

            Callback ownClassInALambda() {
              return event -> redirect("a", "b");
            }

            void redirect(int code) {}
          }
          """);

  /**
   * In a lambda ECJ could not type, a call the corpus declares arrives unbound
   * too. A method of that name in a corpus type of the closure is evidence the
   * call may be the corpus's, so the elimination is gone and the call stays
   * dropped — wherever the name is: the type itself, a corpus superinterface,
   * the enclosing class (an overload {@link UnboundCallLookup} found no arity for).
   */
  @Test
  void aNameACorpusTypeOfTheClosureDeclaresStaysDropped(@TempDir Path root) throws IOException {
    Extraction run = extract(root, REDECLARED_SOURCES);
    List<Edge> toLibrary =
        run.edges().stream()
            .filter(e -> e.from().startsWith(PACKAGE + "Redeclaring"))
            .filter(e -> e.to().equals(STORE) || e.to().equals(BASE))
            .filter(e -> e.edge() != EdgeKind.INHERITANCE)
            .toList();
    assertTrue(
        toLibrary.isEmpty(),
        () -> "attributed: " + toLibrary.stream().map(AncestorAttributedCallTest::render).toList());
    assertEquals(0, run.ancestorAttributedCalls());
    // ECJ binds the wrong-arity call to the one corpus findById; that edge predates the rule and stays.
    assertEquals(
        List.of(PACKAGE + "OwnerStore.findById(java.lang.Integer)"),
        from(run, PACKAGE + "Redeclaring.sameInterface()").stream()
            .filter(e -> e.edge() == EdgeKind.INVOCATION)
            .map(Edge::to)
            .toList());
  }

  /**
   * Lombok writes members no source declares ({@code @Getter} on a field is a
   * {@code getX()}), so in a type that carries a Lombok annotation the corpus's
   * silence about a name is no evidence. Found on apache/fineract: 2 319 calls
   * like {@code product.getLoanProductRelatedDetail()} charged to
   * {@code Persistable}, a library interface its entities implement.
   */
  private static final Map<String, String> LOMBOK_SOURCES =
      Map.of(
          "com/acme/shop/Entity.java",
          """
          package com.acme.shop;

          import com.nonexistent.data.Persistable;

          public abstract class Entity implements Persistable<Long> {}
          """,
          "com/acme/shop/Product.java",
          """
          package com.acme.shop;

          import lombok.Getter;

          public class Product extends Entity {

            @Getter
            private String detail;
          }
          """,
          "com/acme/shop/Account.java",
          """
          package com.acme.shop;

          @lombok.Data
          public class Account extends Entity {

            private String code;
          }
          """,
          "com/acme/shop/Plan.java",
          """
          package com.acme.shop;

          public class Plan extends Product {}
          """,
          "com/acme/shop/Pricing.java",
          """
          package com.acme.shop;

          public class Pricing {

            void fieldGetter(Product product) {
              product.getDetail();
            }

            void typeLevelData(Account account) {
              account.getCode();
            }

            void inheritedFromALombokSuperclass(Plan plan) {
              plan.getDetail();
            }

            void noLombokOnTheWay(Entity entity) {
              entity.isNew();
            }
          }
          """);

  @Test
  void aLombokAnnotatedTypeInTheClosureKeepsTheCallDropped(@TempDir Path root) throws IOException {
    Extraction run = extract(root, LOMBOK_SOURCES);
    String persistable = "java:com.nonexistent.data/Persistable";
    for (String method :
        List.of(
            "fieldGetter(com.acme.shop.Product)",
            "typeLevelData(com.acme.shop.Account)",
            "inheritedFromALombokSuperclass(com.acme.shop.Plan)")) {
      List<Edge> attributed =
          from(run, PACKAGE + "Pricing." + method).stream().filter(e -> e.to().equals(persistable)).toList();
      assertTrue(attributed.isEmpty(), () -> method + " was attributed: " + attributed);
    }
    single(run, PACKAGE + "Pricing.noLombokOnTheWay(com.acme.shop.Entity)", persistable, "isNew");
    assertEquals(1, run.ancestorAttributedCalls());
  }

  // ------------------------------- condition 3: exactly one library candidate

  private static final Map<String, String> CANDIDATE_SOURCES =
      Map.of(
          "com/acme/shop/Owner.java",
          "package com.acme.shop;\n\npublic class Owner {}\n",
          "com/acme/shop/AuditedStore.java",
          """
          package com.acme.shop;

          import com.nonexistent.audit.Audited;
          import com.nonexistent.store.CrudStore;

          public interface AuditedStore extends CrudStore<Owner, Integer>, Audited {}
          """,
          "com/acme/shop/Ledger.java",
          """
          package com.acme.shop;

          import com.nonexistent.audit.Audited;
          import java.util.ArrayList;

          public class Ledger extends ArrayList<String> implements Audited {}
          """,
          "com/acme/shop/Plain.java",
          """
          package com.acme.shop;

          import java.util.ArrayList;

          public class Plain extends ArrayList<String> {}
          """,
          "com/acme/shop/Callers.java",
          """
          package com.acme.shop;

          public class Callers {

            void twoLibraryParents(AuditedStore store, Owner owner) {
              store.save(owner);
            }

            void aVisibleJdkTypeLacksTheName(Ledger ledger) {
              ledger.audit("posted");
            }

            void onlyAVisibleJdkType(Plain plain) {
              plain.audit("posted");
            }
          }
          """);

  /** Which of the two declares {@code save} only the jars could say: dropped, counted apart. */
  @Test
  void twoLibraryTypesThatCouldAnswerAreAmbiguousAndCountedApart(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CANDIDATE_SOURCES);
    List<Edge> calls =
        from(run, PACKAGE + "Callers.twoLibraryParents(com.acme.shop.AuditedStore,com.acme.shop.Owner)").stream()
            .filter(e -> e.edge() == EdgeKind.INVOCATION)
            .toList();
    assertTrue(calls.isEmpty(), () -> "an ambiguous call was attributed: " + calls);
    assertEquals(1, run.ambiguousAncestorCalls());
  }

  /** Spoon sees what {@code ArrayList} declares, and {@code audit} is not among it: one candidate left. */
  @Test
  void aLibraryTypeWhoseMembersAreVisibleAnswersOnlyForWhatItDeclares(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CANDIDATE_SOURCES);
    single(
        run,
        PACKAGE + "Callers.aVisibleJdkTypeLacksTheName(com.acme.shop.Ledger)",
        "java:com.nonexistent.audit/Audited",
        "audit");
  }

  /** No library type could answer, so there is no one to charge it to — and it is no ambiguity either. */
  @Test
  void aClosureOfVisibleTypesOnlyLeavesTheCallDroppedAsBefore(@TempDir Path root) throws IOException {
    Extraction run = extract(root, CANDIDATE_SOURCES);
    assertTrue(
        from(run, PACKAGE + "Callers.onlyAVisibleJdkType(com.acme.shop.Plain)").stream()
            .noneMatch(e -> e.edge() == EdgeKind.INVOCATION),
        () -> "attributed: " + from(run, PACKAGE + "Callers.onlyAVisibleJdkType(com.acme.shop.Plain)"));
    assertEquals(1, run.ambiguousAncestorCalls(), "only twoLibraryParents is ambiguous");
    assertEquals(1, run.ancestorAttributedCalls(), "only aVisibleJdkTypeLacksTheName is attributed");
  }

  // -------------------------------------------------------------- fixtures

  record Extraction(
      List<Edge> edges, int droppedUnidentifiedTargets, int ancestorAttributedCalls, int ambiguousAncestorCalls) {}

  static Extraction extract(Path root) throws IOException {
    return extract(root, SOURCES);
  }

  static Extraction extract(Path root, Map<String, String> sources) throws IOException {
    for (Map.Entry<String, String> source : sources.entrySet()) {
      Path file = root.resolve(source.getKey());
      Files.createDirectories(file.getParent());
      Files.writeString(file, source.getValue());
    }
    Launcher launcher = new Launcher();
    launcher.getEnvironment().setNoClasspath(true);
    launcher.getEnvironment().setComplianceLevel(17);
    launcher.getEnvironment().setCommentEnabled(true);
    launcher.addInputResource(root.toString());
    CtModel model = launcher.buildModel();
    Anchors anchors = new Anchors(root);
    EdgeExtractor extractor = new EdgeExtractor(CorpusWhitelist.build(model, anchors), anchors);
    List<Edge> edges = extractor.extract(model);
    return new Extraction(
        edges,
        extractor.droppedUnidentifiedTargets(),
        extractor.ancestorAttributedCalls(),
        extractor.ambiguousAncestorCalls());
  }

  static List<Edge> from(Extraction run, String from) {
    return run.edges().stream().filter(e -> e.from().equals(from)).toList();
  }

  /** The one edge {@code from} → {@code to} naming {@code member}. */
  static Edge single(Extraction run, String from, String to, String member) {
    List<Edge> matches =
        run.edges().stream()
            .filter(e -> e.from().equals(from) && e.to().equals(to) && member.equals(e.member()))
            .toList();
    if (matches.size() != 1) {
      throw new AssertionError(
          "expected one edge " + from + " -> " + to + " naming " + member + ", got " + matches.size()
              + "; edges from it:\n"
              + String.join("\n", from(run, from).stream().map(AncestorAttributedCallTest::render).toList())
              + "\n(dropped unidentified targets: " + run.droppedUnidentifiedTargets() + ")");
    }
    return matches.get(0);
  }

  static String render(Edge e) {
    return e.edge() + " " + e.from() + " -> " + e.to() + " member=" + e.member() + " [" + e.provenance().json() + "]";
  }

  private static int lineOf(String file, String text) {
    List<String> lines = List.of(SOURCES.get(file).split("\n", -1));
    for (int i = 0; i < lines.size(); i++) {
      if (lines.get(i).equals(text)) {
        return i + 1;
      }
    }
    throw new AssertionError("no line [" + text + "] in " + file);
  }
}
