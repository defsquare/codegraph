// THE CENSUS OF PLAN.md §31.1: what explain's answers restate of the code model, and where a name fails to link.
// Written on 2026-12-04, before prompt 3, to decide which answer fields a reshaped block keeps; §31.1 quotes its
// figures (Spring PetClinic and a TypeScript back office), and M31i runs it again on what prompt 3 answers. It reads
// a side-car of prompt 2 (with rules) and the domain facts of the same model, calls no provider and writes nothing:
//   ./bin/codegraph domain-facts model.jsonl [--framework spring] --out model.domain-facts.json
//   node packages/cli/scripts/explain-census.mjs model.insights.jsonl model.domain-facts.json
// Kept as it was run (explorations/domain-lowering/census.mjs); the checks that need a fact cover the operations
// written inside a type, since it reads operations from the type dossiers.

// Census: how much of explain's answers (prompt 2 + rules) the model already holds, or can resolve.
// Usage: node census.mjs <insights.jsonl> <domain-facts.json>
import { readFileSync } from "node:fs";

const [insightsPath, factsPath] = process.argv.slice(2);
const records = readFileSync(insightsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.t === "i");
const facts = JSON.parse(readFileSync(factsPath, "utf8"));

const pct = (a, b) => (b === 0 ? "n/a" : `${a}/${b} (${Math.round((100 * a) / b)}%)`);
const out = (label, value) => console.log(`${label.padEnd(74)} ${value}`);
const section = (t) => console.log(`\n== ${t}`);

const typeById = new Map(facts.types.map((t) => [t.id, t]));
const typesByName = new Map();
for (const t of facts.types) typesByName.set(t.name, [...(typesByName.get(t.name) ?? []), t]);
const opById = new Map();
const typeOfOp = new Map();
for (const t of facts.types) for (const o of t.operations) { opById.set(o.id, o); typeOfOp.set(o.id, t); }
const moduleById = new Map(facts.modules.map((m) => [m.id, m]));

const rec = { operation: [], type: [], module: [] };
for (const r of records) (rec[r.level] ??= []).push(r);
const typeRecById = new Map(rec.type.map((r) => [r.id, r]));
const llm = (rs) => rs.filter((r) => r.origin === "llm");

// Fields of a type, own + through corpus supertypes.
function flatFields(t, seen = new Set()) {
  if (seen.has(t.id)) return [];
  seen.add(t.id);
  const inherited = t.supertypes.filter((s) => !s.external).flatMap((s) => (typeById.has(s.to) ? flatFields(typeById.get(s.to), seen) : []));
  return [...t.fields, ...inherited];
}
const simple = (s) => (s ?? "").replace(/<.*$/u, "").split(".").pop().replace(/\[\]$/u, "").trim();
const norm = (s) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/gu, "");

// ---------------------------------------------------------------- bytes
section("Share of the answer that restates what the model holds (bytes of the block's JSON, llm records)");
function share(rs, keys) {
  let total = 0;
  const by = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const r of rs) {
    total += JSON.stringify(r.block).length;
    for (const k of keys) if (r.block[k] !== undefined) by[k] += JSON.stringify(r.block[k]).length + k.length + 3;
  }
  return { total, by };
}
for (const [level, keys] of [
  ["type", ["fields", "relatesTo", "exposes", "dependsOn", "words", "description", "invariants", "stateMachine"]],
  ["operation", ["owner", "safe", "preconditions", "rules", "emits", "usesSpi", "words", "description", "postconditions"]],
  ["module", ["dependsOn", "apis", "spis", "concepts", "words", "glossary", "ubiquitousLanguage", "description"]],
]) {
  const { total, by } = share(llm(rec[level]), keys);
  out(`${level}: ${llm(rec[level]).length} llm blocks, ${total} bytes`, Object.entries(by).map(([k, v]) => `${k} ${Math.round((100 * v) / total)}%`).join(", "));
}

