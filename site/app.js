import { checkPolicy, coverage, Engine, EXAMPLES, formatMs, parseCasesYaml, runCases } from "./engine.js";
import { decodeShare, EFFECT_LABEL, encodeShare, exampleCalls, explainRows, formatWait, meters, parseObject, show, SOURCE_LABEL } from "./lib.js";

const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const PILL = { allow: "good", approve: "warn", deny: "bad" }; // decisions are data: functional colours
const LINE = 21; // px; matches --code-lh
const PAD = 14; // px; matches the editor's top padding

const state = {
  example: null,
  files: { policy: "", tests: "" },
  active: "policy",
  policy: null, // the last valid policy
  issues: [],
  cases: null,
  casesError: "",
  engine: null,
};

/* ---------- start-up ---------- */

async function init() {
  $("chips").innerHTML = EXAMPLES.map(
    (e) => `<button type="button" class="chip" data-key="${esc(e.key)}" aria-pressed="false" title="${esc(e.blurb)}">${esc(e.title)}</button>`,
  ).join("");
  $("chips").addEventListener("click", (e) => {
    const b = e.target.closest(".chip");
    if (b) loadExample(b.dataset.key);
  });
  wireTheme();
  wireDialogs();
  wireEditor();
  wireCall();
  $("share").addEventListener("click", share);
  $("revert").addEventListener("click", () => state.example && loadExample(state.example));
  $("reset-counters").addEventListener("click", () => {
    if (!state.engine) return;
    state.engine.reset();
    toast("Counters reset: rate limits and the session budget start from zero.");
    preview();
  });
  addEventListener("hashchange", fromHash);
  if (!(await fromHash())) loadExample(EXAMPLES[0].key);
}

async function fromHash() {
  const h = location.hash.slice(1);
  if (h.startsWith("example=")) {
    const key = decodeURIComponent(h.slice(8));
    if (EXAMPLES.some((e) => e.key === key)) {
      loadExample(key, false);
      return true;
    }
  }
  if (h.startsWith("s=")) {
    try {
      const shared = await decodeShare(h.slice(2));
      load(shared.policy, shared.tests, null);
      if (shared.call) fillCall(shared.call);
      preview();
      return true;
    } catch {
      toast("That share link could not be read; showing an example instead.");
    }
  }
  return false;
}

function loadExample(key, setHash = true) {
  const ex = EXAMPLES.find((e) => e.key === key) ?? EXAMPLES[0];
  load(ex.policy, ex.tests, ex.key);
  if (setHash) history.replaceState(null, "", `#example=${ex.key}`);
  const first = state.cases?.[0];
  if (first) fillCall(first.call);
  preview();
}

function load(policy, tests, key) {
  state.example = key;
  state.files = { policy, tests };
  for (const c of $("chips").children) c.setAttribute("aria-pressed", String(c.dataset.key === key));
  $("revert").hidden = !key;
  showFile(state.active);
  recheck();
}

/* ---------- editor ---------- */

function wireEditor() {
  const code = $("code");
  let timer;
  code.addEventListener("input", () => {
    state.files[state.active] = code.value;
    paintGutter();
    clearTimeout(timer);
    timer = setTimeout(() => {
      recheck();
      preview();
    }, 160);
  });
  code.addEventListener("scroll", syncScroll);
  for (const tab of document.querySelectorAll("[data-file]")) tab.addEventListener("click", () => showFile(tab.dataset.file));
  $("editor").parentElement.querySelector('[role="tablist"]').addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next = state.active === "policy" ? "tests" : "policy";
    showFile(next);
    $(`tab-${next}`).focus();
  });
}

