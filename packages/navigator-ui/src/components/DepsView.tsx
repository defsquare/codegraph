import { memo, useMemo, useState } from "react";
import type { DepRole, NavigatorModel } from "@codegraph/navigator";
import type { ModelIndexes } from "../model/indexes.js";
import { directoryDepth, pathText } from "../model/directories.js";
import { DEP_PAGE_SIZE, depPage, depsForSelection, type DepGroup, type MemberGroup } from "../model/grouping.js";
import type { NameOf } from "../insight.js";
import { InsightPanel } from "./InsightPanel.js";

/**
 * The fan-in / fan-out view: what points AT the selected node, and what it
 * points at, sectioned by role with the evidence for every single edge.
 *
 * Nothing is derived here. Roles, carrying members, provenance and anchors all
 * arrive classified in the artifact; this component groups the row indexes and
 * renders them. An inference never looks like a fact — a row whose provenance
 * is not `declared` carries a marked badge (CLAUDE.md invariant 2).
 */

export interface DepsViewProps {
  readonly ix: ModelIndexes;
  readonly selection: number | undefined;
  readonly onNavigate: (node: number) => void;
}

/** What each role means, in the reader's terms — the section subtitles. */
const ROLE_LABEL: Readonly<Record<DepRole, string>> = {
  import: "Imports",
  extends: "Inheritance",
  implements: "Interface implementation",
  embeds: "Embedding",
  usesTrait: "Trait use",
  includesFile: "File include",
  invokes: "Invocations",
  reads: "Field reads",
  writes: "Field writes",
  returnType: "Return type",
  parameterType: "Parameter type",
  localVariableType: "Local variable type",
  fieldType: "Field type",
  typeReference: "Type reference",
};

/** An entity id as the name of the node that carries it (a type, a module), one function per model: the panel's ids read as names. */
const NAMES = new WeakMap<ModelIndexes, NameOf>();
function namesIn(ix: ModelIndexes): NameOf {
  let nameOf = NAMES.get(ix);
  if (nameOf === undefined) {
    nameOf = (id) => {
      const index = ix.nodeById.get(id);
      return index === undefined ? undefined : ix.model.nodes[index]?.name;
    };
    NAMES.set(ix, nameOf);
  }
  return nameOf;
}

function nodePath(model: NavigatorModel, node: number): string {
  return pathText(model, node);
}

function anchorText(model: NavigatorModel, anchor: readonly [number, number, number]): string {
  const file = model.files[anchor[0]] ?? "?";
  return anchor[1] === anchor[2] ? `${file}:${anchor[1]}` : `${file}:${anchor[1]}–${anchor[2]}`;
}

/**
 * Evidence, one row at a time. A real corpus has 90-character source paths;
 * showing every one in full turns each row into three lines of directory
 * names, so the row shows the file NAME and carries the full path on hover.
 * The header still shows its anchor in full — there is one of it.
 */
function shortAnchor(model: NavigatorModel, anchor: readonly [number, number, number]): string {
  const full = anchorText(model, anchor);
  return full.slice(full.lastIndexOf("/") + 1);
}

interface RowProps {
  readonly ix: ModelIndexes;
  readonly row: number;
  /** Which end is the counterpart: the far side of the selected node. */
  readonly direction: "incoming" | "outgoing";
  readonly onNavigate: (node: number) => void;
}

const DepRowLine = memo(function DepRowLine({ ix, row, direction, onNavigate }: RowProps) {
  const dep = ix.model.deps[row];
  if (dep === undefined) return null;
  const counterpart = direction === "incoming" ? dep.from : dep.to;
  const counterpartMember = direction === "incoming" ? dep.member : dep.toMember;
  const nearMember = direction === "incoming" ? dep.toMember : dep.member;
  const entry = ix.model.nodes[counterpart];
  if (entry === undefined) return null;
  const memberEntry = counterpartMember === undefined ? undefined : ix.model.nodes[counterpartMember];
  const nearEntry = nearMember === undefined ? undefined : ix.model.nodes[nearMember];
  const inferred = dep.provenance !== "declared";
  return (
    <li className="dep-row">
      <button type="button" className="counterpart" onClick={() => onNavigate(counterpart)}>
        <span className={entry.isStub ? "counterpart-name stub" : "counterpart-name"}>
          {entry.name}
        </span>
        {memberEntry !== undefined && (
          <span className="counterpart-member">{memberEntry.signature ?? memberEntry.name}</span>
        )}
      </button>
      <span className="dep-meta">
        {nearEntry !== undefined && (
          <span
            className="via"
            title={`${
              direction === "incoming"
                ? "The member of the selected node this edge lands on"
                : "The member of the selected node that carries this edge"
            }: ${nearEntry.signature ?? nearEntry.name}`}
          >
            {direction === "incoming" ? "on" : "via"} {nearEntry.signature ?? nearEntry.name}
          </span>
        )}
        {dep.detail !== undefined && <span className="detail">{dep.detail}</span>}
        {inferred && (
          <span className="provenance" title="An inference, not a declared fact">
            {dep.provenance}
          </span>
        )}
        <span className="anchor" title={anchorText(ix.model, dep.anchor)}>
          {shortAnchor(ix.model, dep.anchor)}
        </span>
      </span>
      <span className="dep-path">{nodePath(ix.model, counterpart)}</span>
    </li>
  );
});