// ---------------------------------------------------------------- type.fields
section("type.fields vs the model's fields");
{
  let types = 0, exactOwn = 0, exactFlat = 0, answered = 0, inFlat = 0, notInModel = 0, missing = 0, typeAgree = 0, typeCompared = 0;
  const invented = [];
  for (const r of llm(rec.type)) {
    const t = typeById.get(r.id);
    if (!t) continue;
    types++;
    const own = new Set(t.fields.map((f) => f.name));
    const flat = flatFields(t);
    const flatNames = new Set(flat.map((f) => f.name));
    const ans = r.block.fields.map((f) => f.name);
    const ansSet = new Set(ans);
    if (ansSet.size === own.size && [...own].every((n) => ansSet.has(n))) exactOwn++;
    if (ansSet.size === flatNames.size && [...flatNames].every((n) => ansSet.has(n))) exactFlat++;
    answered += ans.length;
    for (const f of r.block.fields) {
      if (flatNames.has(f.name)) {
        inFlat++;
        const fact = flat.find((x) => x.name === f.name);
        if (fact.declaredTypeName) { typeCompared++; if (norm(simple(f.type)) === norm(simple(fact.declaredTypeName))) typeAgree++; }
      } else { notInModel++; invented.push(`${t.name}.${f.name}`); }
    }
    for (const n of own) if (!ansSet.has(n)) missing++;
  }
  out("types answered", types);
  out("answer's field set = the type's own fields", pct(exactOwn, types));
  out("answer's field set = own + inherited from corpus supertypes", pct(exactFlat, types));
  out("answered fields that are fields of the model (own or inherited)", pct(inFlat, answered));
  out("answered fields the model does not hold", `${notInModel}  ${invented.slice(0, 8).join(", ")}`);
  out("own fields of the model the answer left out", missing);
  out("answered field type = declared type's simple name", pct(typeAgree, typeCompared));
}

// ---------------------------------------------------------------- field kind derivable
section("type.fields[].kind derived from the declared type + the target type's concept");
{
  const COLLECTIONS = new Set(["list", "set", "collection", "map", "arraylist", "hashset", "linkedhashset", "iterable", "page"]);
  const conceptOf = (name) => { const c = typesByName.get(name); return c?.length === 1 ? typeRecById.get(c[0].id)?.block.concept : undefined; };
  let compared = 0, agree = 0; const conf = {};
  for (const r of llm(rec.type)) {
    const t = typeById.get(r.id); if (!t) continue;
    const flat = flatFields(t);
    for (const f of r.block.fields) {
      const fact = flat.find((x) => x.name === f.name); if (!fact) continue;
      const tn = simple(fact.declaredTypeName);
      let derived;
      if (COLLECTIONS.has(norm(tn))) derived = "collection";
      else if (fact.declaredTypeKind === "enum") derived = "enum";
      else if (fact.declaredTypeExternal || !fact.declaredTypeName) derived = "primitive";
      else { const c = conceptOf(tn); derived = c === "valueType" ? "valueType" : c === "enum" ? "enum" : c === "entity" || c === "aggregate" || c === "readOnlyEntity" ? "entityReference" : `corpus:${c}`; }
      compared++; if (derived === f.kind) agree++; else conf[`${derived} vs answered ${f.kind}`] = (conf[`${derived} vs answered ${f.kind}`] ?? 0) + 1;
    }
  }
  out("derived kind = answered kind", pct(agree, compared));
  for (const [k, v] of Object.entries(conf).sort((a, b) => b[1] - a[1]).slice(0, 8)) out(`   ${k}`, v);
}

