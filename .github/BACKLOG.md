# Backlog

One pull request per item, in order, each with tests, docs and a CHANGELOG entry.

- [x] 01 cli/coverage: `tool-policy coverage <policy> <cases>` lists rules no case reaches and tools matched only by the default.
- [x] 02 engine/store: a `CounterStore` interface for limits and budgets, the in-memory store as default, and a Redis store in an optional subpath export.
- [x] 03 policy/includes: `extends:` to layer a team policy on an org baseline, with the merged rule order shown by `explain`.
- [x] 04 mcp/proxy: `tool-policy mcp-proxy --policy p.yaml -- <server command>` that enforces a policy in front of any stdio MCP server.
- [ ] 05 guard/approvals: a Slack approval helper (interactive message, timeout, audit of who approved).
- [ ] 06 docs/site: a short docs site with the rule reference, cookbook (refund limits, coding agents, data access) and migration notes from v1.
- [ ] 07 ci/npm-publish: publish `@svdesilva/agent-tool-policy` with npm trusted publishing on `v*` tags, gated on a repository variable.
- [ ] 08 release/v0.3.0: version bump, CHANGELOG, release notes.

## Extras

Shipped beyond the numbered items, same rules: tests, docs and a CHANGELOG entry each.

- [x] cli/lint: `tool-policy lint` flags rules shadowed by an earlier broader rule, catch-all allows, `default: allow`, denies without a reason, approves without approvers, and, with `--tools`, rules that match none of the agent's tools and tools no rule mentions.
