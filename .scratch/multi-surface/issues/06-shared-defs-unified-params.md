# 06: Global shared-definitions input + unified parameter namespace

**What to build:** One shared `name = expr; …` definitions block sits above the surface list and is visible to every row's main expression (sequential scope, refs). Parameters are collected over the shared defs plus all rows into a single global slider panel (an identifier anywhere is the same parameter). The shared defs are parsed, differentiated (`name$dx` defs), and compiled **once**, shared by all surfaces' `compileProgram` — def bodies are never substituted into use sites. Editing the shared-defs input is a structural rebuild (it can shift any surface's degree).

**Blocked by:** 05 — Surface-list UI

**Status:** ready-for-agent

- [ ] A shared def used by two surfaces compiles once and both render correctly
- [ ] One parameter slider drives every surface/def that references it
- [ ] A row's main expression resolves shared defs read-only for degree/params/gradient
- [ ] Editing the shared-defs block triggers a structural rebuild
- [ ] Defs do not leak per-row: surface rows hold only a main expression
- [ ] `npm test` (parser/degree/differentiation) extended for shared-def multi-surface cases; green
