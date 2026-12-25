/**
 * For a refused call, what would have to change for an allow or approve rule to
 * take it instead. Read from the rules' conditions, so the answer is the policy's
 * own words: "args.amount must be > 0 and <= 200", not a guess.
 */

import type { Engine, ToolCall } from "./engine.js";
import type { Condition } from "./policy.js";

export interface UnmetCondition {
  path: string;
  /** What the call has there now. */
  value: unknown;
  /** The rule's condition for that path, in words: `> 0 and <= 200`. */
  want: string;
}

export interface Alternative {
  rule: { index: number; id?: string | undefined; effect: "allow" | "approve" };
  /** Conditions of this rule the call does not meet. Empty when the rule matches but loses on order. */
  unmet: UnmetCondition[];
  /**
   * A deny rule earlier in the policy that takes the call whatever happens to the unmet
   * paths, with the conditions of its own that hold (empty when it has none).
   */
  blockedBy?: { index: number; id?: string | undefined; because: { path: string; value: unknown }[] };
}

/**
 * Every allow or approve rule that names the tool, in policy order, with the conditions
 * the call fails. A rule with no unmet conditions is listed only when an earlier deny
 * rule beat it on order, with that rule as `blockedBy`.
 *
 * `blockedBy` is set when an earlier deny rule matches the call and has no condition on
 * any of the unmet paths, so changing those paths alone cannot escape it. A deny rule
 * that does condition on one of them is not reported either way: whether it would still
 * match depends on the new value.
 */
export function whyNot(engine: Engine, call: ToolCall): Alternative[] {
  const trace = engine.trace(call);
  const rules = engine.policy.rules;
  const out: Alternative[] = [];
  for (const t of trace) {
    if (!t.toolMatched) continue;
    const rule = rules[t.index]!;
    if (rule.effect === "deny") continue;
    const unmet = t.conditions
      .filter((c) => !c.held)
      .map((c) => ({ path: c.path, value: c.value, want: describe(rule.when![c.path]!) }));
    const unmetPaths = new Set(unmet.map((u) => u.path));
    const blocker = trace.find(
      (d) => d.index < t.index && d.matched && rules[d.index]!.effect === "deny" && !d.conditions.some((c) => unmetPaths.has(c.path)),
    );
    if (unmet.length === 0 && !blocker) continue;
    const alt: Alternative = { rule: { index: t.index, id: rule.id, effect: rule.effect }, unmet };
    if (blocker) alt.blockedBy = { index: blocker.index, id: blocker.id, because: blocker.conditions.map((c) => ({ path: c.path, value: c.value })) };
    out.push(alt);
  }
  return out;
}

/** Operators in reading order: bounds from below before bounds from above. */
const ORDER = ["eq", "ne", "in", "notIn", "gt", "gte", "lt", "lte", "matches", "contains", "exists"] as const;

/** A condition in words. Bare values are equality; operator objects are joined with "and". */
export function describe(condition: Condition): string {
  if (condition === null || typeof condition !== "object") return `= ${JSON.stringify(condition)}`;
  const parts: string[] = [];
  const ops = condition as Record<string, unknown>;
  for (const op of ORDER) {
    if (!(op in ops)) continue;
    const expected = ops[op];
    switch (op) {
      case "eq":
        parts.push(`= ${JSON.stringify(expected)}`);
        break;
      case "ne":
        parts.push(`!= ${JSON.stringify(expected)}`);
        break;
      case "in":
        parts.push(`one of ${list(expected as unknown[])}`);
        break;
      case "notIn":
        parts.push(`not one of ${list(expected as unknown[])}`);
        break;
      case "lt":
        parts.push(`< ${expected as number}`);
        break;
      case "lte":
        parts.push(`<= ${expected as number}`);
        break;
      case "gt":
        parts.push(`> ${expected as number}`);
        break;
      case "gte":
        parts.push(`>= ${expected as number}`);
        break;
      case "matches":
        parts.push(`matching /${expected as string}/`);
        break;
      case "contains":
        parts.push(`containing ${JSON.stringify(expected)}`);
        break;
      case "exists":
        parts.push(expected ? "set" : "not set");
        break;
    }
  }
  return parts.join(" and ");
}

function list(values: unknown[]): string {
  return `[${values.map((v) => JSON.stringify(v)).join(", ")}]`;
}
