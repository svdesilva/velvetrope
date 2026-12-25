import { describe, expect, it } from "vitest";
import { rememberApprovals } from "../src/approvals.js";
import { type Decision, Engine, type ToolCall } from "../src/engine.js";
import { guard } from "../src/guard.js";
import { loadPolicy } from "../src/policy.js";

const policy = await loadPolicy("policies/support-agent.yaml");
const decision: Decision = { effect: "approve", source: "rule", reason: "ask", rule: { index: 1, id: "refund-small" }, approvers: ["support-lead"] };
const refund = (args: Record<string, unknown>, context: Record<string, unknown> = { sessionId: "s1" }): ToolCall => ({
  tool: "billing.issueRefund",
  args,
  context,
});

function counting(answer: () => boolean = () => true) {
  let asked = 0;
  const hook = rememberApprovals(() => (asked++, answer()), { calls: 3 });
  return { hook, asked: () => asked };
}

describe("rememberApprovals", () => {
  it("asks once and covers the next calls with the same arguments", async () => {
    const { hook, asked } = counting();
    const call = refund({ amount: 50, currency: "USD" });
    expect(await hook(call, decision)).toBe(true);
    expect(await hook(call, decision)).toBe(true);
    expect(await hook(call, decision)).toBe(true);
    expect(asked()).toBe(1);
    expect(hook.size).toBe(0);
    await hook(call, decision);
    expect(asked()).toBe(2);
  });

  it("asks again when the arguments differ, whatever their key order", async () => {
    const { hook, asked } = counting();
    await hook(refund({ amount: 50, currency: "USD" }), decision);
    await hook(refund({ currency: "USD", amount: 50 }), decision);
    expect(asked()).toBe(1);
    await hook(refund({ amount: 60, currency: "USD" }), decision);
    expect(asked()).toBe(2);
  });

  it("never remembers a no", async () => {
    let yes = false;
    const { hook, asked } = counting(() => yes);
    const call = refund({ amount: 50, currency: "USD" });
    expect(await hook(call, decision)).toBe(false);
    expect(await hook(call, decision)).toBe(false);
    expect(asked()).toBe(2);
    yes = true;
    expect(await hook(call, decision)).toBe(true);
    expect(await hook(call, decision)).toBe(true);
    expect(asked()).toBe(3);
  });

  it("expires after the ttl", async () => {
    let t = 1_000;
    let asked = 0;
    const hook = rememberApprovals(() => (asked++, true), { ttl: "10m", now: () => t });
    const call = refund({ amount: 50, currency: "USD" });
    await hook(call, decision);
    t += 9 * 60_000;
    await hook(call, decision);
    expect(asked).toBe(1);
    t += 2 * 60_000;
    await hook(call, decision);
    expect(asked).toBe(2);
    expect(hook.size).toBe(1);
  });

  it("scopes by chosen argument paths, by tool, per user or globally", async () => {
    let asked = 0;
    const byAccount = rememberApprovals(() => (asked++, true), { calls: 10, scope: ["args.accountId"] });
    await byAccount(refund({ accountId: "a1", amount: 10 }), decision);
    await byAccount(refund({ accountId: "a1", amount: 20 }), decision);
    expect(asked).toBe(1);
    await byAccount(refund({ accountId: "a2", amount: 20 }), decision);
    expect(asked).toBe(2);

    asked = 0;
    const byTool = rememberApprovals(() => (asked++, true), { calls: 10, scope: "tool" });
    await byTool(refund({ amount: 10 }), decision);
    await byTool(refund({ amount: 999 }), decision);
    expect(asked).toBe(1);
    await byTool({ tool: "email.send", args: {}, context: { sessionId: "s1" } }, decision);
    expect(asked).toBe(2);

    asked = 0;
    const perSession = rememberApprovals(() => (asked++, true), { calls: 10 });
    await perSession(refund({ amount: 10 }, { sessionId: "s1" }), decision);
    await perSession(refund({ amount: 10 }, { sessionId: "s2" }), decision);
    expect(asked).toBe(2);

    asked = 0;
    const perUser = rememberApprovals(() => (asked++, true), { calls: 10, per: "user" });
    await perUser(refund({ amount: 10 }, { sessionId: "s1", userId: "u1" }), decision);
    await perUser(refund({ amount: 10 }, { sessionId: "s2", userId: "u1" }), decision);
    expect(asked).toBe(1);

    asked = 0;
    const global = rememberApprovals(() => (asked++, true), { calls: 10, per: "global" });
    await global(refund({ amount: 10 }, { sessionId: "s1", userId: "u1" }), decision);
    await global(refund({ amount: 10 }, { sessionId: "s2", userId: "u2" }), decision);
    expect(asked).toBe(1);
  });

  it("keeps approvals apart by the rule that asked", async () => {
    let asked = 0;
    const hook = rememberApprovals(() => (asked++, true), { calls: 10 });
    const call = refund({ amount: 10 });
    await hook(call, decision);
    await hook(call, { ...decision, rule: { index: 7, id: "other" } });
    expect(asked).toBe(2);
  });

  it("hands back object answers unchanged, so audit fields follow the covered calls", async () => {
    const hook = rememberApprovals(async () => ({ approved: true, by: "U123" }), { calls: 2 });
    const call = refund({ amount: 10 });
    expect(await hook(call, decision)).toEqual({ approved: true, by: "U123" });
    expect(await hook(call, decision)).toEqual({ approved: true, by: "U123" });
    const no = rememberApprovals(async () => ({ approved: false }), { calls: 2 });
    await no(call, decision);
    expect(no.size).toBe(0);
  });

  it("can be cleared, for everything or one tool", async () => {
    let asked = 0;
    const hook = rememberApprovals(() => (asked++, true), { calls: 10 });
    await hook(refund({ amount: 10 }), decision);
    await hook({ tool: "email.send", args: { to: "a@b.c" }, context: { sessionId: "s1" } }, decision);
    expect(hook.size).toBe(2);
    hook.clear("email.send");
    expect(hook.size).toBe(1);
    await hook(refund({ amount: 10 }), decision);
    expect(asked).toBe(2);
    hook.clear();
    expect(hook.size).toBe(0);
    await hook(refund({ amount: 10 }), decision);
    expect(asked).toBe(3);
  });

  it("rejects options that would remember nothing or forever", () => {
    expect(() => rememberApprovals(() => true)).toThrow(/needs calls, ttl or both/);
    expect(() => rememberApprovals(() => true, { calls: 0 })).toThrow(/positive integer/);
    expect(() => rememberApprovals(() => true, { calls: 1.5 })).toThrow(/positive integer/);
    expect(() => rememberApprovals(() => true, { ttl: 0 })).toThrow(/ttl must be positive/);
    expect(() => rememberApprovals(() => true, { ttl: "soon" })).toThrow(/Not a duration/);
    expect(rememberApprovals(() => true, { calls: 1 }).size).toBe(0);
  });

  it("works as guard()'s onApprove", async () => {
    let asked = 0;
    let refunds = 0;
    const onApprove = rememberApprovals(() => (asked++, true), { calls: 2, ttl: "1h" });
    const tools = guard(new Engine(policy), { "billing.issueRefund": async () => ++refunds }, { context: { sessionId: "s1" }, onApprove });
    await tools["billing.issueRefund"]({ amount: 50, currency: "USD" } as never);
    await tools["billing.issueRefund"]({ amount: 50, currency: "USD" } as never);
    await tools["billing.issueRefund"]({ amount: 50, currency: "USD" } as never);
    expect(refunds).toBe(3);
    expect(asked).toBe(2);
  });
});