/**
 * One page of a section's rows, plus the button that reveals the next. The
 * remainder is stated in full: a bounded DOM must never read as a bounded
 * fact (a section whose rows are all mounted shows no footer at all).
 */
function MoreRows({ remaining, onMore }: { remaining: number; onMore: () => void }) {
  if (remaining <= 0) return null;
  return (
    <li className="dep-more">
      <button type="button" onClick={onMore}>
        Show {Math.min(remaining, DEP_PAGE_SIZE).toLocaleString()} more
      </button>
      <span className="dep-more-note">{remaining.toLocaleString()} not shown</span>
    </li>
  );
}

function Section({
  ix,
  group,
  direction,
  onNavigate,
}: {
  ix: ModelIndexes;
  group: DepGroup;
  direction: "incoming" | "outgoing";
  onNavigate: (node: number) => void;
}) {
  const [open, setOpen] = useState(true);
  const [pages, setPages] = useState(1);
  const page = depPage(group.rows.length, pages);
  return (
    <section className="dep-section">
      <button type="button" className="dep-section-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="twisty">{open ? "▾" : "▸"}</span>
        <span className="dep-role">{ROLE_LABEL[group.role]}</span>
        <span className="dep-count">{group.rows.length.toLocaleString()}</span>
      </button>
      {open && (
        <ul className="dep-rows">
          {group.rows.slice(0, page.shown).map((row) => (
            <DepRowLine key={row} ix={ix} row={row} direction={direction} onNavigate={onNavigate} />
          ))}
          <MoreRows remaining={page.remaining} onMore={() => setPages(pages + 1)} />
        </ul>
      )}
    </section>
  );
}

