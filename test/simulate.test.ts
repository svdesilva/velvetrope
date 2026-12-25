import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { loadPolicy } from "../src/policy.js";
import { loadAuditLog, simulate } from "../src/simulate.js";

const current = await loadPolicy("policies/support-agent.yaml");
const proposed = await loadPolicy("examples/support-agent.proposed.yaml");

async function tempLog(lines: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tool-policy-"));
  const path = join(dir, "audit.jsonl");
  await writeFile(path, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  return path;
}

describe("loadAuditLog", () => {
  it("turns audit records back into calls and keeps the recorded decision", async () => {
    const entries = await loadAuditLog("examples/support-agent.audit.jsonl");
    expect(entries).toHaveLength(8);
    const refund = entries[1]!;
    expect(refund.line).toBe(2);
    expect(refund.call).toEqual({
      tool: "billing.issueRefund",
      args: { amount: 120, currency: "USD", card: "[redacted]" },
      context: { sessionId: "s-1041", userId: "agent-7" },
    });
    expect(refund.recorded).toEqual({ effect: "approve", source: "rule" });
    expect(refund.redacted).toBe(true);
    expect(entries[0]!.redacted).toBe(false);
  });

  it("skips blank lines and names the line of a bad record", async () => {
    const ok = await tempLog(['{"tool":"kb.search","args":{},"decision":{"effect":"allow"}}', "", "   "]);
    expect(await loadAuditLog(ok)).toHaveLength(1);

    const notJson = await tempLog(["{nope"]);
    await expect(loadAuditLog(notJson)).rejects.toThrow(/audit\.jsonl:1: not JSON/);

    const noDecision = await tempLog([{ tool: "kb.search", args: {} }, { tool: "kb.search", args: {}, decision: { effect: "maybe" } }]);
    await expect(loadAuditLog(noDecision)).rejects.toThrow(/audit\.jsonl:1: expected an audit record/);
  });
});

describe("simulate", () => {
  it("reports calls whose effect changes and counts each transition", async () => {
    const entries = await loadAuditLog("examples/support-agent.audit.jsonl");
    const sim = simulate(proposed, entries);
    expect(sim.replayed).toBe(7);
    expect(sim.skipped).toBe(1);
    expect(sim.changes.map((c) => [c.entry.line, c.entry.recorded.effect, c.now.effect])).toEqual([[3, "deny", "approve"]]);
    expect(sim.changes[0]!.now.rule?.id).toBe("refund-small");
    expect(sim.transitions).toEqual({ "deny->approve": 1 });
  });

  it("finds nothing to report when the policy is the one that wrote the log", async () => {
    const sim = simulate(current, await loadAuditLog("examples/support-agent.audit.jsonl"));
    expect(sim.changes).toEqual([]);
    expect(sim.transitions).toEqual({});
  });

  it("does not replay rate-limit or budget decisions as changes", async () => {
    const path = await tempLog([
      { tool: "email.send", args: { to: "a@b.c" }, decision: { effect: "deny", source: "rate_limit" } },
      { tool: "kb.search", args: {}, decision: { effect: "deny", source: "budget" } },
      { tool: "kb.search", args: {}, decision: { effect: "deny", source: "rule" } },
    ]);
    const sim = simulate(current, await loadAuditLog(path));
    expect(sim.skipped).toBe(2);
    expect(sim.replayed).toBe(1);
    expect(sim.changes.map((c) => `${c.entry.recorded.effect}->${c.now.effect}`)).toEqual(["deny->allow"]);
  });
});

describe("tool-policy simulate", () => {
  async function run(...argv: string[]) {
    const lines: string[] = [];
    const code = await main(argv, (s) => lines.push(s), (s) => lines.push(s));
    return { code, text: lines.join("\n") };
  }

  it("prints a Markdown table of the calls that would change, and exits 1 under --strict", async () => {
    const r = await run("simulate", "examples/support-agent.proposed.yaml", "examples/support-agent.audit.jsonl");
    expect(r.code).toBe(0);
    expect(r.text).toContain("1 of 7 recorded calls would decide differently (1 decided by a rate limit or budget, not replayed)");
    expect(r.text).toContain("| 2026-12-20T10:02:11.000Z | `billing.issueRefund` | `{\"amount\":350,\"currency\":\"EUR\"}` |");
    expect(r.text).toContain("| deny | **approve** |");
    expect(r.text).toContain("deny → approve: 1");
    expect(r.text).not.toContain("redacted arguments replay");

    const strict = await run("simulate", "examples/support-agent.proposed.yaml", "examples/support-agent.audit.jsonl", "--strict");
    expect(strict.code).toBe(1);
  });

  it("says so when nothing changes, and warns when a changed call has redacted arguments", async () => {
    const same = await run("simulate", "policies/support-agent.yaml", "examples/support-agent.audit.jsonl");
    expect(same.code).toBe(0);
    expect(same.text).toBe("No decision changes across 7 recorded calls (1 decided by a rate limit or budget, not replayed).");

    const path = await tempLog([
      { time: "2026-12-01T00:00:00.000Z", tool: "billing.issueRefund", args: { amount: 300, currency: "USD", card: "[redacted]" }, decision: { effect: "deny", source: "rule" } },
    ]);
    const r = await run("simulate", "examples/support-agent.proposed.yaml", path);
    expect(r.text).toContain("`{\"amount\":300,\"currency\":\"USD\",\"card\":\"[redacted]\"}` ⚠ |");
    expect(r.text).toContain('⚠ redacted arguments replay as the string "[redacted]"');
  });

  it("needs a policy and a log", async () => {
    const r = await run("simulate", "policies/support-agent.yaml");
    expect(r.code).toBe(1);
    expect(r.text).toContain("Usage: tool-policy simulate <policy.yaml> <audit.jsonl> [--strict]");
  });
});
