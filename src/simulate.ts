/**
 * Replay an audit log against a policy: which past calls would decide differently
 * under the new rules. This is the rollout question (`diff` answers the review
 * question with sample calls; `simulate` answers it with what the agent really did).
 */

import { readFile } from "node:fs/promises";
import { z } from "zod";
import { type Decision, Engine, type ToolCall } from "./engine.js";
import { EFFECTS, type Policy } from "./policy.js";

const REDACTED = "[redacted]";

/** The audit records `guard()` and `mcp-proxy` write, minus the fields replay does not need. */
const auditRecord = z
  .object({
    time: z.string().optional(),
    tool: z.string().min(1),
    args: z.record(z.string(), z.unknown()).default({}),
    sessionId: z.string().optional(),
    userId: z.string().optional(),
    decision: z.object({ effect: z.enum(EFFECTS), source: z.string().optional() }).passthrough(),
    executed: z.boolean().optional(),
  })
  .passthrough();

export interface AuditEntry {
  /** Line number in the log, from 1. */
  line: number;
  time?: string | undefined;
  call: ToolCall;
  /** What the policy of the day decided. */
  recorded: { effect: Decision["effect"]; source?: string | undefined };
  /** Some argument was written as "[redacted]", so conditions on it see that string, not the real value. */
  redacted: boolean;
}

/** Read an audit log written by `jsonlAudit()`. Blank lines are skipped; a bad line is an error. */
export async function loadAuditLog(path: string): Promise<AuditEntry[]> {
  const text = await readFile(path, "utf8");
  return text
    .split("\n")
    .map((raw, i) => ({ raw: raw.trim(), line: i + 1 }))
    .filter(({ raw }) => raw)
    .map(({ raw, line }) => {
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        throw new Error(`${path}:${line}: not JSON`);
      }
      const parsed = auditRecord.safeParse(value);
      if (!parsed.success) throw new Error(`${path}:${line}: expected an audit record with tool, args and decision.effect`);
      const r = parsed.data;
      const context: Record<string, unknown> = {};
      if (r.sessionId !== undefined) context.sessionId = r.sessionId;
      if (r.userId !== undefined) context.userId = r.userId;
      return {
        line,
        time: r.time,
        call: { tool: r.tool, args: r.args, context },
        recorded: { effect: r.decision.effect, source: r.decision.source },
        redacted: hasRedacted(r.args),
      };
    });
}

export interface SimulationChange {
  entry: AuditEntry;
  /** The decision the policy under test makes now. */
  now: Decision;
}

export interface Simulation {
  /** Records replayed, excluding the skipped ones. */
  replayed: number;
  /** Records whose recorded decision came from a rate limit or budget; counters are not replayed. */
  skipped: number;
  changes: SimulationChange[];
  /** Change counts by transition, for example `{"deny->approve": 3}`. */
  transitions: Record<string, number>;
}

/**
 * Evaluate every recorded call with the policy and compare the effect to what was
 * recorded. Counters are not involved: a record whose decision came from a rate limit
 * or a session budget is skipped rather than reported as "deny -> allow".
 */
export function simulate(policy: Policy, entries: readonly AuditEntry[]): Simulation {
  const engine = new Engine(policy);
  const changes: SimulationChange[] = [];
  const transitions: Record<string, number> = {};
  let skipped = 0;
  for (const entry of entries) {
    if (entry.recorded.source === "rate_limit" || entry.recorded.source === "budget") {
      skipped++;
      continue;
    }
    const now = engine.evaluate(entry.call);
    if (now.effect === entry.recorded.effect) continue;
    changes.push({ entry, now });
    const key = `${entry.recorded.effect}->${now.effect}`;
    transitions[key] = (transitions[key] ?? 0) + 1;
  }
  return { replayed: entries.length - skipped, skipped, changes, transitions };
}

function hasRedacted(value: unknown): boolean {
  if (value === REDACTED) return true;
  if (Array.isArray(value)) return value.some(hasRedacted);
  if (value && typeof value === "object") return Object.values(value).some(hasRedacted);
  return false;
}
