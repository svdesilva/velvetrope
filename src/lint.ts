/**
 * Static checks on a policy: mistakes that validate fine but mean something other
 * than the author intended. Rule order is the usual culprit.
 */

import { readFile } from "node:fs/promises";
import { toolPattern } from "./match.js";
import type { Policy, Rule } from "./policy.js";

export type LintCode =
  /** An earlier rule matches every call this rule would, so it never decides anything. */
  | "shadowed"
  /** An allow rule for every tool with no conditions. */
  | "allow-all"
  /** The policy default is allow, so a tool nobody listed goes through. */
  | "default-allow"
  /** A deny rule without a reason; the agent only gets a generic refusal. */
  | "deny-without-reason"
  /** An approve rule that names nobody to ask. */
  | "approve-without-approvers"
  /** With a tool list: none of the rule's patterns matches a known tool. */
  | "unknown-tool"
  /** With a tool list: a known tool that no rule mentions, so the default decides it. */
  | "unlisted-tool";

export interface LintFinding {
  severity: "error" | "warning";
  code: LintCode;
  /** The rule concerned, when there is one. */
  rule?: { index: number; id?: string | undefined };
  message: string;
}

export interface LintOptions {
  /** The tools the agent actually has, for example from an MCP server's `tools/list`. */
  tools?: string[];
}

/**
 * Lint a loaded policy. An error is a rule that can never decide a call; a warning is
 * something that works but probably means more or less than the author intended.
 */
export function lint(policy: Policy, opts: LintOptions = {}): LintFinding[] {
  const out: LintFinding[] = [];
  const rules = policy.rules;
  const ref = (index: number) => ({ index, id: rules[index]!.id });

  if (policy.default === "allow") {
    out.push({ severity: "warning", code: "default-allow", message: "default is allow, so a tool nobody listed goes through; prefer default: deny" });
  }

  rules.forEach((rule, j) => {
    const by = rules.slice(0, j).findIndex((earlier) => shadows(earlier, rule));
    if (by !== -1) {
      out.push({
        severity: "error",
        code: "shadowed",
        rule: ref(j),
        message: `rule ${label(rule, j)} can never match: rule ${label(rules[by]!, by)} matches every call it would`,
      });
    }
    if (rule.effect === "allow" && patterns(rule).some((p) => patternCovers(p, "*")) && !hasConditions(rule)) {
      out.push({ severity: "warning", code: "allow-all", rule: ref(j), message: `rule ${label(rule, j)} allows every tool unconditionally` });
    }
    if (rule.effect === "deny" && !rule.reason) {
      out.push({ severity: "warning", code: "deny-without-reason", rule: ref(j), message: `rule ${label(rule, j)} denies without a reason; the agent gets a generic refusal` });
    }
    if (rule.effect === "approve" && !rule.approvers?.length) {
      out.push({ severity: "warning", code: "approve-without-approvers", rule: ref(j), message: `rule ${label(rule, j)} asks for approval but names no approvers` });
    }
  });

  if (opts.tools) {
    const known = [...new Set(opts.tools)];
    const matchers = rules.map((r) => patterns(r).map(toolPattern));
    rules.forEach((rule, j) => {
      if (known.length && !matchers[j]!.some((m) => known.some((t) => m.test(t)))) {
        out.push({ severity: "warning", code: "unknown-tool", rule: ref(j), message: `rule ${label(rule, j)} matches none of the ${known.length} known tools` });
      }
    });
    for (const tool of known) {
      if (!matchers.some((ms) => ms.some((m) => m.test(tool)))) {
        out.push({ severity: "warning", code: "unlisted-tool", message: `${tool} is decided only by the default (${policy.default}); no rule mentions it` });
      }
    }
  }
  return out;
}

/**
 * Does `earlier` match every call `later` would? True when each of `later`'s tool
 * patterns is covered by one of `earlier`'s, and `earlier` has no condition that `later`
 * lacks. Conditions are compared as written, so `{ lt: 100 }` under `{ lt: 200 }` is
 * not detected; the common mistake is a broad rule placed before a narrow one.
 */
export function shadows(earlier: Rule, later: Rule): boolean {
  const covers = patterns(later).every((b) => patterns(earlier).some((a) => patternCovers(a, b)));
  if (!covers) return false;
  const laterWhen = later.when ?? {};
  return Object.entries(earlier.when ?? {}).every(([path, c]) => path in laterWhen && sameCondition(c, laterWhen[path]));
}

/**
 * Does every tool name that `b` matches also match `a`? Both are `*` globs, as in a
 * rule's `tool`. `patternCovers("crm.*", "crm.lookup*")` is true; the reverse is not.
 */
export function patternCovers(a: string, b: string): boolean {
  const memo = new Map<number, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = i * (b.length + 1) + j;
    const seen = memo.get(key);
    if (seen !== undefined) return seen;
    let result: boolean;
    if (i === a.length) result = j === b.length;
    else if (a[i] === "*") {
      // a's star absorbs any prefix of what is left of b, whatever b's own stars expand to.
      result = false;
      for (let k = j; k <= b.length && !result; k++) result = go(i + 1, k);
    } else if (j === b.length || b[j] === "*") result = false; // b can produce text a's literal cannot
    else result = a[i] === b[j] && go(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return go(0, 0);
}

/**
 * Read a tool list for {@link lint}: a JSON array of names, an MCP `tools/list` result
 * (`{ "tools": [{ "name": ... }] }`), or one name per line with `#` comments.
 */
export async function loadTools(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8");
  let names: unknown[];
  if (/^\s*[[{]/.test(text)) {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { tools?: unknown }).tools;
    if (!Array.isArray(list)) throw new Error(`${path}: expected a JSON array of tool names or {"tools": [{"name": ...}]}`);
    names = list.map((t) => (t && typeof t === "object" ? (t as { name?: unknown }).name : t));
  } else {
    names = text.split("\n").map((l) => l.replace(/#.*/, "").trim()).filter(Boolean);
  }
  if (!names.every((n): n is string => typeof n === "string" && n.length > 0)) throw new Error(`${path}: every tool needs a name`);
  return names;
}

function sameCondition(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

/** A bare value means `eq`; sort operator keys so order in the file does not matter. */
function normalise(c: unknown): unknown {
  if (c === null || typeof c !== "object") return { eq: c };
  return Object.fromEntries(Object.entries(c as Record<string, unknown>).sort(([x], [y]) => (x < y ? -1 : 1)));
}

function patterns(rule: Rule): string[] {
  return Array.isArray(rule.tool) ? rule.tool : [rule.tool];
}

function hasConditions(rule: Rule): boolean {
  return Object.keys(rule.when ?? {}).length > 0;
}

function label(rule: Rule, index: number): string {
  return rule.id ? `${index + 1} ${rule.id}` : `${index + 1}`;
}
