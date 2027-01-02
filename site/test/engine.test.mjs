// Checks the built bundle (npm run site:build) that the page loads. Parity with the
// library on every example is covered by test/site-bundle.test.ts in the main suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPolicy, EXAMPLES, locate } from "../engine.js";

test("every embedded example is a valid policy with test cases", () => {
  assert.ok(EXAMPLES.length >= 2);
  for (const e of EXAMPLES) {
    assert.equal(checkPolicy(e.policy).ok, true, e.key);
    assert.match(e.tests, /^cases:/m, e.key);
  }
});

const POLICY = `version: 2
name: t
rules:
  - id: pay
    tool: pay
    effect: allow
    when:
      args.amount: { lte: 200 }
`;

test("locates issue paths, including when keys that contain dots", () => {
  assert.equal(locate(POLICY, "rules.0.effect"), 6);
  assert.equal(locate(POLICY, "rules.0.when.args.amount"), 8);
  assert.equal(locate(POLICY, "rules.0.when.args.amount.lte"), 8);
  assert.equal(locate(POLICY, "rules.0.missing"), 4, "falls back to the nearest parent");
  assert.equal(locate(POLICY, "(root)"), 1);
});

test("reports schema, regex and YAML errors with lines", () => {
  const bad = checkPolicy(POLICY.replace("effect: allow", "effect: perhaps"));
  assert.equal(bad.ok, false);
  assert.deepEqual([bad.issues[0].path, bad.issues[0].line], ["rules.0.effect", 6]);

  const regex = checkPolicy(POLICY.replace("{ lte: 200 }", '{ matches: "(" }'));
  assert.deepEqual([regex.issues[0].message, regex.issues[0].line], ["not a valid regular expression", 8]);

  const yaml = checkPolicy("version: 2\nname: [t\n");
  assert.equal(yaml.ok, false);
  assert.equal(yaml.issues[0].line, 3);

  const ext = checkPolicy("version: 2\nname: t\nextends: ./base.yaml\n");
  assert.equal(ext.issues[0].path, "extends");
});
