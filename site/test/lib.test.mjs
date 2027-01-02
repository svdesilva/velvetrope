import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeShare, describeCondition, encodeShare, exampleCalls, explainRows, meters, parseObject, show } from "../lib.js";

test("describes conditions in words", () => {
  assert.equal(describeCondition({ gt: 0, lte: 200 }), "> 0 and ≤ 200");
  assert.equal(describeCondition({ in: ["USD", "EUR"] }), 'is one of "USD", "EUR"');
  assert.equal(describeCondition({ exists: false }), "is absent");
  assert.equal(describeCondition(true), "is true");
  assert.equal(show(undefined), "missing");
});

test("explains every rule against the engine's trace", () => {
  const policy = {
    default: "deny",
    rules: [
      { id: "small", tool: "pay", effect: "approve", when: { "args.amount": { lte: 200 } } },
      { id: "big", tool: "pay", effect: "deny" },
      { id: "shell", tool: ["shell.*"], effect: "deny" },
    ],
  };
  const trace = [
    { index: 0, id: "small", toolMatched: true, conditions: [{ path: "args.amount", value: 900, held: false }], matched: false },
    { index: 1, id: "big", toolMatched: true, conditions: [], matched: true },
    { index: 2, id: "shell", toolMatched: false, conditions: [], matched: false },
  ];
  const rows = explainRows(policy, trace, { effect: "deny", source: "rule", rule: { index: 1, id: "big" } });
  assert.deepEqual(rows.map((r) => r.status), ["condition", "decides", "tool"]);
  assert.equal(rows[0].detail, "args.amount is 900, needs ≤ 200");
  assert.equal(rows[2].detail, "Tool does not match shell.*.");

  const limited = explainRows(policy, trace, { effect: "deny", source: "rate_limit", rule: { index: 1 } });
  assert.equal(limited[1].status, "limited");
});

test("marks later matching rules as unreached", () => {
  const policy = { rules: [{ id: "a", tool: "x", effect: "allow" }, { id: "b", tool: "x", effect: "deny" }] };
  const trace = [0, 1].map((index) => ({ index, toolMatched: true, conditions: [], matched: true }));
  assert.deepEqual(explainRows(policy, trace, { effect: "allow", source: "rule" }).map((r) => r.status), ["decides", "unreached"]);
});

test("parses JSON object fields with clear errors", () => {
  assert.deepEqual(parseObject("  ", "Arguments"), { value: {} });
  assert.deepEqual(parseObject('{"a":1}', "Arguments"), { value: { a: 1 } });
  assert.match(parseObject("[1]", "Arguments").error, /must be a JSON object/);
  assert.match(parseObject("{a:1}", "Context").error, /^Context is not valid JSON/);
});

test("turns usage into meters", () => {
  const out = meters({ limit: { rule: { index: 0, id: "reads" }, used: 3, calls: 60, perMs: 60000, scope: "session" }, budget: { used: 3, max: 100 } }, (ms) => (ms === 60000 ? "minute" : `${ms} ms`));
  assert.equal(out[0].note, "3 of 60 per minute, for this session");
  assert.equal(out[1].note, "3 of 100 calls this session");
  assert.deepEqual(meters({}, String), []);
});

test("offers each distinct test call once", () => {
  const call = { tool: "email.send", args: { to: "a@b.test" } };
  assert.equal(exampleCalls([{ name: "one", call }, { name: "two", call }, { name: "three", call: { tool: "x" } }]).length, 2);
});

test("share links round-trip and stay URL-safe", async () => {
  const state = { policy: "version: 2\nname: é\n".repeat(50), tests: "cases: []", call: { tool: "a", args: { n: 1 } } };
  const encoded = await encodeShare(state);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  assert.ok(encoded.length < JSON.stringify(state).length / 3, "compressed");
  assert.deepEqual(await decodeShare(encoded), state);
  await assert.rejects(decodeShare(await encodeShare({ nope: 1 })), /does not contain a policy/);
});

test("formats waits for people", async () => {
  const { formatWait } = await import("../lib.js");
  assert.equal(formatWait(0), "0 s");
  assert.equal(formatWait(44_200), "45 s");
  assert.equal(formatWait(725_000), "12 min 5 s");
  assert.equal(formatWait(3_599_400), "1 h");
  assert.equal(formatWait(3_700_000), "1 h 2 min");
});
