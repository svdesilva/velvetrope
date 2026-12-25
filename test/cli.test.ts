import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";

async function run(...argv: string[]) {
  const lines: string[] = [];
  const code = await main(argv, (s) => lines.push(s), (s) => lines.push(s));
  return { code, text: lines.join("\n") };
}

describe("cli", () => {
  it("runs the example policy tests", async () => {
    const r = await run("test", "policies/support-agent.yaml", "policies/support-agent.test.yaml");
    expect(r.code).toBe(0);
    expect(r.text).toContain("10 passed, 0 failed");
    expect((await run("test", "policies/coding-agent.yaml", "policies/coding-agent.test.yaml")).code).toBe(0);
  });

  it("explains a decision rule by rule", async () => {
    const r = await run("explain", "policies/support-agent.yaml", "billing.issueRefund", "--args", '{"amount":900,"currency":"USD"}');
    expect(r.text).toContain("DENY  Refunds over 200");
    expect(r.text).toContain("✗ args.amount = 900");
    expect(r.text).toContain("→ rule 3 refund-large");
  });

  it("diffs a proposed policy against a set of calls", async () => {
    const r = await run("diff", "policies/support-agent.yaml", "examples/support-agent.proposed.yaml", "examples/calls.jsonl");
    expect(r.text).toContain("2 of 8 calls change");
    expect(r.text).toContain("| deny | **approve** |");
  });

  it("reports rule coverage and fails under --strict when a rule is unreached", async () => {
    const r = await run("coverage", "policies/support-agent.yaml", "policies/support-agent.test.yaml", "--strict");
    expect(r.code).toBe(0);
    expect(r.text).toContain("5 of 5 rules reached by 10 cases");
    expect(r.text).toContain("calendar.createEvent  (tools nobody listed are denied)");

    const partial = await run("coverage", "policies/coding-agent.yaml", "policies/support-agent.test.yaml", "--strict");
    expect(partial.code).toBe(1);
    expect(partial.text).toContain("0 of 6 rules reached");
    expect(partial.text).toContain("✗ rule 1 no-secrets  no case reaches it");
    expect((await run("coverage", "policies/coding-agent.yaml", "policies/support-agent.test.yaml")).code).toBe(0);
  });

  it("shows which file each rule came from when a policy extends another", async () => {
    const v = await run("validate", "examples/extends/data-team.yaml");
    expect(v.text).toContain("4 rules, default deny, merged from examples/extends/org-baseline.yaml, examples/extends/data-team.yaml");

    const r = await run("explain", "examples/extends/data-team.yaml", "fs.read", "--args", '{"path":"./notes.md"}');
    expect(r.text).toContain("ALLOW");
    expect(r.text).toContain('rule 1 no-secrets  ✗ args.path = "./notes.md"  [examples/extends/org-baseline.yaml]');
    expect(r.text).toContain("→ rule 3 warehouse-reads  [examples/extends/data-team.yaml]");
    expect(r.text).toContain("rules 1-2  examples/extends/org-baseline.yaml");
    expect(r.text).toContain("rules 3-4  examples/extends/data-team.yaml");

    const plain = await run("explain", "policies/support-agent.yaml", "kb.search");
    expect(plain.text).not.toContain("Rule order");
  });

  it("fails clearly on a bad file", async () => {
    const r = await run("validate", "nope.yaml");
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/ENOENT|no such file/);
  });

  it("needs a policy and a server command for mcp-proxy", async () => {
    const r = await run("mcp-proxy", "--policy", "policies/support-agent.yaml");
    expect(r.code).toBe(1);
    expect(r.text).toContain("Usage: tool-policy mcp-proxy --policy <policy.yaml> -- <server command>");
    expect((await run("mcp-proxy", "--", "node", "server.js")).code).toBe(1);
  });
});

describe("cli --json", () => {
  it("prints an explain decision and trace as JSON", async () => {
    const r = await run("explain", "policies/support-agent.yaml", "billing.issueRefund", "--args", '{"amount":900,"currency":"USD"}', "--json");
    expect(r.code).toBe(0);
    const j = JSON.parse(r.text) as { call: unknown; decision: { effect: string; rule: { id: string } }; trace: { id?: string; matched: boolean; conditions: unknown[] }[]; origins?: unknown };
    expect(j.call).toEqual({ tool: "billing.issueRefund", args: { amount: 900, currency: "USD" }, context: {} });
    expect(j.decision).toMatchObject({ effect: "deny", source: "rule", rule: { index: 2, id: "refund-large" } });
    expect(j.trace).toHaveLength(5);
    expect(j.trace[1]).toMatchObject({ id: "refund-small", matched: false, conditions: [{ path: "args.amount", value: 900, held: false }, { path: "args.currency", held: true }] });
    expect(j.trace[2]).toMatchObject({ id: "refund-large", matched: true });
    expect(j.origins).toBeUndefined();
  });

  it("adds the source file of each rule when a policy extends another", async () => {
    const r = await run("explain", "examples/extends/data-team.yaml", "fs.read", "--args", '{"path":"./.env"}', "--json");
    const j = JSON.parse(r.text) as { trace: { file: string }[]; origins: { file: string; from: number; to: number }[] };
    expect(j.trace[0]!.file).toBe("examples/extends/org-baseline.yaml");
    expect(j.origins).toEqual([
      { file: "examples/extends/org-baseline.yaml", from: 0, to: 1 },
      { file: "examples/extends/data-team.yaml", from: 2, to: 3 },
    ]);
  });

  it("prints test results as JSON and keeps the exit code", async () => {
    const ok = await run("test", "policies/support-agent.yaml", "policies/support-agent.test.yaml", "--json");
    expect(ok.code).toBe(0);
    const j = JSON.parse(ok.text) as { passed: number; failed: number; results: { name: string; passed: boolean; actual: { effect: string } }[] };
    expect(j.passed).toBe(10);
    expect(j.failed).toBe(0);
    expect(j.results[0]).toMatchObject({ name: "account lookups are allowed", passed: true, expected: "allow, rule reads", actual: { effect: "allow" } });

    const bad = await run("test", "policies/coding-agent.yaml", "policies/support-agent.test.yaml", "--json");
    expect(bad.code).toBe(1);
    expect((JSON.parse(bad.text) as { failed: number }).failed).toBeGreaterThan(0);
  });

  it("prints coverage and diff as JSON", async () => {
    const cov = await run("coverage", "policies/coding-agent.yaml", "policies/support-agent.test.yaml", "--json", "--strict");
    expect(cov.code).toBe(1);
    const c = JSON.parse(cov.text) as { cases: number; default: string; rules: unknown[]; unreached: unknown[]; defaultOnly: { tool: string }[] };
    expect(c.cases).toBe(10);
    expect(c.default).toBe("deny");
    expect(c.rules).toHaveLength(6);
    expect(c.unreached).toHaveLength(6);
    expect(c.defaultOnly.map((t) => t.tool)).toContain("calendar.createEvent");

    const diff = await run("diff", "policies/support-agent.yaml", "examples/support-agent.proposed.yaml", "examples/calls.jsonl", "--json");
    expect(diff.code).toBe(0);
    const d = JSON.parse(diff.text) as { calls: number; changed: number; changes: { call: { tool: string }; before: { effect: string }; after: { effect: string } }[] };
    expect(d.calls).toBe(8);
    expect(d.changed).toBe(2);
    expect(d.changes[0]).toMatchObject({ call: { tool: "billing.issueRefund" }, before: { effect: "deny" }, after: { effect: "approve" } });
  });
});
