import { describe, expect, it } from "vitest";
import { nodeText } from "../src/model/marks.js";

/**
 * What a node reads as wherever it is printed by itself. A signature that
 * spells its name (Java, C#, Ruby, Python, Elixir) is the text; one that
 * starts at the parameter list (TypeScript) needs the node's name before it.
 */
describe("nodeText", () => {
  it("is the name of a node with no signature", () => {
    expect(nodeText({ name: "Session" })).toBe("Session");
  });

  it("is the signature where the signature spells the name", () => {
    expect(nodeText({ name: "bill", signature: "bill(com.acme.order.Order)" })).toBe("bill(com.acme.order.Order)");
    expect(nodeText({ name: "included", signature: "self.included(base)" })).toBe("self.included(base)");
    expect(nodeText({ name: "start", signature: "start/2" })).toBe("start/2");
  });

  it("puts the name before a signature that starts at the parameter list", () => {
    expect(nodeText({ name: "enrollLearner", signature: "(learnerSlug: Slug, enrolledAt: Date): Session" })).toBe(
      "enrollLearner(learnerSlug: Slug, enrolledAt: Date): Session",
    );
  });

  it("leaves a nameless invocable its signature alone", () => {
    // The artifact names a nameless node after its signature: nothing to add.
    expect(nodeText({ name: "(e: Enrollment): boolean", signature: "(e: Enrollment): boolean" })).toBe(
      "(e: Enrollment): boolean",
    );
  });
});