function showFile(file) {
  state.active = file;
  for (const tab of document.querySelectorAll("[data-file]")) {
    const on = tab.dataset.file === file;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  $("editor").setAttribute("aria-labelledby", `tab-${file}`);
  const code = $("code");
  code.value = state.files[file];
  code.setAttribute("aria-label", file === "policy" ? "Policy YAML" : "Test cases YAML");
  code.scrollTop = 0;
  paintGutter();
  paintStatus();
}

function errorLines() {
  if (state.active === "policy") return new Set(state.issues.map((i) => i.line).filter(Boolean));
  const m = /at line (\d+)/.exec(state.casesError);
  return new Set(m ? [Number(m[1])] : []);
}

function paintGutter() {
  const lines = $("code").value.split("\n").length;
  const bad = errorLines();
  let html = "";
  for (let i = 1; i <= lines; i++) html += bad.has(i) ? `<span class="err" title="Error on this line">${i}</span>` : `<span>${i}</span>`;
  $("gutter").innerHTML = `${html}<span>&nbsp;</span><span>&nbsp;</span>`;
  $("err-band").innerHTML = [...bad].map((l) => `<i style="top:${PAD + (l - 1) * LINE}px"></i>`).join("");
  syncScroll();
}

function syncScroll() {
  const code = $("code");
  $("gutter").scrollTop = code.scrollTop;
  $("err-band").style.transform = `translateY(${-code.scrollTop}px)`;
}

function jumpTo(line) {
  if (state.active !== "policy") showFile("policy");
  const code = $("code");
  const lines = code.value.split("\n");
  const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  code.focus();
  code.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0));
  code.scrollTop = Math.max(0, (line - 4) * LINE);
  syncScroll();
}

/* ---------- checking ---------- */

function recheck() {
  const checked = checkPolicy(state.files.policy);
  if (checked.ok) {
    const changed = JSON.stringify(checked.policy) !== JSON.stringify(state.policy);
    state.policy = checked.policy;
    state.issues = [];
    if (changed || !state.engine) state.engine = new Engine(checked.policy);
  } else {
    state.issues = checked.issues;
  }
  try {
    state.cases = parseCasesYaml(state.files.tests, "tests.yaml");
    state.casesError = "";
  } catch (err) {
    state.cases = null;
    state.casesError = err.message.split("\n")[0].replace(/:$/, "");
  }
  paintGutter();
  paintStatus();
  paintSamples();
  paintTests();
}

function paintStatus() {
  const el = $("status");
  if (state.active === "tests" && (state.cases || state.casesError)) {
    el.innerHTML = state.casesError
      ? `<p class="bad">The test file has a problem</p><ul class="issues"><li><button type="button" disabled><span class="ln">tests</span><span>${esc(state.casesError)}</span></button></li></ul>`
      : `<span class="ok">✓ ${state.cases.length} test cases</span> <span>Results are below the workspace.</span>`;
    return;
  }
  if (state.issues.length) {
    el.innerHTML =
      `<p class="bad">${state.issues.length === 1 ? "1 problem" : `${state.issues.length} problems`}: the policy below is not in force; decisions use the last valid version.</p><ul class="issues">` +
      state.issues
        .map(
          (i) =>
            `<li><button type="button" ${i.line ? `data-line="${i.line}"` : "disabled"}><span class="ln">${i.line ? `line ${i.line}` : "policy"}</span><span>${i.path !== "(root)" ? `<span class="path">${esc(i.path)}</span> ` : ""}${esc(i.message)}</span></button></li>`,
        )
        .join("") +
      "</ul>";
    for (const b of el.querySelectorAll("[data-line]")) b.addEventListener("click", () => jumpTo(Number(b.dataset.line)));
    return;
  }
  const p = state.policy;
  if (!p) return;
  const n = p.rules.length;
  el.innerHTML = `<span class="ok">✓ Valid</span> <span>${esc(p.name)}: ${n} ${n === 1 ? "rule" : "rules"}, default ${p.default}${p.budget?.maxCallsPerSession ? `, budget ${p.budget.maxCallsPerSession} calls per session` : ""}.</span>`;
}

/* ---------- calls ---------- */

function wireCall() {
  $("call-form").addEventListener("submit", (e) => {
    e.preventDefault();
    run(1);
  });
  $("burst").addEventListener("click", () => run(10));
  $("samples").addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    fillCall(exampleCalls(state.cases ?? [])[Number(b.dataset.i)].call);
    run(1);
  });
}

function fillCall(call) {
  $("tool").value = call.tool ?? "";
  $("args").value = call.args && Object.keys(call.args).length ? JSON.stringify(call.args) : "";
  $("context").value = call.context && Object.keys(call.context).length ? JSON.stringify(call.context) : "";
}

