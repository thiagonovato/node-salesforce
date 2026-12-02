# CLAUDE.md

@AGENTS.md

## Claude Code specifics

- **Workflow:** superpowers. Design is in `docs/superpowers/specs/`. Before writing code, create
  the implementation plan with `superpowers:writing-plans` into `docs/superpowers/plans/`, then
  execute it task by task with TDD (`superpowers:test-driven-development`).
- Run `superpowers:verification-before-completion` before claiming a milestone is done:
  show the test output and the `/health` response.
- **Salesforce org access** goes through the `sf` CLI with alias `terramark-dev`. Read-only
  commands (`sf org display`, `sf data query`) are fine. Ask before `sf project deploy start`,
  `sf data delete`, or anything that changes the org.
- The user signs up for and logs into Salesforce themselves. Never type credentials; never
  read or print the JWT private key.
- Use the scratchpad for throwaway scripts; anything worth keeping goes in the repo.
- Interview context: this repo is a portfolio piece for a Lead Software Engineer role
  (TerraMark USA). Favor clarity and defensible decisions over cleverness; the README is the
  demo script.
