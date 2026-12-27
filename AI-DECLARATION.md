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

- Written by Claude, an AI coding agent, in unattended sessions. The contract in `spec/cli.md` is Claude's too, and the owner approved it on 2026-12-27. The code, the form, the tests and this documentation were then rebuilt to it. No human has reviewed any of those.
- What checks exist: tests that fill in the settings block and run both handlers with fake `event` and `api` objects against a fake membership service on a local HTTP server, which checks every token the Action signs. The claims the Action set go through `jwt-tenant-auth`'s real token check against its local issuer. A test walks every path through the form. A second AI model reviewed the finished code against the contract, and its findings were fixed.
- What doesn't: no human code review, no security audit, no run inside a real Auth0 tenant, and no run against the real membership service, whose version for this contract isn't built yet. The shape of `event`, `api`, the form and its flows comes from Auth0's documentation, SDK types and published templates.
