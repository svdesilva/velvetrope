import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lint, loadTools, patternCovers, shadows } from "../src/lint.js";
import { parsePolicy, type Rule } from "../src/policy.js";

const policy = (rules: unknown[], extra: Record<string, unknown> = {}) => parsePolicy({ version: 2, name: "t", rules, ...extra });
const codes = (rules: unknown[], extra: Record<string, unknown> = {}, tools?: string[]) =>
  lint(policy(rules, extra), tools ? { tools } : {}).map((f) => `${f.severity}:${f.code}${f.rule ? `@${f.rule.index + 1}` : ""}`);

describe("patternCovers", () => {
  it("is subsumption between tool globs", () => {
    expect(patternCovers("*", "crm.lookup*")).toBe(true);
    expect(patternCovers("crm.*", "crm.lookup*")).toBe(true);
    expect(patternCovers("crm.lookup*", "crm.*")).toBe(false);
    expect(patternCovers("crm.lookup*", "crm.lookupAccount")).toBe(true);
    expect(patternCovers("crm.lookupAccount", "crm.lookup*")).toBe(false);
    expect(patternCovers("a*c", "a*b*c")).toBe(true);
    expect(patternCovers("a*b*c", "a*c")).toBe(false);
    expect(patternCovers("*x", "*")).toBe(false);
    expect(patternCovers("x*y*", "x*z")).toBe(false);
    expect(patternCovers("fs.read", "fs.read")).toBe(true);
    expect(patternCovers("fs.read", "fs.reads")).toBe(false);
  });
});

describe("shadows", () => {
  const rule = (r: Partial<Rule> & { tool: Rule["tool"] }): Rule => ({ effect: "allow", ...r });

  it("needs every later pattern covered and no extra condition on the earlier rule", () => {
    expect(shadows(rule({ tool: "crm.*" }), rule({ tool: ["crm.lookup", "crm.get*"] }))).toBe(true);
    expect(shadows(rule({ tool: "crm.*" }), rule({ tool: ["crm.lookup", "orders.get"] }))).toBe(false);
    expect(shadows(rule({ tool: "pay", when: { "args.amount": { gt: 100 } } }), rule({ tool: "pay" }))).toBe(false);
    expect(shadows(rule({ tool: "pay" }), rule({ tool: "pay", when: { "args.amount": { gt: 100 } } }))).toBe(true);
  });

  it("compares conditions as written, with a bare value meaning eq", () => {
    expect(shadows(rule({ tool: "pay", when: { "args.currency": "USD" } }), rule({ tool: "pay", when: { "args.currency": { eq: "USD" } } }))).toBe(true);
    expect(shadows(rule({ tool: "pay", when: { "args.amount": { gt: 0, lte: 200 } } }), rule({ tool: "pay", when: { "args.amount": { lte: 200, gt: 0 } } }))).toBe(true);
    expect(shadows(rule({ tool: "pay", when: { "args.amount": { lt: 200 } } }), rule({ tool: "pay", when: { "args.amount": { lt: 100 } } }))).toBe(false);
  });
});

describe("lint", () => {
  it("passes a sensible policy", () => {
    expect(codes([{ id: "writes", tool: "crm.update", effect: "deny", reason: "no" }, { id: "reads", tool: "crm.*", effect: "allow" }])).toEqual([]);
  });

  it("flags a rule shadowed by an earlier broader one, naming both", () => {
    const findings = lint(
      policy([
        { id: "small", tool: "billing.issueRefund", effect: "approve", approvers: ["lead"], when: { "args.amount": { lte: 200 } } },
        { id: "any", tool: "billing.*", effect: "allow" },
        { id: "large", tool: "billing.issueRefund", effect: "deny", reason: "finance queue", when: { "args.amount": { gt: 200 } } },
      ]),
    );
    expect(findings).toEqual([
      { severity: "error", code: "shadowed", rule: { index: 2, id: "large" }, message: "rule 3 large can never match: rule 2 any matches every call it would" },
    ]);
  });

  it("flags an allow-all rule and a default of allow", () => {
    expect(codes([{ tool: "*", effect: "allow" }], { default: "allow" })).toEqual(["warning:default-allow", "warning:allow-all@1"]);
    expect(codes([{ tool: "*", effect: "allow", when: { "context.roles": { contains: "admin" } } }])).toEqual([]);
  });

  it("flags deny rules without a reason and approve rules without approvers", () => {
    expect(codes([{ id: "x", tool: "shell.*", effect: "deny" }, { tool: "git.push", effect: "approve" }])).toEqual([
      "warning:deny-without-reason@1",
      "warning:approve-without-approvers@2",
    ]);
  });

  it("checks rules against a list of known tools", () => {
    const rules = [{ tool: "crm.lookup*", effect: "allow" }, { tool: "shel.*", effect: "deny", reason: "typo" }];
    expect(codes(rules, {}, ["crm.lookupAccount", "shell.run", "email.send"])).toEqual(["warning:unknown-tool@2", "warning:unlisted-tool", "warning:unlisted-tool"]);
    expect(lint(policy(rules), { tools: ["email.send"] }).at(-1)?.message).toBe("email.send is decided only by the default (deny); no rule mentions it");
    expect(codes(rules, {}, ["crm.lookupAccount", "shel.run"])).toEqual([]);
    expect(codes(rules, {}, [])).toEqual([]);
  });

  it("reads tool lists as JSON names, an MCP tools/list result, or one per line", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tool-policy-lint-"));
    await writeFile(join(dir, "names.json"), JSON.stringify(["a.one", "b.two"]));
    await writeFile(join(dir, "mcp.json"), JSON.stringify({ tools: [{ name: "a.one", inputSchema: {} }, { name: "b.two" }] }));
    await writeFile(join(dir, "names.txt"), "# tools\na.one\n\nb.two  # second\n");
    await writeFile(join(dir, "bad.json"), JSON.stringify({ tools: [{ title: "no name" }] }));
    for (const f of ["names.json", "mcp.json", "names.txt"]) expect(await loadTools(join(dir, f))).toEqual(["a.one", "b.two"]);
    await expect(loadTools(join(dir, "bad.json"))).rejects.toThrow(/every tool needs a name/);
  });
});