function MemberSection({
  ix,
  group,
  ownLabel,
  onNavigate,
}: {
  ix: ModelIndexes;
  group: MemberGroup;
  /** What to call the rows the selected node carries itself. */
  ownLabel: string;
  onNavigate: (node: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pages, setPages] = useState(1);
  const page = depPage(group.rows.length, pages);
  const member = group.member === undefined ? undefined : ix.model.nodes[group.member];
  return (
    <section className="dep-section">
      <button type="button" className="dep-section-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="twisty">{open ? "▾" : "▸"}</span>
        <span className="dep-role" title={member === undefined ? ownLabel : (member.signature ?? member.name)}>
          {member === undefined ? ownLabel : (member.signature ?? member.name)}
        </span>
        <span className="dep-count">{group.rows.length.toLocaleString()}</span>
      </button>
      {open && (
        <ul className="dep-rows">
          {group.rows.slice(0, page.shown).map((row) => (
            <DepRowLine key={row} ix={ix} row={row} direction="outgoing" onNavigate={onNavigate} />
          ))}
          <MoreRows remaining={page.remaining} onMore={() => setPages(pages + 1)} />
        </ul>
      )}
    </section>
  );
}

type Pane = "fan" | "byMember";

export function DepsView({ ix, selection, onNavigate }: DepsViewProps) {
  const [pane, setPane] = useState<Pane>("fan");
  const deps = useMemo(
    () => (selection === undefined ? undefined : depsForSelection(ix, selection)),
    [ix, selection],
  );

  if (selection === undefined || deps === undefined) {
    return (
      <main className="deps-view deps-empty">
        <p>Pick a module, type or operation in the tree to see what depends on it, and what it depends on.</p>
      </main>
    );
  }

  const node = ix.model.nodes[selection];
  if (node === undefined) return null;
  const incomingTotal = deps.incoming.reduce((total, group) => total + group.rows.length, 0);
  const outgoingTotal = deps.outgoing.reduce((total, group) => total + group.rows.length, 0);
  // Only worth a pane when some row is actually carried BY a member: a
  // module's imports are declared by the module itself, so bucketing them by
  // member would offer one group holding everything.
  const showByMember = deps.outgoingByMember.some((group) => group.member !== undefined);
  const ownLabel = node.category === "module" ? "The module itself" : "The type itself";
  if (node.isDirectory === true) return <DirectoryView ix={ix} selection={selection} />;

  return (
    <main className="deps-view">
      <header className="deps-head">
        <p className="deps-path">{nodePath(ix.model, selection)}</p>
        <h2>
          {node.signature ?? node.name}
          <span className="kind-badge">{node.kind}</span>
          {node.isStub && <span className="stub-badge">external</span>}
        </h2>
        <div className="deps-facts">
          {node.metrics !== undefined && (
            <span>
              fan-in <strong>{node.metrics.fanIn}</strong> · fan-out <strong>{node.metrics.fanOut}</strong>
              <span className="facts-note"> distinct counterparts</span>
            </span>
          )}
          {node.anchor !== undefined && (
            <span className="anchor">{anchorText(ix.model, node.anchor)}</span>
          )}
        </div>
        {/* Types and modules carry their entity id; a member does not (the artifact would double). */}
        {node.id !== undefined && <InsightPanel id={node.id} nameOf={namesIn(ix)} />}
        {showByMember && (
          <nav className="pane-tabs">
            <button
              type="button"
              className={pane === "fan" ? "active" : ""}
              onClick={() => setPane("fan")}
            >
              By direction
            </button>
            <button
              type="button"
              className={pane === "byMember" ? "active" : ""}
              onClick={() => setPane("byMember")}
            >
              By operation
            </button>
          </nav>
        )}
      </header>

      {pane === "fan" || !showByMember ? (
        <div className="fan-panes">
          <div className="fan-pane">
            <h3 className="fan-title fan-in">
              Incoming <span className="fan-total">{incomingTotal}</span>
            </h3>
            {deps.incoming.length === 0 ? (
              <p className="fan-none">Nothing in this corpus depends on it, under this view.</p>
            ) : (
              deps.incoming.map((group) => (
                <Section
                  key={group.role}
                  ix={ix}
                  group={group}
                  direction="incoming"
                  onNavigate={onNavigate}
                />
              ))
            )}
          </div>
          <div className="fan-pane">
            <h3 className="fan-title fan-out">
              Outgoing <span className="fan-total">{outgoingTotal}</span>
            </h3>
            {deps.outgoing.length === 0 ? (
              <p className="fan-none">It depends on nothing, under this view.</p>
            ) : (
              deps.outgoing.map((group) => (
                <Section
                  key={group.role}
                  ix={ix}
                  group={group}
                  direction="outgoing"
                  onNavigate={onNavigate}
                />
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="member-pane">
          <h3 className="fan-title fan-out">
            Outgoing, by the member that carries it <span className="fan-total">{outgoingTotal}</span>
          </h3>
          {deps.outgoingByMember.map((group) => (
            <MemberSection
              key={group.member ?? -1}
              ix={ix}
              group={group}
              ownLabel={ownLabel}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      )}
    </main>
  );
}

/**
 * A DIRECTORY owns no dependency row: every row is owned by a type or a module
 * written in a file below it. The panel does not gather those rows (it never
 * aggregates a module's types either); it says so, shows the directory's own
 * numbers with what they count, and leaves the rows to the files and to the
 * Graph tab's directories mode.
 */
function DirectoryView({ ix, selection }: { ix: ModelIndexes; selection: number }) {
  const node = ix.model.nodes[selection];
  if (node === undefined) return null;
  const depth = directoryDepth(ix.model, selection);
  let directories = 0;
  let files = 0;
  for (const child of node.children) {
    if (ix.model.nodes[child]?.isDirectory === true) directories += 1;
    else if (ix.model.nodes[child]?.category === "module") files += 1;
  }
  const count = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  return (
    <main className="deps-view">
      <header className="deps-head">
        <p className="deps-path">{nodePath(ix.model, selection)}</p>
        <h2>
          {node.name}
          <span className="kind-badge">{node.kind}</span>
        </h2>
        <div className="deps-facts">
          {node.metrics !== undefined && (
            <span>
              fan-in <strong>{node.metrics.fanIn}</strong> · fan-out <strong>{node.metrics.fanOut}</strong>
              <span className="facts-note">
                {" "}
                of the files below it, against its peers at depth {depth ?? "?"}, over imports
              </span>
            </span>
          )}
          <span>
            holds {count(files, "file", "files")} and {count(directories, "directory", "directories")} directly
          </span>
        </div>
        {node.id !== undefined && <InsightPanel id={node.id} nameOf={namesIn(ix)} />}
      </header>
      <p className="fan-none directory-note">
        A directory owns no dependency row: each row belongs to a type or a file below it. Expand it in
        the tree and pick a file to see its rows, or open the Graph tab&apos;s <strong>Directories</strong> mode
        to see what the files below it depend on, folded at a depth.
      </p>
    </main>
  );
}
