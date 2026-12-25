import { describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { Engine } from "../src/engine.js";
import { loadPolicy, parsePolicy } from "../src/policy.js";
import { describe as describeCondition, whyNot } from "../src/whynot.js";

const support = new Engine(await loadPolicy("policies/support-agent.yaml"));
const coding = new Engine(await loadPolicy("policies/coding-agent.yaml"));

describe("whyNot", () => {
  it("lists the conditions a refused call fails, in the rule's words", () => {
    const alts = whyNot(support, { tool: "billing.issueRefund", args: { amount: 900, currency: "USD" } });
    expect(alts).toEqual([
      {
        rule: { index: 1, id: "refund-small", effect: "approve" },
        unmet: [{ path: "args.amount", value: 900, want: "> 0 and <= 200" }],
      },
    ]);
  });

  it("covers every allow or approve rule that names the tool, with each failed path", () => {
    const alts = whyNot(support, { tool: "email.send", args: { to: "x", bcc: "y" } });
    expect(alts).toHaveLength(1);
    expect(alts[0]!.unmet).toEqual([
      { path: "args.to", value: "x", want: "matching /^[^@\\s]+@[^@\\s]+$/" },
      { path: "args.bcc", value: "y", want: "not set" },
    ]);
  });

  it("is empty when no allow or approve rule names the tool", () => {
    expect(whyNot(support, { tool: "shell.exec", args: { cmd: "ls" } })).toEqual([]);
    expect(whyNot(support, { tool: "calendar.createEvent" })).toEqual([]);
  });

  it("reports a rule that already matches but loses to an earlier deny, with that rule's held conditions", () => {
    expect(whyNot(coding, { tool: "git.push", args: { force: true } })).toEqual([
      {
        rule: { index: 5, id: "leaves-the-machine", effect: "approve" },
        unmet: [],
        blockedBy: { index: 4, id: "no-force", because: [{ path: "args.force", value: true }] },
      },
    ]);
    const unconditional = new Engine(
      parsePolicy({
        version: 2,
        name: "t",
        rules: [
          { id: "never", tool: "x", effect: "deny" },
          { id: "small", tool: "x", effect: "allow", when: { "args.n": { lt: 5 } } },
        ],
      }),
    );
    expect(whyNot(unconditional, { tool: "x", args: { n: 9 } })).toEqual([
      {
        rule: { index: 1, id: "small", effect: "allow" },
        unmet: [{ path: "args.n", value: 9, want: "< 5" }],
        blockedBy: { index: 0, id: "never", because: [] },
      },
    ]);
  });

  it("does not call a deny rule a blocker when it conditions on a path that would change", () => {
    const alts = whyNot(coding, { tool: "fs.write", args: { path: "/tmp/id_rsa" } });
    expect(alts).toEqual([
      {
        rule: { index: 2, id: "write-workspace", effect: "allow" },
        unmet: [{ path: "args.path", value: "/tmp/id_rsa", want: "matching /^(\\./|workspace/)/" }],
      },
    ]);
  });

  it("says nothing for a call that is not refused", () => {
    expect(whyNot(support, { tool: "crm.lookupAccount", args: { accountId: "a" } })).toEqual([]);
  });
});

describe("describe", () => {
  it("puts every operator into words, bounds from below first", () => {
    expect(describeCondition("USD")).toBe('= "USD"');
    expect(describeCondition(null)).toBe("= null");
    expect(describeCondition({ lte: 200, gt: 0 })).toBe("> 0 and <= 200");
    expect(describeCondition({ gte: 1, lt: 10 })).toBe(">= 1 and < 10");
    expect(describeCondition({ ne: "x", notIn: ["a", 1] })).toBe('!= "x" and not one of ["a", 1]');
    expect(describeCondition({ in: ["USD", "EUR"] })).toBe('one of ["USD", "EUR"]');
    expect(describeCondition({ contains: "scheduler" })).toBe('containing "scheduler"');
    expect(describeCondition({ exists: true })).toBe("set");
    expect(describeCondition({ eq: { a: 1 } })).toBe('= {"a":1}');
  });
});

describe("tool-policy explain", () => {
  async function run(...argv: string[]) {
    const lines: string[] = [];
    const code = await main(argv, (s) => lines.push(s), (s) => lines.push(s));
    return { code, text: lines.join("\n") };
  }

  it("ends a refusal with what would be allowed or approved instead", async () => {
    const r = await run("explain", "policies/support-agent.yaml", "billing.issueRefund", "--args", '{"amount":900,"currency":"USD"}');
    expect(r.text).toContain("Would be allowed or approved instead:\n  rule 2 refund-small (approve)  if args.amount > 0 and <= 200 (now 900)");

    const blocked = await run("explain", "policies/coding-agent.yaml", "git.push", "--args", '{"force":true}');
    expect(blocked.text).toContain("rule 6 leaves-the-machine (approve)  matches already; rule 5 no-force decides first because args.force = true");

    const none = await run("explain", "policies/support-agent.yaml", "shell.exec");
    expect(none.text).toContain("No allow or approve rule names shell.exec; no argument change would let it through.");
  });

  it("adds nothing to an allowed call", async () => {
    const r = await run("explain", "policies/support-agent.yaml", "kb.search");
    expect(r.text).toBe("ALLOW  kb.search is allowed by rule \"reads\".\n  → rule 1 reads");
  });
});