function readCall() {
  const err = $("call-error");
  const tool = $("tool").value.trim();
  const args = parseObject($("args").value, "Arguments");
  const context = parseObject($("context").value, "Context");
  $("tool").setAttribute("aria-invalid", String(!tool));
  $("args").setAttribute("aria-invalid", String(Boolean(args.error)));
  $("context").setAttribute("aria-invalid", String(Boolean(context.error)));
  const problem = !tool ? "Name the tool the agent wants to call." : args.error || context.error;
  err.hidden = !problem;
  err.textContent = problem || "";
  if (problem) return null;
  const call = { tool };
  if (Object.keys(args.value).length) call.args = args.value;
  if (Object.keys(context.value).length) call.context = context.value;
  return call;
}

/** Decide the call (counting it), `times` times, and show the last decision. */
function run(times) {
  const call = readCall();
  if (!call || !state.engine) return;
  const tally = { allow: 0, deny: 0, approve: 0 };
  let decision;
  for (let i = 0; i < times; i++) {
    decision = state.engine.decide(call);
    tally[decision.effect]++;
  }
  paintDecision(call, decision, "Decision");
  if (times > 1) {
    const parts = Object.entries(tally).filter(([, n]) => n).map(([e, n]) => `${n} ${EFFECT_LABEL[e].toLowerCase()}`);
    toast(`${times} calls: ${parts.join(", ")}.`);
  }
}

/** Show what the current call would get, without counting it. */
function preview() {
  if (!state.engine) {
    $("effect").textContent = "…";
    $("effect-pill").hidden = true;
    $("reason").textContent = "Fix the policy to try calls against it.";
    return;
  }
  const call = readCall();
  if (!call) return;
  paintDecision(call, state.engine.evaluate(call), "Would be");
}

function paintDecision(call, d, kicker) {
  document.body.dataset.effect = d.effect;
  const effect = $("effect");
  effect.className = `effect ${d.effect}`;
  effect.textContent = EFFECT_LABEL[d.effect];
  const pill = $("effect-pill");
  pill.className = `pill ${PILL[d.effect]}`;
  pill.textContent = d.effect;
  pill.hidden = false;
  if (!reduceMotion) {
    void effect.offsetWidth;
    effect.classList.add("pop");
  }
  $("kicker").textContent = `${kicker} · ${call.tool}`;
  $("reason").textContent = d.reason;
  const facts = [["Source", SOURCE_LABEL[d.source]]];
  if (d.rule) facts.push(["Rule", d.rule.id ?? `#${d.rule.index + 1}`]);
  if (d.approvers?.length) facts.push(["Approvers", d.approvers.join(", ")]);
  if (d.retryAfterMs !== undefined) facts.push(["Retry in", formatWait(d.retryAfterMs)]);
  $("facts").innerHTML = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  $("meters").innerHTML = meters(state.engine.usage(call), formatMs)
    .map(
      (m) =>
        `<div class="meter"><div class="row"><span>${esc(m.label)}</span><span>${esc(m.note)}</span></div><div class="bar${m.used >= m.max ? " full" : ""}" role="meter" aria-label="${esc(m.label)}" aria-valuemin="0" aria-valuemax="${m.max}" aria-valuenow="${Math.min(m.used, m.max)}"><span style="width:${Math.min(100, (m.used / m.max) * 100)}%"></span></div></div>`,
    )
    .join("");
  paintTrace(call, d);
}

function paintTrace(call, d) {
  const rows = explainRows(state.policy, state.engine.trace(call), d);
  const html = rows.map(
    (r) =>
      `<li class="${r.status}"><span class="n">${r.index + 1}</span><span><span class="id">${esc(r.id)}</span><span class="tools">${esc(r.tools.join(", "))}</span><span class="detail">${esc(r.detail)}</span></span><span class="pill ${PILL[r.effect] ?? ""}">${esc(r.effect)}</span></li>`,
  );
  const fell = d.source === "default";
  html.push(
    `<li class="default ${fell ? "decides" : "tool"}"><span class="n">–</span><span><span class="id">default: ${esc(state.policy.default)}</span><span class="detail">${fell ? "No rule matched, so the policy default decides." : "Only used when no rule matches."}</span></span></li>`,
  );
  $("trace").innerHTML = html.join("");
}

