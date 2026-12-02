import type { BehaviourDocument } from "./model.js";
import { PAGE_SCRIPT } from "./page-script.js";
import { PAGE_STYLE } from "./page-style.js";

/**
 * The behaviour document as ONE self-contained HTML file: the document inlined
 * as JSON, a style, a script, and nothing fetched — no font, no library, no
 * address. It is a file to hand over, so it must open the same anywhere.
 *
 * Pure: text in, text out. The same document gives the same bytes.
 */
export function renderPage(document: BehaviourDocument): string {
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Behaviour — ${escapeText(document.corpus.name)}</title>`,
    `<style>${PAGE_STYLE}</style>`,
    "</head>",
    "<body>",
    PAGE_BODY,
    `<script id="data" type="application/json">${inlineJson(document)}</script>`,
    `<script>${PAGE_SCRIPT}</script>`,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

const PAGE_BODY = [
  '<div class="app">',
  '  <aside class="side">',
  '    <div class="side-head">',
  '      <div class="brand">Behaviour<small id="corpus"></small></div>',
  '      <div class="seg" role="group" aria-label="View">',
  '        <button data-view="entries" aria-pressed="true">Entries</button>',
  '        <button data-view="rules" aria-pressed="false">Rules</button>',
  '        <button data-view="structures" aria-pressed="false">Structures</button>',
  "      </div>",
  '      <input class="search" id="q" type="search" placeholder="Filter: route, name, error code" aria-label="Filter">',
  "    </div>",
  '    <nav class="list" id="list" aria-label="List"></nav>',
  "  </aside>",
  '  <main class="main"><div class="page" id="page"></div></main>',
  "</div>",
].join("\n");

function escapeText(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

/**
 * JSON that an HTML parser reads as one data block whatever the code wrote in
 * its strings: with no `<` left, nothing can close the block or open a
 * comment. The line separators are escaped so the block is also valid where a
 * tool reads it as script text.
 */
function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</gu, "\\u003c")
    .split(String.fromCharCode(0x2028))
    .join("\\u2028")
    .split(String.fromCharCode(0x2029))
    .join("\\u2029");
}
