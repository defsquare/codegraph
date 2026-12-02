import { Script } from "node:vm";
import { describe, expect, it } from "vitest";
import { BEHAVIOUR_KIND, PAGE_SCRIPT, renderPage, type BehaviourDocument } from "../src/index.js";

/**
 * THE PAGE IS ONE FILE: the document inlined as data, a script, a style, and
 * nothing fetched. What is checked here is what a file handed to someone must
 * hold: it carries its own data unchanged, nothing a string of the code can
 * write closes the data block, it asks the network for nothing, and the same
 * document gives the same bytes.
 */

const DOCUMENT: BehaviourDocument = {
  kind: BEHAVIOUR_KIND,
  corpus: { name: "toy", producer: "codegraph-toy 0.0.0", excluded: ["file:*.test.ts"] },
  entries: [
    {
      id: "ts:app.ts/routes.$1",
      label: "POST /orders/:id/complete",
      verb: "POST",
      route: "/orders/:id/complete",
      group: "http endpoint",
      stimulus: "inbound request",
      rule: "inbound.hono.routes",
      at: { file: "app.ts", line: 10, endLine: 14 },
      rules: [{ rule: 0, where: "request" }],
      exits: [{ system: "database", effects: ["read"], operations: 1, members: ["Db.prepare"] }],
      reach: 2,
      structures: ["ts:order.ts/Order"],
    },
  ],
  operations: {
    "ts:app.ts/routes.$1": {
      id: "ts:app.ts/routes.$1",
      name: "POST /orders/:id/complete",
      kind: "arrowFunction",
      group: "app",
      at: { file: "app.ts", line: 10, endLine: 14 },
      parameters: [{ name: "c" }],
      steps: [{ t: "call", operation: "ts:order.ts/Order.complete", at: { file: "app.ts", line: 12 } }],
      elided: 0,
    },
    "ts:order.ts/Order.complete": {
      id: "ts:order.ts/Order.complete",
      name: "complete",
      owner: "Order",
      kind: "method",
      group: "domain",
      cyclomatic: 2,
      at: { file: "order.ts", line: 30, endLine: 36 },
      parameters: [],
      steps: [
        { t: "raise", rule: 0, at: { file: "order.ts", line: 32 } },
        { t: "exit", system: "database", effects: ["read"], members: ["Db.prepare"], sites: 1, at: { file: "order.ts", line: 34 } },
      ],
      elided: 0,
    },
  },
  rules: [
    {
      id: 0,
      operation: "ts:order.ts/Order.complete",
      error: "PreconditionViolation",
      code: "ORDER_ALREADY_COMPLETED",
      message: "Order is already completed",
      arguments: ["ORDER_ALREADY_COMPLETED", "Order is already completed"],
      under: [{ k: "if", branch: "then", source: "this.state === 'done'", line: 31 }],
      at: { file: "order.ts", line: 32 },
      group: "domain",
      entries: 1,
    },
  ],
  structures: {
    "ts:order.ts/Order": { id: "ts:order.ts/Order", name: "Order", kind: "class", at: { file: "order.ts", line: 5, endLine: 40 }, fields: [{ name: "state", type: "OrderState" }] },
  },
  unreached: [{ file: "legacy.ts", line: 3 }],
};

/** The JSON a page carries, read back as a browser would: the text of its data block. */
function carried(html: string): unknown {
  const match = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/u.exec(html);
  if (match === null) throw new Error("no data block");
  return JSON.parse(match[1]!);
}

describe("the behaviour page", () => {
  it("is one HTML document that carries the behaviour document unchanged", () => {
    const html = renderPage(DOCUMENT);
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(carried(html)).toEqual(DOCUMENT);
  });

  it("is titled after the corpus", () => {
    expect(renderPage(DOCUMENT)).toContain("<title>Behaviour — toy</title>");
    expect(renderPage({ ...DOCUMENT, corpus: { ...DOCUMENT.corpus, name: "a<b>&c" } })).toContain("<title>Behaviour — a&lt;b&gt;&amp;c</title>");
  });

  it("keeps a string of the code from closing the data block or opening a comment", () => {
    const written = ["</script><script>alert(1)</script>", "<!-- x", String.fromCharCode(0x2028)];
    const hostile: BehaviourDocument = { ...DOCUMENT, rules: DOCUMENT.rules.map((rule) => ({ ...rule, arguments: written })) };
    const html = renderPage(hostile);
    expect(html.match(/<script/gu)?.length).toBe(2); // the data block and the page's script, no third
    expect(html).not.toContain("<!--");
    expect(carried(html)).toEqual(hostile);
  });

  it("fetches nothing: no address, no source, no link, no import", () => {
    const html = renderPage(DOCUMENT);
    const outside = html.replace(/<script id="data"[\s\S]*?<\/script>/u, "");
    expect(outside).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/u);
    expect(outside).not.toMatch(/<link\b|<img\b|<iframe\b|\ssrc=|@import|url\((?!#)|fetch\(|XMLHttpRequest|import\(/u);
  });

  it("gives the same bytes for the same document", () => {
    expect(renderPage(DOCUMENT)).toBe(renderPage(structuredClone(DOCUMENT)));
  });

  it("holds a script the engine parses, written so the source holds it verbatim", () => {
    expect(() => new Script(PAGE_SCRIPT)).not.toThrow();
    expect(renderPage(DOCUMENT)).toContain(PAGE_SCRIPT);
    // The script reads the data block and nothing else of the page's making.
    expect(PAGE_SCRIPT).toContain('document.getElementById("data")');
    expect(PAGE_SCRIPT).not.toContain("</script");
  });

  it("names the three views and tells a fact from a candidate in its legend", () => {
    const html = renderPage(DOCUMENT);
    for (const view of ["Entries", "Rules", "Structures"]) expect(html).toContain(`>${view}</button>`);
    expect(PAGE_SCRIPT).toContain("candidate");
  });
});
