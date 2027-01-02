/**
 * The browser entry for the policy playground. `npm run site:build` bundles this file,
 * and through it the library's real engine, policy parser and test runner, into
 * site/engine.js. Nothing here re-implements a decision: it only adapts file-free
 * inputs (YAML text) and locates validation errors in that text.
 */

import YAML, { isCollection, isNode } from "yaml";
import { Engine, formatMs } from "../src/engine.js";
import { parseDuration, parsePolicyYaml, type Policy, PolicyError } from "../src/policy.js";
import { coverage, parseCasesYaml, runCases } from "../src/testing.js";

export { coverage, Engine, formatMs, parseCasesYaml, parseDuration, parsePolicyYaml, PolicyError, runCases };

export interface Example {
  key: string;
  title: string;
  blurb: string;
  policy: string;
  tests: string;
}

declare const __EXAMPLES__: Example[];
/** The repository's example policies and their test files, embedded at build time. */
export const EXAMPLES: Example[] = typeof __EXAMPLES__ === "undefined" ? [] : __EXAMPLES__;

export interface Issue {
  /** Dotted path inside the document, or "(root)". */
  path: string;
  message: string;
  /** 1-based line in the YAML text the issue points at, when it can be found. */
  line?: number;
}

export type Checked = { ok: true; policy: Policy } | { ok: false; issues: Issue[] };

/** Parse and validate policy YAML with the library, then point each issue at a line. */
export function checkPolicy(text: string): Checked {
  try {
    return { ok: true, policy: parsePolicyYaml(text, "policy") };
  } catch (err) {
    if (!(err instanceof PolicyError)) throw err;
    const yamlError = /not valid YAML/.test(err.message);
    return {
      ok: false,
      issues: err.issues.map((raw) => {
        if (yamlError) {
          const m = /at line (\d+)/.exec(raw);
          const issue: Issue = { path: "(root)", message: raw.split("\n")[0]! };
          if (m) issue.line = Number(m[1]);
          return issue;
        }
        const cut = raw.indexOf(": ");
        const path = cut === -1 ? "(root)" : raw.slice(0, cut);
        const issue: Issue = { path, message: cut === -1 ? raw : raw.slice(cut + 2) };
        const line = locate(text, path);
        if (line !== undefined) issue.line = line;
        return issue;
      }),
    };
  }
}

/**
 * The line a dotted path such as `rules.2.when.args.amount` points at in YAML text.
 * Walks the document as far as the path exists and returns the deepest node found,
 * so a missing key points at its parent. `when` keys themselves contain dots.
 */
export function locate(text: string, path: string): number | undefined {
  let doc: YAML.Document.Parsed;
  try {
    doc = YAML.parseDocument(text);
  } catch {
    return undefined;
  }
  if (path === "(root)" || !doc.contents) return doc.contents?.range ? lineAt(text, doc.contents.range[0]) : undefined;
  const parts = path.split(".");
  let node: unknown = doc.contents;
  let at: number | undefined = isNode(node) && node.range ? node.range[0] : undefined;
  for (let i = 0; i < parts.length; i++) {
    if (!isCollection(node)) break;
    // A `when` map's keys are paths like args.amount: try the longest key first.
    let found = false;
    for (let j = parts.length; j > i; j--) {
      const key = parts.slice(i, j).join(".");
      const items = node.items as unknown[];
      const pair = items.find((it) => {
        if (!it || typeof it !== "object" || !("key" in it)) return false;
        const k = it.key;
        return (isNode(k) ? String((k as { value?: unknown }).value) : String(k)) === key;
      }) as { key: unknown; value: unknown } | undefined;
      const item = pair ?? (/^\d+$/.test(key) && j === i + 1 ? items[Number(key)] : undefined);
      if (item === undefined) continue;
      const keyNode = pair ? pair.key : item;
      const valueNode = pair ? pair.value : item;
      const anchor = isNode(keyNode) && keyNode.range ? keyNode.range[0] : isNode(valueNode) && valueNode.range ? valueNode.range[0] : undefined;
      if (anchor !== undefined) at = anchor;
      node = valueNode;
      i = j - 1;
      found = true;
      break;
    }
    if (!found) break;
  }
  return at === undefined ? undefined : lineAt(text, at);
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}