// ---------------------------------------------------------------- name references
section("References written as names: do they resolve to exactly one entity?");
function resolveType(name) { const c = typesByName.get(simple(name)); return c === undefined ? "none" : c.length === 1 ? "one" : "many"; }
function tally(items, fn) { const t = { one: 0, many: 0, none: 0 }; const misses = []; for (const i of items) { const v = fn(i); t[v]++; if (v === "none") misses.push(typeof i === "string" ? i : JSON.stringify(i)); } return { ...t, total: items.length, misses }; }
const show = (label, t) => out(label, `${pct(t.one, t.total)} one, ${t.many} several, ${t.none} none${t.none ? "   e.g. " + [...new Set(t.misses)].slice(0, 5).join(" | ") : ""}`);
{
  const T = llm(rec.type);
  show("type.relatesTo[].name -> a corpus type", tally(T.flatMap((r) => r.block.relatesTo.map((x) => x.name)), resolveType));
  // relatesTo implied by facts: field types, supertypes, operation signatures/invocation target types
  let implied = 0, total = 0;
  for (const r of T) {
    const t = typeById.get(r.id); if (!t) continue;
    const refs = new Set([...flatFields(t).map((f) => simple(f.declaredTypeName)), ...t.supertypes.map((s) => s.name),
      ...t.operations.flatMap((o) => [...o.invocations.map((i) => i.targetTypeName), ...(o.signature ?? "").replace(/^.*\(|\)$/gu, "").split(",").map(simple)])].map(norm));
    for (const x of r.block.relatesTo) { total++; if (refs.has(norm(simple(x.name)))) implied++; }
  }
  out("type.relatesTo[] the type's own facts already imply (field/supertype/call/param)", pct(implied, total));
  const contained = T.map((r) => r.block.containedIn).filter((x) => x !== null);
  show("type.containedIn (non-null) -> a corpus type", tally(contained, resolveType));
  out("   values", contained.join(" | ") || "-");
  const deps = T.flatMap((r) => r.block.dependsOn.map((x) => x.name));
  const stubNames = new Set(facts.types.flatMap((t) => [...t.operations.flatMap((o) => o.invocations.map((i) => i.targetTypeName)), ...t.fields.map((f) => simple(f.declaredTypeName)), ...t.injectionPoints.map((p) => simple(p.declaredType ?? ""))]).filter(Boolean).map(norm));
  show("type.dependsOn[].name -> a corpus type", tally(deps, resolveType));
  out("type.dependsOn[].name -> any type the facts name (corpus or stub)", pct(deps.filter((d) => typesByName.has(simple(d)) || stubNames.has(norm(simple(d)))).length, deps.length));
  // exposes -> operations of the type
  let ex = 0, exOk = 0; const exMiss = [];
  let tr = 0, trOk = 0; const trMiss = [];
  let sm = 0;
  for (const r of T) {
    const t = typeById.get(r.id); if (!t) continue;
    const opNames = new Set(t.operations.map((o) => norm(o.name)));
    const inherited = new Set(t.supertypes.filter((s) => !s.external && typeById.has(s.to)).flatMap((s) => typeById.get(s.to).operations.map((o) => norm(o.name))));
    for (const e of r.block.exposes) { ex++; const n = norm(simple(e.replace(/\(.*$/u, ""))); if (opNames.has(n) || inherited.has(n)) exOk++; else exMiss.push(`${t.name}:${e}`); }
    if (r.block.stateMachine) { sm++; for (const x of r.block.stateMachine.transitions) { tr++; const n = norm(simple(x.operation.replace(/\(.*$/u, ""))); if (opNames.has(n)) trOk++; else trMiss.push(`${t.name}:${x.operation}`); } }
  }
  out("type.exposes[] -> an operation of the type (own or inherited)", `${pct(exOk, ex)}   misses e.g. ${exMiss.slice(0, 4).join(" | ")}`);
  out("types with a stateMachine", sm);
  out("stateMachine.transitions[].operation -> an operation of the type", `${pct(trOk, tr)}   ${trMiss.slice(0, 4).join(" | ")}`);
}

// ---------------------------------------------------------------- operation.owner
section("operation.owner vs the concept answered for its type");
{
  let n = 0, agree = 0, unknown = 0; const conf = {};
  for (const r of llm(rec.operation)) {
    const t = typeOfOp.get(r.id); const c = t && typeRecById.get(t.id)?.block.concept; if (!c) continue;
    n++; if (r.block.owner === "unknown") unknown++;
    if (r.block.owner === c) agree++; else conf[`owner ${r.block.owner} / type ${c}`] = (conf[`owner ${r.block.owner} / type ${c}`] ?? 0) + 1;
  }
  out("owner = the type's concept", pct(agree, n));
  out("owner unknown", unknown);
  for (const [k, v] of Object.entries(conf).sort((a, b) => b[1] - a[1]).slice(0, 8)) out(`   ${k}`, v);
}

// ---------------------------------------------------------------- operation.safe
section("operation.safe vs the writes the model holds (own + through corpus calls)");
{
  const writes = (o) => o.accesses.some((a) => a.isWrite);
  const memo = new Map();
  function reachWrite(id, seen = new Set()) {
    if (memo.has(id)) return memo.get(id);
    if (seen.has(id)) return false; seen.add(id);
    const o = opById.get(id); if (!o) return false;
    const v = writes(o) || o.invocations.some((i) => !i.external && reachWrite(i.to, seen));
    memo.set(id, v); return v;
  }
  const extCall = (id, seen = new Set()) => { if (seen.has(id)) return false; seen.add(id); const o = opById.get(id); if (!o) return false; return o.invocations.some((i) => i.external || extCall(i.to, seen)); };
  const m = { "safe & no write": 0, "safe & write": 0, "unsafe & write": 0, "unsafe & no write": 0 };
  let unsafeNoWriteExt = 0; const odd = [];
  for (const r of llm(rec.operation)) {
    if (!opById.has(r.id)) continue;
    const w = reachWrite(r.id);
    const k = `${r.block.safe ? "safe" : "unsafe"} & ${w ? "write" : "no write"}`; m[k]++;
    if (k === "unsafe & no write") { if (extCall(r.id)) unsafeNoWriteExt++; else odd.push(r.id.split("/").pop()); }
    if (k === "safe & write") odd.push(`SAFE+WRITE ${r.id.split("/").pop()}`);
  }
  for (const [k, v] of Object.entries(m)) out(`   ${k}`, v);
  out("   of 'unsafe & no write': reach a call outside the corpus", unsafeNoWriteExt);
  out("   the others", odd.slice(0, 10).join(" | "));
}

// ---------------------------------------------------------------- errors, preconditions, rules
section("operation: error events, preconditions and guard rules vs throw sites");
{
  let withThrows = 0, throwsSites = 0, emitsErrOps = 0, emitsErr = 0, both = 0, errNoThrow = 0, throwNoErr = 0;
  let pre = 0, preOps = 0, guards = 0, guardOps = 0, raiseGuards = 0, sameCount = 0, opsEither = 0, preNoGuard = 0, guardNoPre = 0;
  let rulesTotal = 0; const kinds = {}; const eff = {}; let matched = { true: 0, false: 0, null: 0 };
  let emitsOther = 0; const otherNames = [];
  for (const r of llm(rec.operation)) {
    const o = opById.get(r.id); if (!o) continue;
    const errs = r.block.emits.filter((e) => e.kind === "error");
    const others = r.block.emits.filter((e) => e.kind !== "error"); emitsOther += others.length; otherNames.push(...others.map((e) => e.name));
    if (o.throws.length) { withThrows++; throwsSites += o.throws.length; }
    if (errs.length) { emitsErrOps++; emitsErr += errs.length; }
    if (o.throws.length && errs.length) both++;
    if (!o.throws.length && errs.length) errNoThrow++;
    if (o.throws.length && !errs.length) throwNoErr++;
    const rules = r.block.rules ?? [];
    rulesTotal += rules.length;
    for (const x of rules) { kinds[x.kind] = (kinds[x.kind] ?? 0) + 1; for (const e of [...x.effects, ...x.otherwise]) { eff[e.kind] = (eff[e.kind] ?? 0) + 1; matched[String(e.matched)]++; } }
    const g = rules.filter((x) => x.kind === "guard");
    const p = r.block.preconditions;
    pre += p.length; guards += g.length; raiseGuards += g.filter((x) => x.effects.some((e) => e.kind === "raise")).length;
    if (p.length) preOps++; if (g.length) guardOps++;
    if (p.length || g.length) { opsEither++; if (p.length === g.length) sameCount++; if (p.length && !g.length) preNoGuard++; if (g.length && !p.length) guardNoPre++; }
  }
  out("operations with a throw site in the model / throw sites", `${withThrows} / ${throwsSites}`);
  out("operations answering an error event / error events", `${emitsErrOps} / ${emitsErr}`);
  out("   both / error event with no throw site / throw site with no error event", `${both} / ${errNoThrow} / ${throwNoErr}`);
  out("emits[] of another kind (internal, external, temporal)", `${emitsOther}   ${[...new Set(otherNames)].slice(0, 6).join(" | ")}`);
  out("rules answered (by kind)", `${rulesTotal}  ${JSON.stringify(kinds)}`);
  out("rule effects (by kind) / matched true,false,null", `${JSON.stringify(eff)} / ${matched.true},${matched.false},${matched.null}`);
  out("preconditions / in operations", `${pre} / ${preOps}`);
  out("guard rules / in operations / with a raise effect", `${guards} / ${guardOps} / ${raiseGuards}`);
  out("operations with either: same count of both", pct(sameCount, opsEither));
  out("   preconditions and no guard rule / guard rule and no precondition", `${preNoGuard} / ${guardNoPre}`);
}

// ---------------------------------------------------------------- handlesCommand, invariantsEnforced, usesSpi
section("operation: commands, invariants, SPIs");
{
  const O = llm(rec.operation);
  const cmds = O.filter((r) => r.block.handlesCommand !== null);
  const entry = cmds.filter((r) => opById.get(r.id)?.entryPoint).length;
  out("operations answering handlesCommand", `${cmds.length} of ${O.length}; ${entry} are entry points of the framework profile`);
  show("handlesCommand -> a corpus type", tally(cmds.map((r) => r.block.handlesCommand), resolveType));
  const entries = O.filter((r) => opById.get(r.id)?.entryPoint);
  out("entry points (framework profile) among explained operations", `${entries.length}; ${entries.filter((r) => r.block.handlesCommand !== null).length} answer a command, ${entries.filter((r) => r.block.safe).length} answered safe`);
  let inv = 0, invOk = 0; const invMiss = [];
  for (const r of O) { const t = typeOfOp.get(r.id); const names = new Set((t && typeRecById.get(t.id)?.block.invariants.map((i) => norm(i.name))) ?? []); for (const n of r.block.invariantsEnforced) { inv++; if (names.has(norm(n))) invOk++; else invMiss.push(n); } }
  out("invariantsEnforced[] -> an invariant its type's answer names", `${pct(invOk, inv)}   e.g. ${invMiss.slice(0, 3).join(" | ")}`);
  out("type.invariants[] answered", llm(rec.type).reduce((n, r) => n + r.block.invariants.length, 0));
  let spi = 0, spiOk = 0; const spiMiss = [];
  for (const r of O) { const o = opById.get(r.id); if (!o) continue; const targets = new Set([...o.invocations.map((i) => norm(i.targetTypeName ?? "")), ...o.accesses.map((a) => norm(a.ownerTypeName ?? "")), ...o.accesses.map((a) => norm(a.field ?? ""))]); for (const s of r.block.usesSpi) { spi++; if (targets.has(norm(simple(s.name)))) spiOk++; else spiMiss.push(s.name); } }
  out("usesSpi[].name -> a type or field the operation's facts reach", `${pct(spiOk, spi)}   misses e.g. ${[...new Set(spiMiss)].slice(0, 5).join(" | ")}`);
}

// ---------------------------------------------------------------- module
section("module: dependsOn vs the import graph; hints");
{
  let ans = 0, ok = 0, factTotal = 0, covered = 0; const hints = [];
  for (const r of llm(rec.module)) {
    const m = moduleById.get(r.id); if (!m) continue;
    const imports = m.imports.filter((i) => !i.external).map((i) => i.name);
    const impSet = new Set(imports.map((n) => norm(n)));
    const lastSeg = new Set(imports.map((n) => norm(n.split(".").pop())));
    for (const d of r.block.dependsOn) { ans++; if (impSet.has(norm(d)) || lastSeg.has(norm(d.split(".").pop()))) ok++; }
    factTotal += imports.length;
    const ansSet = new Set(r.block.dependsOn.map((d) => norm(d.split(".").pop())));
    for (const i of imports) if (ansSet.has(norm(i.split(".").pop()))) covered++;
    hints.push(`${m.name.split(".").pop()}: ${r.block.boundedContextHint?.name ?? "null"}`);
  }
  out("answered dependsOn that are corpus imports of the module", pct(ok, ans));
  out("corpus imports of the module the answer names", pct(covered, factTotal));
  out("boundedContextHint per module", hints.join(" | "));
  const concepts = {}; for (const r of llm(rec.type)) concepts[r.block.concept] = (concepts[r.block.concept] ?? 0) + 1;
  out("type concepts answered", JSON.stringify(concepts));
}
