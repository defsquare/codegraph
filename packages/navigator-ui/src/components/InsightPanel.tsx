import { useEffect, useMemo, useState } from "react";
import { blockFacts, createInsightLoader, type Insight, type NameOf } from "../insight.js";
import { WalkAnswer } from "./WalkAnswer.js";

/**
 * What `codegraph explain` wrote about the selected node, under its header.
 *
 * AN INFERENCE NEVER LOOKS LIKE A FACT (CLAUDE.md invariant 2, and the
 * dependency rows' rule). Everything else on this page is extracted from the
 * source; this is a language model's reading of it. So the block wears the
 * page's inference colour, says who wrote it and how sure it claimed to be,
 * and a templated explanation — computed, no model involved — says that
 * instead.
 *
 * Nothing to show renders NOTHING: no store, no such route, an id nobody
 * explained. The header looks exactly as it did before explanations existed.
 *
 * A walk's store (`serve --insights <model>.N.walk.db`) answers with the walk's
 * block, shown generically by `WalkAnswer`, in the same frame.
 */

/** One loader for the page: an id is asked for once, however often it is reselected. */
const loader = createInsightLoader();

export interface InsightPanelProps {
  /** The selected node's rendered entity id — types and modules carry one. */
  readonly id: string;
  /** An id the block refers to, by the name of the navigator node that carries it; none: shown as the id. */
  readonly nameOf?: NameOf;
}

export function InsightPanel({ id, nameOf }: InsightPanelProps) {
  const [shown, setShown] = useState<{ readonly id: string; readonly insight: Insight } | undefined>(undefined);

  useEffect(() => {
    let current = true;
    void loader.load(id).then((insight) => {
      // A slow answer for a node the reader has already left must not land on the next one.
      if (current) setShown({ id, insight });
    });
    return () => {
      current = false;
    };
  }, [id]);

  const insight = shown?.id === id ? shown.insight : undefined;
  const facts = useMemo(() => (insight?.status === "explained" ? blockFacts(insight.block, nameOf) : []), [insight, nameOf]);

  if (insight === undefined || insight.status === "none") return null;

  if (insight.status === "answered") return <WalkAnswer insight={insight} />;

  if (insight.status === "failed") {
    return (
      <section className="insight insight-failed">
        <p className="insight-byline">
          <span className="insight-badge">{insight.walk === undefined ? "not explained" : "not answered"}</span>
          {insight.walk !== undefined && (
            <span className="insight-walk-name">
              walk <strong>{insight.walk}</strong>
            </span>
          )}
          {insight.model !== undefined && <span>{insight.model}</span>}
          {insight.attempts !== undefined && <span>{insight.attempts === 1 ? "1 attempt" : `${insight.attempts} attempts`}</span>}
        </p>
        <p className="insight-reason">{insight.reason}</p>
      </section>
    );
  }

  const templated = insight.origin === "template";
  return (
    <section className="insight">
      <p className="insight-byline">
        <span className="insight-badge">{templated ? "templated" : "LLM explanation"}</span>
        {insight.concept !== undefined && <span className="insight-concept">{insight.concept}</span>}
        {!templated && insight.model !== undefined && <span>{insight.model}</span>}
        {insight.confidence !== undefined && (
          <span title="The model's own confidence in this explanation, 0 to 1 — a hint, not a measurement.">
            confidence <strong>{insight.confidence.toFixed(2)}</strong>
          </span>
        )}
      </p>
      <p className="insight-text">{insight.description}</p>
      {facts.length > 0 && (
        <details className="insight-facts">
          <summary>Domain reading — {facts.length} {facts.length === 1 ? "fact" : "facts"}</summary>
          <dl>
            {facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>
                  {fact.values.map((value, index) => (
                    <span key={`${fact.label}-${index}`}>{value}</span>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
