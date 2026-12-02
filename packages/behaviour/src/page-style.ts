/**
 * The page's style. Square, ruled, dense: structure comes from rules, not
 * boxes; ink carries the text, one accent marks the current place and a
 * refusal. System fonts only: the page fetches nothing.
 */
export const PAGE_STYLE = String.raw`
:root {
  --ink: #111820; --ink-2: #4A555F; --ink-3: #6B757E; --ink-4: #8A939B;
  --rule: #D8DCDF; --rule-2: #E9ECEE; --fill: #F4F5F6; --paper: #FFFFFF;
  --accent: #F65E5E; --accent-tint: #FEEDED; --accent-text: #B53A3A;
  --success: #2B7549; --success-tint: #E8F3EC; --warning: #9A6200; --warning-tint: #FBF1DE;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html, body { height: 100%; }
body { margin: 0; font: 14px/1.45 system-ui, "Helvetica Neue", Arial, sans-serif; color: var(--ink); background: var(--paper); font-variant-numeric: tabular-nums; }
button, input { font: inherit; color: inherit; }
.app { display: grid; grid-template-columns: 340px minmax(0, 1fr); height: 100vh; }
.side { border-right: 2px solid var(--ink); display: flex; flex-direction: column; min-height: 0; }
.side-head { padding: 16px 16px 12px; border-bottom: 1px solid var(--ink); }
.brand { font-weight: 700; font-size: 16px; }
.brand small { display: block; font-weight: 400; color: var(--ink-3); font-size: 12px; margin-top: 2px; overflow-wrap: anywhere; }
.seg { display: flex; margin-top: 12px; border: 1px solid var(--ink); }
.seg button { flex: 1; background: var(--paper); border: 0; border-right: 1px solid var(--ink); padding: 6px 4px; cursor: pointer; }
.seg button:last-child { border-right: 0; }
.seg button[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
.search { width: 100%; margin-top: 8px; height: 34px; border: 1px solid var(--ink-4); padding: 0 8px; background: var(--paper); }
.search:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.list { overflow: auto; flex: 1; min-height: 0; }
.group { padding: 10px 16px 4px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-3); border-top: 1px solid var(--ink); display: flex; justify-content: space-between; position: sticky; top: 0; background: var(--paper); }
.group:first-child { border-top: 0; }
.item { display: grid; grid-template-columns: 52px minmax(0, 1fr) auto; gap: 8px; align-items: baseline; width: 100%; text-align: left; background: none; border: 0; border-top: 1px solid var(--rule-2); padding: 6px 16px 6px 13px; border-left: 3px solid transparent; cursor: pointer; }
.item:hover { background: var(--fill); }
.item[aria-current="true"] { background: var(--fill); border-left-color: var(--accent); }
.item .path { overflow-wrap: anywhere; font-family: var(--mono); font-size: 12.5px; }
.item .n { color: var(--ink-3); font-size: 12px; }
.verb { font-family: var(--mono); font-size: 11.5px; font-weight: 600; color: var(--ink-2); }
.main { overflow: auto; min-height: 0; }
.page { padding: 28px 40px 80px; max-width: 1180px; }
.eyebrow { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--ink-3); }
h1 { font-size: 24px; line-height: 1.2; margin: 4px 0 6px; font-weight: 700; overflow-wrap: anywhere; }
h1 .verb { font-size: 15px; margin-right: 10px; }
h1 .mono { font-weight: 600; font-size: 20px; }
.mono { font-family: var(--mono); font-size: 12.5px; }
.where { color: var(--ink-3); font-family: var(--mono); font-size: 12px; }
.lede { font-size: 15px; color: var(--ink-2); max-width: 78ch; margin: 10px 0 0; }
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 2px solid var(--ink); border-bottom: 1px solid var(--rule); margin-top: 20px; }
.stat { padding: 10px 12px 12px 0; }
.stat b { display: block; font-size: 22px; font-weight: 600; overflow-wrap: anywhere; }
.stat span { color: var(--ink-3); font-size: 12px; }
section { margin-top: 32px; }
.sec-head { border-top: 2px solid var(--ink); padding-top: 8px; display: flex; justify-content: space-between; align-items: baseline; gap: 16px; flex-wrap: wrap; }
h2 { font-size: 17px; margin: 0; font-weight: 600; }
.sec-note { color: var(--ink-3); font-size: 13px; }
.sec-body { margin-top: 10px; }
table { border-collapse: collapse; width: 100%; }
th { text-align: left; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--ink-3); border-bottom: 1px solid var(--ink); padding: 6px 10px 6px 0; }
td { border-bottom: 1px solid var(--rule-2); padding: 7px 10px 7px 0; vertical-align: top; }
.tbl-wrap { overflow-x: auto; }
.code { font-family: var(--mono); font-size: 12.5px; font-weight: 600; }
.badge { display: inline-block; font-size: 11.5px; padding: 1px 6px; border: 1px solid var(--rule); color: var(--ink-2); white-space: nowrap; }
.badge.accent { background: var(--accent-tint); border-color: var(--accent-tint); color: var(--accent-text); }
.badge.warn { background: var(--warning-tint); border-color: var(--warning-tint); color: var(--warning); }
.tree { font-size: 13.5px; }
.tree ul { list-style: none; margin: 0; padding-left: 18px; border-left: 1px solid var(--rule); }
.tree > ul { padding-left: 0; border-left: 0; }
.step { display: flex; gap: 8px; align-items: baseline; padding: 3px 0; border-bottom: 1px solid var(--rule-2); flex-wrap: wrap; }
.step .tog { width: 18px; height: 18px; border: 1px solid var(--ink-4); background: var(--paper); cursor: pointer; padding: 0; line-height: 15px; font-size: 13px; flex: none; }
.step .tog[disabled] { border-color: transparent; cursor: default; }
.step .name { font-family: var(--mono); font-size: 12.5px; }
.step .name b { font-weight: 600; }
.step .when { color: var(--ink-2); font-family: var(--mono); font-size: 12px; }
.step .at { margin-left: auto; color: var(--ink-4); font-family: var(--mono); font-size: 11.5px; white-space: nowrap; }
.step.raise .name { color: var(--accent-text); }
.step.exit .name { color: var(--success); }
.layer { font-size: 11px; color: var(--ink-3); text-transform: uppercase; letter-spacing: 0.05em; }
.controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.btn { height: 30px; padding: 0 10px; border: 1px solid var(--ink); background: var(--paper); cursor: pointer; }
.btn:hover { background: var(--fill); }
.btn[aria-pressed="true"] { background: var(--ink); color: var(--paper); }
.seq-wrap { overflow: auto; border: 1px solid var(--rule); max-height: 640px; }
details.fold { border-bottom: 1px solid var(--rule-2); }
details.fold summary { cursor: pointer; padding: 6px 0; display: flex; gap: 10px; align-items: baseline; list-style: none; }
details.fold summary::-webkit-details-marker { display: none; }
details.fold summary::before { content: "+"; width: 14px; font-family: var(--mono); color: var(--ink-3); }
details.fold[open] summary::before { content: "\2212"; }
details.fold .body { padding: 0 0 10px 24px; }
pre { margin: 0; font-family: var(--mono); font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; background: var(--fill); padding: 10px 12px; }
.legend { margin-top: 40px; border-top: 1px solid var(--ink); padding-top: 10px; color: var(--ink-3); font-size: 13px; max-width: 86ch; }
.empty { color: var(--ink-3); padding: 8px 0; }
.link { background: none; border: 0; padding: 0; cursor: pointer; text-decoration: underline; text-decoration-color: var(--ink-4); text-underline-offset: 2px; text-align: left; }
.cols { columns: 2; }
@media (max-width: 900px) {
  .app { grid-template-columns: 1fr; height: auto; }
  .side { border-right: 0; border-bottom: 2px solid var(--ink); max-height: 46vh; }
  .page { padding: 20px 16px 60px; }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cols { columns: 1; }
}
`;
