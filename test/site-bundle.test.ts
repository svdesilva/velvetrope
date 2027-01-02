/**
 * The playground runs site/engine.js, an esbuild bundle of the library. These tests
 * build that bundle and check it decides exactly as the library does on the repo's
 * own policies, test files and sample calls.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildSiteEngine } from "../scripts/build-site.js";
import { Engine, type ToolCall } from "../src/engine.js";
import { loadPolicy, type Policy } from "../src/policy.js";
import { coverage, loadCalls, loadCases, runCases } from "../src/testing.js";

const SUITES = [
  { policy: "policies/support-agent.yaml", tests: "policies/support-agent.test.yaml" },
  { policy: "policies/coding-agent.yaml", tests: "policies/coding-agent.test.yaml" },
  { policy: "examples/support-agent.proposed.yaml", tests: "policies/support-agent.test.yaml" },
];

let site: any;
let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "velvetrope-site-"));
  const out = await buildSiteEngine(join(dir, "engine.js"));
  site = await import(pathToFileURL(out).href);
}, 60_000);

afterAll(() => rm(dir, { recursive: true, force: true }));

describe("browser bundle", () => {
  it("embeds the example policies and test files verbatim", async () => {
    expect(site.EXAMPLES.map((e: { key: string }) => e.key)).toEqual(["support-agent", "coding-agent", "support-proposed"]);
    for (const [i, s] of SUITES.entries()) {
      expect(site.EXAMPLES[i].policy).toBe(await readFile(s.policy, "utf8"));
      expect(site.EXAMPLES[i].tests).toBe(await readFile(s.tests, "utf8"));
    }
  });

  for (const s of SUITES) {
    it(`agrees with the library on ${s.policy}`, async () => {
      const lib = await loadPolicy(s.policy);
      const checked = site.checkPolicy(await readFile(s.policy, "utf8"));
      expect(checked.ok).toBe(true);
      const policy: Policy = checked.policy;
      expect(policy).toEqual(stripSources(lib));

      const cases = await loadCases(s.tests);
      expect(site.parseCasesYaml(await readFile(s.tests, "utf8"))).toEqual(cases);
      expect(site.runCases(policy, cases)).toEqual(runCases(lib, cases));
      expect(site.coverage(policy, cases)).toEqual(coverage(lib, cases));

      const calls: ToolCall[] = [...cases.map((c) => c.call as ToolCall), ...(await loadCalls("examples/calls.jsonl"))];
      const a = new Engine(lib, { now: () => 0 });
      const b = new site.Engine(policy, { now: () => 0 });
      for (const call of calls) {
        expect(b.trace(call)).toEqual(a.trace(call));
        expect(b.usage(call)).toEqual(a.usage(call));
        expect(b.decide(call)).toEqual(a.decide(call));
      }
    });
  }

  it("reports the same validation issues as the library, pointed at lines", async () => {
    const text = (await readFile("policies/support-agent.yaml", "utf8")).replace("effect: approve", "effect: maybe");
    const checked = site.checkPolicy(text);
    expect(checked.ok).toBe(false);
    expect(checked.issues[0]).toMatchObject({ path: "rules.1.effect", line: text.split("\n").findIndex((l) => l.includes("effect: maybe")) + 1 });
    expect(checked.issues[0].message).toMatch(/Expected 'allow' \| 'deny' \| 'approve'/);
  });
});

function stripSources(p: Policy): Policy {
  const { ruleSources: _, ...rest } = p;
  return rest as Policy;
}
