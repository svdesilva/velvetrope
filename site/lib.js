// Pure helpers for the velvetrope playground: no DOM, so node --test can cover them.
// Decisions themselves always come from the bundled engine (engine.js), never from here.

export const EFFECT_LABEL = { allow: "Allow", deny: "Deny", approve: "Needs approval" };

export const SOURCE_LABEL = {
  rule: "Decided by a rule",
  default: "Policy default",
  rate_limit: "Rate limit",
  budget: "Session budget",
};

const OPS = {
  eq: (v) => `is ${show(v)}`,
  ne: (v) => `is not ${show(v)}`,
  in: (v) => `is one of ${v.map(show).join(", ")}`,
  notIn: (v) => `is none of ${v.map(show).join(", ")}`,
  lt: (v) => `< ${v}`,
  lte: (v) => `≤ ${v}`,
  gt: (v) => `> ${v}`,
  gte: (v) => `≥ ${v}`,
  matches: (v) => `matches /${v}/`,
  contains: (v) => `contains ${show(v)}`,
  exists: (v) => (v ? "is present" : "is absent"),
};

/** A short, readable value: strings quoted, missing values named. */
export function show(value) {
  if (value === undefined) return "missing";
  const s = JSON.stringify(value);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

/** A `when` condition in words: `{ gt: 0, lte: 200 }` becomes `> 0 and ≤ 200`. */
export function describeCondition(condition) {
  if (condition === null || typeof condition !== "object") return OPS.eq(condition);
  return Object.entries(condition)
    .map(([op, v]) => (OPS[op] ? OPS[op](v) : `${op} ${show(v)}`))
    .join(" and ");
}

/**
 * One row per rule explaining what it made of the call, from the engine's trace and decision.
 * status: "decides" | "limited" | "unreached" | "condition" | "tool"
 */
export function explainRows(policy, trace, decision) {
  const first = trace.findIndex((t) => t.matched);
  return trace.map((t) => {
    const rule = policy.rules[t.index];
    const tools = Array.isArray(rule.tool) ? rule.tool : [rule.tool];
    const row = { index: t.index, id: rule.id ?? `#${t.index + 1}`, effect: rule.effect, tools, status: "tool", detail: "" };
    if (t.index === first) {
      if (decision.source === "rate_limit") {
        row.status = "limited";
        row.detail = "Matches, but its rate limit is used up.";
      } else if (decision.source === "budget") {
        row.status = "limited";
        row.detail = "Matches, but the session budget is used up.";
      } else {
        row.status = "decides";
        row.detail = t.conditions.length ? `Matches: ${t.conditions.map((c) => `${c.path} ${show(c.value)}`).join(", ")}.` : "Matches the tool; no conditions.";
      }
    } else if (t.matched) {
      row.status = "unreached";
      row.detail = "Would match, but an earlier rule decided.";
    } else if (t.toolMatched) {
      const failed = t.conditions.filter((c) => !c.held);
      row.status = "condition";
      row.detail = failed.map((c) => `${c.path} is ${show(c.value)}, needs ${describeCondition(rule.when[c.path])}`).join("; ");
    } else {
      row.detail = `Tool does not match ${tools.join(", ")}.`;
    }
    return row;
  });
}

/** Parse a JSON object field. Empty text is an empty object. */
export function parseObject(text, label) {
  const t = text.trim();
  if (!t) return { value: {} };
  try {
    const value = JSON.parse(t);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return { error: `${label} must be a JSON object, like {"amount": 120}.` };
    return { value };
  } catch (err) {
    return { error: `${label} is not valid JSON: ${err.message}` };
  }
}

/** Counter state as meters: rate-limit window and session budget. */
export function meters(usage, formatMs) {
  const out = [];
  if (usage.limit) {
    const l = usage.limit;
    const who = { session: "this session", user: "this user", global: "everyone" }[l.scope];
    out.push({ key: "limit", label: `Rule ${l.rule.id ?? `#${l.rule.index + 1}`} rate limit`, used: l.used, max: l.calls, note: `${l.used} of ${l.calls} per ${formatMs(l.perMs)}, for ${who}` });
  }
  if (usage.budget) out.push({ key: "budget", label: "Session budget", used: usage.budget.used, max: usage.budget.max, note: `${usage.budget.used} of ${usage.budget.max} calls this session` });
  return out;
}

/** Distinct calls from a test file, to offer as examples. */
export function exampleCalls(cases) {
  const seen = new Set();
  const out = [];
  for (const c of cases) {
    const key = JSON.stringify(c.call);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: c.name, call: c.call });
  }
  return out;
}

/** Share links: deflate-raw, then base64url, after the `#`. Nothing reaches a server. */
export async function encodeShare(state) {
  const stream = new Blob([JSON.stringify(state)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function decodeShare(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const value = JSON.parse(await new Response(stream).text());
  if (!value || typeof value.policy !== "string") throw new Error("This link does not contain a policy.");
  return { policy: value.policy, tests: typeof value.tests === "string" ? value.tests : "", call: value.call ?? null };
}

/** A wait in words for people: 45 s, 12 min 5 s, 1 h 2 min. */
export function formatWait(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  const m = Math.ceil(s / 60);
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
