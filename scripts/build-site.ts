/**
 * Bundle the real engine for the browser playground: site/engine.js.
 * Run with `npm run site:build`. Netlify runs the same command on deploy.
 */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The examples the playground offers, in order. Test files are shared where a policy is a proposed change. */
const EXAMPLES = [
  { key: "support-agent", title: "Support agent", blurb: "Reads, refunds with a human in the loop, rate-limited email.", policy: "policies/support-agent.yaml", tests: "policies/support-agent.test.yaml" },
  { key: "coding-agent", title: "Coding agent", blurb: "Workspace reads and writes, a command allowlist, approval before anything leaves the machine.", policy: "policies/coding-agent.yaml", tests: "policies/coding-agent.test.yaml" },
  { key: "support-proposed", title: "Proposed change", blurb: "The support policy with a higher refund ceiling and a new calendar rule, against the old tests.", policy: "examples/support-agent.proposed.yaml", tests: "policies/support-agent.test.yaml" },
];

/**
 * policy.ts and testing.ts import node:fs and node:path for loadPolicy and loadCases,
 * which the browser never calls. Replace those modules with stubs that say so.
 */
const nodeStubs: Plugin = {
  name: "node-stubs",
  setup(b) {
    b.onResolve({ filter: /^node:/ }, (args) => ({ path: args.path, namespace: "node-stub" }));
    b.onLoad({ filter: /.*/, namespace: "node-stub" }, (args) => ({
      contents: ["readFile", "dirname", "relative", "resolve"]
        .map((n) => `export function ${n}() { throw new Error(${JSON.stringify(`${args.path} is not available in the browser`)}); }`)
        .join("\n"),
      loader: "js",
    }));
  },
};

export async function buildSiteEngine(outfile = join(root, "site", "engine.js")): Promise<string> {
  const examples = await Promise.all(
    EXAMPLES.map(async (e) => ({
      key: e.key,
      title: e.title,
      blurb: e.blurb,
      policy: await readFile(join(root, e.policy), "utf8"),
      tests: await readFile(join(root, e.tests), "utf8"),
    })),
  );
  await build({
    entryPoints: [join(root, "scripts", "site-engine.ts")],
    outfile,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    define: { __EXAMPLES__: JSON.stringify(examples) },
    plugins: [nodeStubs],
    logLevel: "warning",
  });
  return outfile;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = await buildSiteEngine();
  console.log(`built ${out}`);
}
