---
version: "0.1.2"
level: auto
processes:
  design: auto
  implementation: auto
  testing: auto
  documentation: auto
---

This format is based on [AI-DECLARATION.md](https://ai-declaration.md/en/0.1.2).

## Notes

- Written by Claude, an AI coding agent, in one unattended session, from a draft plan and rules the owner gave along the way. The contract in `spec/cli.md` is Claude's too. It was rewritten later, and the owner approved it on 2026-12-27. The code still follows an older draft. No human has reviewed the code, the tests or this documentation.
- What checks exist: tests that run the three handlers with fake `event` and `api` objects against a fake membership service and token address on a local HTTP server. Tokens with the claims the Action set go through `jwt-tenant-auth`'s real token check against its local issuer. An end-to-end test runs both Post Login handlers against the real membership service on a real Postgres.
- What doesn't: no human code review, no security audit and no run inside a real Auth0 tenant. The shape of `event`, `api` and the form file comes from Auth0's documentation and published templates.
