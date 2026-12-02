/**
 * The page's script: plain ECMAScript the browser runs as written, kept in a
 * raw template so the source file holds it verbatim. It therefore contains no
 * backtick and no dollar-brace (page.test.ts parses it). It reads the data
 * block, builds every node with `createElement` and `textContent` — never
 * from markup, since every string it shows was written in someone's code —
 * and keeps the view in the address's fragment.
 */
export const PAGE_SCRIPT = String.raw`
"use strict";
(function () {
  var D = JSON.parse(document.getElementById("data").textContent);
  var NS = "http://www.w3.org/2000/svg";
  var state = { view: "entries", q: "", sel: null, depth: 3 };
  var entryById = new Map(D.entries.map(function (e) { return [e.id, e]; }));

  function $(selector) { return document.querySelector(selector); }
  function h(tag, attrs) {
    var e = document.createElement(tag), key, i, kid;
    for (key in attrs || {}) {
      var v = attrs[key];
      if (v == null || v === false) continue;
      if (key === "class") e.className = v;
      else if (key.slice(0, 2) === "on") e.addEventListener(key.slice(2), v);
      else e.setAttribute(key, v);
    }
    for (i = 2; i < arguments.length; i++) append(e, arguments[i]);
    return e;
    function append(parent, child) {
      if (child == null || child === false) return;
      if (Array.isArray(child)) { for (kid = 0; kid < child.length; kid++) append(parent, child[kid]); return; }
      parent.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
  }
  function place(at) { return at.file + ":" + at.line; }
  function span(at) { return at.file + ":" + at.line + (at.endLine && at.endLine !== at.line ? "–" + at.endLine : ""); }
  function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }
  function opName(id) {
    var o = D.operations[id];
    if (!o) return decodeURIComponent(id.split("/").pop());
    return (o.owner ? o.owner + "." : "") + o.name;
  }
  function ruleLabel(r) { return r.code || r.error; }
  function onRequest(e) { return e.rules.filter(function (x) { return x.where === "request"; }); }

  // A construct a site is written under, as words. The test's text is the code's own.
  function conditionText(c) {
    var s = c.source || "";
    switch (c.k) {
      case "if": case "conditional": return c.branch === "else" ? "not (" + s + ")" : s;
      case "and": return s;
      case "or": return "not (" + s + ")";
      case "nullish": return s + " is absent";
      case "switch": return s + " is " + (c.case || "none of the cases");
      case "forOf": case "forIn": return "for each of " + s;
      case "for": case "while": case "doWhile": return "while " + (s || "looping");
      case "catch": return "catching " + (s || "an error");
      case "try": case "finally": return "";
      default: return s;
    }
  }
  function whenText(under) {
    return (under || []).map(conditionText).filter(function (t) { return t !== ""; }).join("  and  ");
  }

  // ---- the list --------------------------------------------------------------
  function matches(text) { return state.q === "" || text.toLowerCase().indexOf(state.q.toLowerCase()) >= 0; }
  function grouped(items, keyOf) {
    var groups = new Map();
    items.forEach(function (item) { var k = keyOf(item); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(item); });
    return Array.from(groups.entries()).sort(function (a, b) { return b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1); });
  }
  function item(view, id, verb, text, count, title) {
    return h("button", { class: "item", "aria-current": state.sel === id ? "true" : null, onclick: function () { select(view, id); } },
      h("span", { class: "verb" }, verb), h("span", { class: "path" }, text), h("span", { class: "n", title: title }, String(count)));
  }
  function renderList() {
    var list = $("#list"); list.replaceChildren();
    if (state.view === "entries") {
      var entries = D.entries.filter(function (e) {
        return matches(e.label + " " + (e.route || "") + " " + e.group + " " + e.rules.map(function (x) { return ruleLabel(D.rules[x.rule]); }).join(" "));
      });
      grouped(entries, function (e) { return e.group; }).forEach(function (g) {
        list.append(h("div", { class: "group" }, g[0], h("span", {}, String(g[1].length))));
        g[1].forEach(function (e) { list.append(item("entries", e.id, e.verb || "", e.route || e.label, onRequest(e).length, "rules on the request path")); });
      });
    } else if (state.view === "rules") {
      var rules = D.rules.filter(function (r) { return matches(ruleLabel(r) + " " + r.error + " " + whenText(r.under) + " " + r.at.file); });
      grouped(rules, function (r) { return r.group; }).forEach(function (g) {
        list.append(h("div", { class: "group" }, g[0], h("span", {}, String(g[1].length))));
        g[1].slice().sort(function (a, b) { return ruleLabel(a) < ruleLabel(b) ? -1 : ruleLabel(a) > ruleLabel(b) ? 1 : a.id - b.id; })
          .forEach(function (r) { list.append(item("rules", r.id, "!", ruleLabel(r), r.entries, "entries that reach it")); });
      });
    } else {
      var structures = Object.keys(D.structures).map(function (id) { return D.structures[id]; }).filter(function (s) { return matches(s.name + " " + s.at.file); });
      grouped(structures, function (s) { return s.at.file.split("/").slice(0, -1).join("/") || "."; }).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; }).forEach(function (g) {
        list.append(h("div", { class: "group" }, g[0], h("span", {}, String(g[1].length))));
        g[1].slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; })
          .forEach(function (s) { list.append(item("structures", s.id, s.kind.slice(0, 5), s.name, s.fields.length, "fields")); });
      });
    }
    if (!list.children.length) list.append(h("div", { class: "empty", style: "padding:16px" }, "Nothing matches this filter."));
  }
  function setView(view) {
    state.view = view;
    document.querySelectorAll(".seg button").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.view === view)); });
  }
  function select(view, id) {
    setView(view); state.sel = id;
    history.replaceState(null, "", "#" + encodeURIComponent(view + "|" + id));
    renderList(); renderPage(); $(".main").scrollTop = 0;
  }

  // ---- the flow, as a tree ---------------------------------------------------
  function stepNode(s, seen, depth) {
    if (s.t === "raise") {
      var r = D.rules[s.rule], when = whenText(r.under);
      return h("li", {}, h("div", { class: "step raise" }, h("button", { class: "tog", disabled: "" }),
        h("span", { class: "name" }, "raise ", h("b", {}, ruleLabel(r))), when ? h("span", { class: "when" }, "when " + when) : null,
        h("span", { class: "at" }, place(s.at))));
    }
    if (s.t === "exit") {
      return h("li", {}, h("div", { class: "step exit" }, h("button", { class: "tog", disabled: "" }),
        h("span", { class: "name" }, "→ ", h("b", {}, s.system), " ", s.effects.join(" + ") || "call"),
        h("span", { class: "when" }, s.members.join(", ")), h("span", { class: "at" }, plural(s.sites, "site") + " · " + place(s.at))));
    }
    var o = D.operations[s.operation], li = h("li", {}), again = seen.has(s.operation);
    var can = !!o && o.steps.length > 0 && !again, when2 = whenText(s.under);
    var tog = h("button", { class: "tog", disabled: can ? null : "", "aria-expanded": "false", "aria-label": "open " + opName(s.operation) }, can ? "+" : "");
    li.append(h("div", { class: "step" }, tog, h("span", { class: "name" }, h("b", {}, opName(s.operation))),
      o ? h("span", { class: "layer" }, o.group) : null,
      s.via ? h("span", { class: "badge warn", title: "The site calls " + opName(s.via) + ". This implementation is a candidate the dispatch walk chose, not a fact." }, "candidate · via " + opName(s.via)) : null,
      s.inferred ? h("span", { class: "badge warn", title: "The extractor inferred this call: the source does not write it as such." }, "candidate · inferred") : null,
      when2 ? h("span", { class: "when" }, "when " + when2) : null,
      o && o.cyclomatic > 1 ? h("span", { class: "badge", title: "cyclomatic complexity: the body branches" }, "branches " + o.cyclomatic) : null,
      again ? h("span", { class: "badge" }, "shown above") : null, h("span", { class: "at" }, place(s.at))));
    if (can) {
      var open = false, ul = null;
      var toggle = function () {
        open = !open; tog.textContent = open ? "−" : "+"; tog.setAttribute("aria-expanded", String(open));
        if (open && !ul) { var inner = new Set(seen); inner.add(s.operation); ul = h("ul", {}, o.steps.map(function (x) { return stepNode(x, inner, depth + 1); })); li.append(ul); }
        if (ul) ul.hidden = !open;
      };
      tog.addEventListener("click", toggle);
      if (depth < state.depth) toggle();
    }
    return li;
  }

  // ---- the flow, as a sequence -----------------------------------------------
  function sequence(entry) {
    var parts = [], index = new Map(), messages = [];
    function part(name, kind) { if (!index.has(name)) { index.set(name, parts.length); parts.push({ name: name, kind: kind }); } return index.get(name); }
    function ownerOf(id) {
      var o = D.operations[id]; if (!o) return "?";
      if (id === entry.id) return "entry";
      return o.owner || o.at.file.split("/").pop().replace(/\.[A-Za-z0-9]+$/, "");
    }
    var caller = part("caller", "actor"), root = part(ownerOf(entry.id), "operation");
    messages.push({ from: caller, to: root, label: entry.label, kind: "call" });
    var seen = new Set([entry.id]);
    (function walk(id, depth) {
      var me = part(ownerOf(id), "operation"), o = D.operations[id]; if (!o) return;
      o.steps.forEach(function (s) {
        if (s.t === "raise") { var r = D.rules[s.rule]; messages.push({ from: me, to: me, label: "✕ " + ruleLabel(r), kind: "raise", sub: whenText(r.under) }); return; }
        if (s.t === "exit") { messages.push({ from: me, to: part(s.system, "system"), label: (s.effects.join("+") || "call") + " " + s.members.slice(0, 3).join(", "), kind: "exit" }); return; }
        var c = D.operations[s.operation]; if (!c) return;
        messages.push({ from: me, to: part(ownerOf(s.operation), "operation"), label: c.name + "()", kind: s.via || s.inferred ? "candidate" : "call" });
        if (depth < state.depth && !seen.has(s.operation)) { seen.add(s.operation); walk(s.operation, depth + 1); }
      });
    })(entry.id, 1);
    var W = 150, top = 46, rowH = 26, width = Math.max(parts.length * W + 40, 400), height = top + messages.length * rowH + 30;
    function x(i) { return 20 + i * W + W / 2; }
    var svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", width); svg.setAttribute("height", height); svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Sequence of calls behind " + entry.label);
    function el(tag, attrs, text, tip) {
      var e = document.createElementNS(NS, tag), k;
      for (k in attrs) e.setAttribute(k, attrs[k]);
      if (text != null) e.textContent = text;
      if (tip) { var t = document.createElementNS(NS, "title"); t.textContent = tip; e.append(t); }
      svg.append(e); return e;
    }
    function marker(id, fill) {
      var m = document.createElementNS(NS, "marker"), p = document.createElementNS(NS, "path");
      m.setAttribute("id", id); m.setAttribute("viewBox", "0 0 8 8"); m.setAttribute("refX", "7"); m.setAttribute("refY", "4");
      m.setAttribute("markerWidth", "7"); m.setAttribute("markerHeight", "7"); m.setAttribute("orient", "auto");
      p.setAttribute("d", "M0 0L8 4L0 8z"); p.setAttribute("fill", fill); m.append(p); return m;
    }
    var defs = el("defs", {}); defs.append(marker("arr", "#111820"), marker("arrg", "#2B7549"));
    parts.forEach(function (p, i) {
      el("line", { x1: x(i), y1: top - 12, x2: x(i), y2: height - 10, stroke: "#D8DCDF", "stroke-width": 1 });
      el("rect", { x: x(i) - 66, y: 6, width: 132, height: 24, fill: p.kind === "system" ? "#E8F3EC" : p.kind === "actor" ? "#F4F5F6" : "#fff", stroke: "#111820", "stroke-width": 1 });
      el("text", { x: x(i), y: 22, "text-anchor": "middle", "font-size": 12, "font-weight": 600, fill: "#111820" }, p.name.length > 19 ? p.name.slice(0, 18) + "…" : p.name, p.name);
    });
    messages.forEach(function (m, i) {
      var y = top + i * rowH + 12, a = x(m.from), b = x(m.to);
      if (m.kind === "raise") {
        el("rect", { x: a + 4, y: y - 13, width: Math.min(280, 30 + m.label.length * 7), height: 18, fill: "#FEEDED" });
        el("text", { x: a + 10, y: y, "font-size": 11.5, "font-weight": 600, fill: "#B53A3A" }, m.label, m.sub ? "when " + m.sub : null);
        return;
      }
      var colour = m.kind === "exit" ? "#2B7549" : "#111820", head = m.kind === "exit" ? "url(#arrg)" : "url(#arr)";
      if (a === b) {
        el("path", { d: "M" + a + " " + (y - 6) + "h28v10h-24", fill: "none", stroke: colour, "stroke-width": 1, "marker-end": head });
        el("text", { x: a + 34, y: y + 2, "font-size": 11.5, fill: colour }, m.label);
        return;
      }
      el("line", { x1: a, y1: y, x2: b + (b > a ? -2 : 2), y2: y, stroke: colour, "stroke-width": 1, "stroke-dasharray": m.kind === "candidate" ? "4 3" : "", "marker-end": head });
      el("text", { x: Math.min(a, b) + 6, y: y - 4, "font-size": 11.5, fill: colour }, m.label.length > 40 ? m.label.slice(0, 39) + "…" : m.label, m.label);
    });
    return { svg: svg, parts: parts.length, messages: messages.length };
  }

  // ---- pages -----------------------------------------------------------------
  function section(title, note) {
    var body = h("div", { class: "sec-body" }), i;
    for (i = 2; i < arguments.length; i++) if (arguments[i]) body.append(arguments[i]);
    return h("section", {}, h("div", { class: "sec-head" }, h("h2", {}, title), note ? (note.nodeType ? note : h("span", { class: "sec-note" }, note)) : null), body);
  }
  function rulesTable(rows, last) {
    if (!rows.length) return h("div", { class: "empty" }, "None.");
    return h("div", { class: "tbl-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, h("th", {}, "Refused with"), h("th", {}, "When"), h("th", {}, "In"), h("th", {}, last))),
      h("tbody", {}, rows.map(function (row) {
        var r = row.r, when = whenText(r.under);
        return h("tr", {},
          h("td", {}, h("button", { class: "link code", onclick: function () { select("rules", r.id); } }, ruleLabel(r)), r.message ? h("div", { class: "sec-note" }, r.message) : null),
          h("td", {}, when ? h("span", { class: "mono" }, when) : h("span", { class: "sec-note" }, "written under no condition")),
          h("td", {}, h("div", { class: "mono" }, opName(r.operation)), h("div", { class: "where" }, place(r.at))),
          h("td", {}, row.cell));
      }))));
  }
  function whereBadge(where) { return h("span", { class: "badge" + (where === "request" ? " accent" : "") }, where === "request" ? "on the request path" : "on stored data"); }
  function structureCard(id, open) {
    var s = D.structures[id]; if (!s) return null;
    return h("details", { class: "fold", open: open ? "" : null },
      h("summary", {}, h("b", { class: "mono" }, s.name), h("span", { class: "layer" }, s.kind), h("span", { class: "where" }, place(s.at))),
      h("div", { class: "body" }, s.comment ? h("p", { class: "sec-note", style: "margin:0 0 8px" }, s.comment) : null,
        s.fields.length ? h("table", {}, h("tbody", {}, s.fields.map(function (f) {
          return h("tr", {}, h("td", { class: "mono", style: "width:38%" }, f.name), h("td", { class: "mono" }, f.type || "?"));
        }))) : h("div", { class: "empty" }, "The model holds no field for it.")));
  }
  // Beside a verb: the declared name, else the route, else the label (a registration's label repeats its verb).
  function entryLink(e) { return h("button", { class: "link mono", onclick: function () { select("entries", e.id); } }, (e.declared && e.declared.name) || e.route || e.label); }
  function legend() {
    return h("div", { class: "legend" }, h("b", {}, "How to read this. "),
      "Calls, raise sites, crossings and structures are facts of the code graph, each with its file and line; a condition is the written test the site stands under. A step marked ",
      h("span", { class: "badge warn" }, "candidate"), " went through a declaration to an implementation the dispatch walk chose: it may not be the one that runs. ",
      "A rule ", h("span", { class: "badge accent" }, "on the request path"), " can be triggered by what the caller sends; one ", h("span", { class: "badge" }, "on stored data"),
      " is reached only below an operation that itself crosses to a storage system." + (D.corpus.excluded.length ? " Left out of every walk: " + D.corpus.excluded.join(", ") + "." : ""));
  }
  function renderEntry(e) {
    var o = D.operations[e.id], request = onRequest(e), stored = e.rules.filter(function (x) { return x.where !== "request"; });
    var rows = function (list) { return list.map(function (x) { return { r: D.rules[x.rule], cell: whereBadge(x.where) }; }); };
    var depths = [1, 2, 3, 5, 99].map(function (d) {
      return h("button", { class: "btn", "aria-pressed": String(state.depth === d), onclick: function () { state.depth = d; renderPage(); } }, d === 99 ? "all" : String(d));
    });
    var seq = sequence(e), description = (e.declared && (e.declared.description || e.declared.title)) || e.comment;
    var declared = e.declared ? Object.keys(e.declared).filter(function (k) { return k !== "description"; }) : [];
    $("#page").replaceChildren(
      h("div", { class: "eyebrow" }, e.group + " · " + e.stimulus),
      h("h1", {}, e.verb ? h("span", { class: "verb" }, e.verb) : null, h("span", { class: "mono" }, e.route || e.label)),
      h("div", { class: "where" }, span(e.at) + " · " + e.rule),
      description ? h("p", { class: "lede" }, description) : h("p", { class: "lede", style: "color:var(--ink-3)" }, "The code writes no description of this entry point."),
      h("div", { class: "stats" },
        h("div", { class: "stat" }, h("b", {}, String(request.length)), h("span", {}, "rules on the request path")),
        h("div", { class: "stat" }, h("b", {}, String(e.reach)), h("span", {}, "operations within reach")),
        h("div", { class: "stat" }, h("b", {}, e.exits.map(function (x) { return x.system; }).join(", ") || "none"), h("span", {}, "systems reached")),
        h("div", { class: "stat" }, h("b", {}, String(e.structures.length)), h("span", {}, "structures named"))),
      section("Rules", plural(request.length, "rule") + " can refuse this request · " + stored.length + " more guard what storage returned",
        rulesTable(rows(request), "Reached"),
        stored.length ? h("details", { class: "fold" }, h("summary", {}, h("span", {}, plural(stored.length, "rule") + " on stored data"),
          h("span", { class: "sec-note" }, "not triggered by what the caller sends")), h("div", { class: "body" }, rulesTable(rows(stored), "Reached"))) : null),
      section("Flow", h("div", { class: "controls" }, h("span", { class: "sec-note" }, "open to depth"), depths),
        h("div", { class: "tree" }, h("ul", {}, o && o.steps.length ? o.steps.map(function (s) { return stepNode(s, new Set([e.id]), 1); }) : h("li", { class: "empty" }, "This entry point makes no call the model holds."))),
        o && o.elided ? h("p", { class: "sec-note" }, plural(o.elided, "direct call") + " to operations that call nothing, raise nothing and do not branch left out.") : null),
      section("Sequence", seq.parts + " participants · " + seq.messages + " messages · dashed: a candidate implementation", h("div", { class: "seq-wrap" }, seq.svg)),
      section("Data", "what the entry point declares, takes and names",
        declared.length ? h("table", {}, h("tbody", {}, declared.map(function (k) { return h("tr", {}, h("td", { class: "mono", style: "width:24%" }, k), h("td", { class: "mono" }, e.declared[k])); }))) : null,
        o && o.parameters.length ? h("p", { class: "sec-note" }, "Parameters: ", h("span", { class: "mono" }, o.parameters.map(function (p) { return p.name + (p.type ? ": " + p.type : ""); }).join(", "))) : null,
        e.structures.length ? h("div", { style: "margin-top:8px;border-top:1px solid var(--ink)" }, e.structures.map(function (id) { return structureCard(id, false); })) : h("div", { class: "empty" }, "No structure of the code is named on the request path.")),
      section("Exits", "the systems reached, through every operation behind this entry point",
        e.exits.length ? h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "System"), h("th", {}, "Effect"), h("th", {}, "Through"), h("th", {}, "Members called"))),
          h("tbody", {}, e.exits.map(function (x) {
            return h("tr", {}, h("td", {}, h("b", {}, x.system)), h("td", {}, x.effects.join(" + ") || "—"), h("td", {}, plural(x.operations, "operation")), h("td", { class: "mono" }, x.members.join(", ") || "—"));
          }))) : h("div", { class: "empty" }, "None found.")),
      legend());
  }
  function renderRule(r) {
    var reaching = D.entries.filter(function (e) { return e.rules.some(function (x) { return x.rule === r.id; }); }), when = whenText(r.under);
    $("#page").replaceChildren(
      h("div", { class: "eyebrow" }, "Rule · " + r.group), h("h1", {}, h("span", { class: "mono" }, ruleLabel(r))),
      h("div", { class: "where" }, place(r.at) + " · in " + opName(r.operation) + " · raises " + r.error),
      r.message ? h("p", { class: "lede" }, r.message) : null,
      section("Condition", "the tests the raise site is written under, outermost first",
        r.under.length ? h("table", {}, h("tbody", {}, r.under.map(function (c) {
          return h("tr", {}, h("td", { style: "width:120px" }, h("span", { class: "badge" }, c.k + (c.branch === "else" ? " · else" : ""))), h("td", { class: "mono" }, conditionText(c) || "—"), h("td", { class: "where", style: "width:90px" }, "line " + c.line));
        }))) : h("div", { class: "empty" }, "Written under no condition: where it stands, the raise is unconditional, or an earlier statement of the operation returns first."),
        when ? h("pre", { style: "margin-top:10px" }, "when " + when + "\nraise " + ruleLabel(r)) : null),
      section("Written with", null, r.arguments.length ? h("pre", {}, r.arguments.join("\n")) : h("div", { class: "empty" }, "No argument.")),
      section("Reached from", plural(reaching.length, "entry point"), h("table", {}, h("tbody", {}, reaching.map(function (e) {
        var where = e.rules.find(function (x) { return x.rule === r.id; }).where;
        return h("tr", {}, h("td", { style: "width:70px" }, h("span", { class: "verb" }, e.verb || "")), h("td", {}, entryLink(e)), h("td", {}, whereBadge(where)));
      })))),
      legend());
  }
  function renderStructure(s) {
    var naming = D.entries.filter(function (e) { return e.structures.indexOf(s.id) >= 0; });
    $("#page").replaceChildren(h("div", { class: "eyebrow" }, "Structure · " + s.kind), h("h1", {}, h("span", { class: "mono" }, s.name)), h("div", { class: "where" }, span(s.at)),
      section("Fields", null, structureCard(s.id, true)),
      section("Named by", plural(naming.length, "entry point"), h("table", {}, h("tbody", {}, naming.map(function (e) {
        return h("tr", {}, h("td", { style: "width:70px" }, h("span", { class: "verb" }, e.verb || "")), h("td", {}, entryLink(e)));
      })))),
      legend());
  }
  function renderOverview() {
    var top = D.entries.slice().sort(function (a, b) { return onRequest(b).length - onRequest(a).length; }).slice(0, 12);
    var codes = new Set(D.rules.map(ruleLabel));
    $("#page").replaceChildren(h("div", { class: "eyebrow" }, D.corpus.name), h("h1", {}, "What reacts to the outside, and what each reaction does"),
      h("p", { class: "lede" }, "Every entry point of the code, with the ordered calls behind it, the rules that can refuse it, the structures it names and the systems it reaches. Pick one on the left."),
      h("div", { class: "stats" },
        h("div", { class: "stat" }, h("b", {}, String(D.entries.length)), h("span", {}, "entry points")),
        h("div", { class: "stat" }, h("b", {}, String(D.rules.length)), h("span", {}, "raise sites reached · " + codes.size + " distinct")),
        h("div", { class: "stat" }, h("b", {}, String(Object.keys(D.operations).length)), h("span", {}, "operations behind them")),
        h("div", { class: "stat" }, h("b", {}, String(D.unreached.length)), h("span", {}, "raise sites no entry point reaches"))),
      section("Entry points with the most rules on their path", null, h("table", {}, h("tbody", {}, top.map(function (e) {
        return h("tr", {}, h("td", { style: "width:70px" }, h("span", { class: "verb" }, e.verb || "")), h("td", {}, entryLink(e)), h("td", { style: "text-align:right" }, plural(onRequest(e).length, "rule")));
      })))),
      section("Raise sites no entry point reaches", D.unreached.length + " · dead code, or a path the graph does not hold",
        D.unreached.length ? h("div", { class: "mono cols" }, D.unreached.map(function (u) { return h("div", {}, place(u)); })) : h("div", { class: "empty" }, "None.")),
      legend());
  }
  function renderPage() {
    if (state.view === "entries" && entryById.has(state.sel)) return renderEntry(entryById.get(state.sel));
    if (state.view === "rules" && D.rules[state.sel]) return renderRule(D.rules[state.sel]);
    if (state.view === "structures" && D.structures[state.sel]) return renderStructure(D.structures[state.sel]);
    renderOverview();
  }

  $("#corpus").textContent = D.corpus.name + " · " + plural(D.entries.length, "entry point") + " · " + plural(D.rules.length, "rule") + " · " + D.corpus.producer;
  document.querySelectorAll(".seg button").forEach(function (b) {
    b.addEventListener("click", function () { setView(b.dataset.view); state.sel = null; history.replaceState(null, "", "#"); renderList(); renderPage(); });
  });
  $("#q").addEventListener("input", function (event) { state.q = event.target.value; renderList(); });
  if (location.hash.length > 1) {
    var parts = decodeURIComponent(location.hash.slice(1)).split("|");
    if (parts.length === 2 && ["entries", "rules", "structures"].indexOf(parts[0]) >= 0) { setView(parts[0]); state.sel = parts[0] === "rules" ? Number(parts[1]) : parts[1]; }
  }
  renderList(); renderPage();
})();
`;