function paintSamples() {
  const calls = exampleCalls(state.cases ?? []);
  $("samples").innerHTML = calls.length
    ? calls.map((c, i) => `<button type="button" class="sample" data-i="${i}" title="${esc(c.name)}">${esc(c.call.tool)}${c.call.args ? ` ${esc(show(c.call.args))}` : ""}</button>`).join("")
    : `<span class="sub">The test file has no calls to offer.</span>`;
}

/* ---------- tests ---------- */

function paintTests() {
  const list = $("cases");
  if (!state.policy) {
    list.innerHTML = `<li class="empty">Fix the policy to run its tests.</li>`;
    $("score").textContent = "";
    $("cov").innerHTML = "";
    $("default-only").textContent = "";
    return;
  }
  if (!state.cases) {
    list.innerHTML = `<li class="empty">${esc(state.casesError)}</li>`;
    $("score").textContent = "";
    $("cov").innerHTML = "";
    $("default-only").textContent = "";
    return;
  }
  const results = runCases(state.policy, state.cases);
  const passed = results.filter((r) => r.passed).length;
  $("score").innerHTML = `<span class="${passed === results.length ? "pass" : "fail"}">${passed} of ${results.length}</span> pass`;
  list.innerHTML = results
    .map((r, i) => {
      const a = r.actual;
      const got = `${a.effect}${a.rule?.id ? `, rule ${a.rule.id}` : ""}, via ${a.source}`;
      return `<li class="${r.passed ? "pass" : "fail"}"><span class="icon" aria-hidden="true">${r.passed ? "✓" : "✕"}</span><span><span class="name">${esc(r.name)}<span class="visually-hidden">${r.passed ? " passes" : " fails"}</span></span><span class="detail">expected <b>${esc(r.expected)}</b>${r.passed ? "" : `; got <b>${esc(got)}</b>`}</span></span><button type="button" class="btn sm" data-case="${i}" aria-label="Try ${esc(r.name)}">Try</button></li>`;
    })
    .join("");
  for (const b of list.querySelectorAll("[data-case]")) {
    b.addEventListener("click", () => {
      fillCall(state.cases[Number(b.dataset.case)].call);
      preview();
      $("decision").focus({ preventScroll: true });
      $("decision").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
    });
  }
  const cov = coverage(state.policy, state.cases);
  $("cov").innerHTML = cov.rules
    .map((r) => {
      const n = r.cases.length;
      return `<li class="${n ? "hit" : "miss"}"><span class="id">${esc(r.id ?? `#${r.index + 1}`)}</span><span class="hits">${n ? `${n} ${n === 1 ? "case" : "cases"}` : "no case reaches it"}</span></li>`;
    })
    .join("");
  $("default-only").textContent = cov.defaultOnly.length
    ? `Decided only by the default: ${cov.defaultOnly.map((d) => d.tool).join(", ")}.`
    : "";
}

/* ---------- share, theme, dialogs ---------- */

async function share() {
  const call = readCall();
  const payload = { policy: state.files.policy, tests: state.files.tests };
  if (call) payload.call = call;
  const url = `${location.origin}${location.pathname}#s=${await encodeShare(payload)}`;
  history.replaceState(null, "", url);
  try {
    await navigator.clipboard.writeText(url);
    toast("Share link copied. The policy travels in the link, not to a server.");
  } catch {
    toast("Share link is in the address bar.");
  }
}

function wireTheme() {
  const btn = $("theme");
  const sync = () => {
    const dark = document.documentElement.dataset.theme !== "light";
    btn.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
    for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = dark ? "#03031a" : "#f3f1ee";
  };
  btn.addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("velvetrope-theme", next);
    } catch {}
    sync();
  });
  sync();
}

function wireDialogs() {
  for (const b of document.querySelectorAll("[data-open]")) b.addEventListener("click", () => $(b.dataset.open).showModal());
  for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => e.target === d && d.close());
}

let toastTimer;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 3200);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

init();
