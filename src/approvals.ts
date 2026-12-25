/**
 * Remember a human's yes so the same approve rule does not page them for every call.
 *
 * ```ts
 * const onApprove = rememberApprovals(askInSlack, { calls: 5, ttl: "10m", scope: ["args.accountId"] });
 * const tools = guard(engine, { "billing.issueRefund": refund }, { onApprove });
 * ```
 *
 * One approval then covers up to five refunds for the same account from the same
 * session within ten minutes. Only a yes is remembered: a no is asked again next time,
 * and a remembered yes never outlives the rule's `approvers` changing, because the
 * memory key includes the rule that asked.
 */

import type { Decision, ToolCall } from "./engine.js";
import { readPath } from "./match.js";
import { parseDuration } from "./policy.js";

/** What an approval hook may answer: a plain yes/no, or an object that says so. */
type Answer = boolean | { approved: boolean };

type Hook<A extends Answer> = (call: ToolCall, decision: Decision) => A | Promise<A>;

export interface RememberOptions {
  /** How many calls one yes covers, the approved call included. Unlimited within `ttl` when left out. */
  calls?: number;
  /** How long one yes lasts, in milliseconds or as `30s`, `10m`, `1h`. Until `calls` run out when left out. */
  ttl?: number | string;
  /**
   * What later calls must share with the approved one, besides the tool and rule:
   * `"args"` (default) every argument, `"tool"` nothing, or a list of paths such as
   * `["args.accountId"]` that must be equal.
   */
  scope?: "args" | "tool" | string[];
  /** Whether a yes is shared within the session (default), by user, or by everyone. */
  per?: "session" | "user" | "global";
  /** Clock in milliseconds, for tests. */
  now?: () => number;
}

export interface RememberedHook<A extends Answer> {
  (call: ToolCall, decision: Decision): Promise<A>;
  /** Forget every remembered approval, or those for one tool. */
  clear(tool?: string): void;
  /** How many approvals are currently remembered. */
  readonly size: number;
}

interface Entry<A> {
  answer: A;
  /** Calls left, or `Infinity`. */
  remaining: number;
  /** Expiry time, or `Infinity`. */
  until: number;
}

/**
 * Wrap an approval hook so a yes is reused for later calls that match it. Works with
 * hooks that answer a boolean and with hooks that answer `{ approved, ... }`: the
 * remembered answer is handed back as it was, so audit fields such as who approved
 * stay with every covered call.
 */
export function rememberApprovals<A extends Answer>(hook: Hook<A>, opts: RememberOptions = {}): RememberedHook<A> {
  if (opts.calls === undefined && opts.ttl === undefined) throw new TypeError("rememberApprovals needs calls, ttl or both.");
  if (opts.calls !== undefined && (!Number.isInteger(opts.calls) || opts.calls < 1)) throw new TypeError("calls must be a positive integer.");
  const ttl = opts.ttl === undefined ? Infinity : typeof opts.ttl === "number" ? opts.ttl : parseDuration(opts.ttl);
  if (!(ttl > 0)) throw new TypeError("ttl must be positive.");
  const calls = opts.calls ?? Infinity;
  const now = opts.now ?? Date.now;
  const memory = new Map<string, Entry<A>>();

  const wrapped = async (call: ToolCall, decision: Decision): Promise<A> => {
    const key = keyFor(call, decision, opts);
    const remembered = memory.get(key);
    if (remembered && remembered.until > now() && remembered.remaining > 0) {
      remembered.remaining -= 1;
      if (remembered.remaining === 0) memory.delete(key);
      return remembered.answer;
    }
    memory.delete(key);
    const answer = await hook(call, decision);
    if (isYes(answer) && calls > 1) {
      memory.set(key, { answer, remaining: calls - 1, until: ttl === Infinity ? Infinity : now() + ttl });
    }
    return answer;
  };
  const clear = (tool?: string) => {
    if (tool === undefined) memory.clear();
    else for (const k of [...memory.keys()]) if (k.startsWith(`${JSON.stringify(tool)}\u0000`)) memory.delete(k);
  };
  return Object.defineProperties(wrapped, {
    clear: { value: clear },
    size: { get: () => memory.size },
  }) as RememberedHook<A>;
}

function isYes(answer: Answer): boolean {
  return answer === true || (typeof answer === "object" && answer.approved === true);
}

/** Tool, deciding rule, who, and the arguments in scope, as a stable string. */
function keyFor(call: ToolCall, decision: Decision, opts: RememberOptions): string {
  const scope = opts.scope ?? "args";
  const root = { args: call.args ?? {}, context: call.context ?? {} };
  const args =
    scope === "tool" ? null : scope === "args" ? stable(call.args ?? {}) : stable(scope.map((p) => [p, readPath(root, p)]));
  const per = opts.per ?? "session";
  const who = per === "global" ? "*" : per === "user" ? (call.context?.userId ?? "anonymous") : (call.context?.sessionId ?? "default");
  return [JSON.stringify(call.tool), per, who, decision.rule?.id ?? decision.rule?.index ?? "", args].join("\u0000");
}

/** JSON with object keys sorted, so `{a, b}` and `{b, a}` compare equal. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, (v as Record<string, unknown>)[k]])) : v,
  );
}
