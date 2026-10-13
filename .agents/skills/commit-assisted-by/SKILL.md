---
name: commit-assisted-by
description: >
  Add `Assisted-by:` git trailers to commits in an AI-assisted session,
  recording each agent/model/reasoning-effort that contributed. Trigger whenever
  a commit is made or surfaces in the session, even without an explicit request,
  or when the user asks to tag commits in a branch.
license: Apache-2.0
allowed-tools: Bash(*/safety-check.sh) Bash(*/add-trailers.sh) Bash(git commit:*) Bash(git log:*) Bash(git rebase:*)
---

# Commit Assisted-by trailer

Record the assisting agent's involvement in a commit by adding an
`Assisted-by:` git trailer. This disclosure provides transparency about AI
involvement in code changes.

Commit subject/body formatting and style are **not** covered here — see the
`conventional-commits` skill for that. This skill covers attribution only.

## Trailer format

```
Assisted-by: <agent-name>/<model-id>/<reasoning-effort>
```

- `<agent-name>` identifies the specific AI assistant (CLI/harness), e.g.
  `opencode`, `claude-code`, `codex`.
- `<model-id>` is the LLM version that contributed, e.g.
  `deepseek-v4.1-flash`.
- `<reasoning-effort>` is the model's reasoning effort level for the session,
  e.g. `low`, `medium`, `high`. Pass the value through exactly as reported —
  do not normalize or prettify it.

The reasoning effort is the **final** path segment, so a model id that itself
contains `/` stays unambiguous:

```
Assisted-by: openrouter/deepseek/deepseek-v4.1-flash/high
```

If the reasoning effort is not exposed to the agent, **omit the final
segment** entirely:

```
Assisted-by: opencode/deepseek-v4.1-flash
```

Never fabricate or prettify the agent name, model id, or effort. Use the real
values. If you cannot determine one, omit the effort segment; never invent it.

## Multiple agents and models

A session may use more than one agent and/or model. Emit **one `Assisted-by:`
trailer per distinct `<agent-name>/<model-id>/<reasoning-effort>` combination**
used in the session:

- Keep first-seen order.
- Drop exact duplicates (the same combination used twice yields one trailer).
- In Modes 2 and 3, append only the combinations the commit does not already
  carry.

```
Assisted-by: opencode/deepseek-v4.1-flash/high
Assisted-by: claude-code/claude-sonnet-4.5/medium
```

## Mode 1 — commits you create yourself

Pass one `--trailer` flag per combination directly on the commit command. This
is the clean path and avoids amend noise:

```
git commit -s -m "<subject>" \
  --trailer "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>" \
  --trailer "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>"
```

Sign off with a real human name and email. Never use your agent's name or a
pseudonym in the sign-off or co-author fields.

## Mode 2 — commits that appear outside your own `git commit` invocations

Sometimes a commit lands on HEAD that you did not run yourself — the user
invoked git via a shell escape or a separate terminal. Your only window is
after the fact.

Resolve the bundled scripts against the directory this SKILL.md was loaded
from, **not** the current working directory (the two are almost never the
same):

1. Find the combinations HEAD is still missing:

   ```
   <skill-dir>/scripts/add-trailers.sh --print \
     "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>" \
     "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>"
   ```

   If this prints nothing, HEAD already carries every trailer — stop.

2. Run the safety check and only amend when its output is exactly `safe`:

   ```
   <skill-dir>/scripts/safety-check.sh
   ```

   It prints `safe`, or `skip:<reason>` if HEAD is already pushed, is a merge,
   or has a rebase/cherry-pick/revert/bisect in progress. If the output starts
   with `skip:`, tell the user why the commit was skipped and stop.

3. Append the missing trailers:

   ```
   <skill-dir>/scripts/add-trailers.sh \
     "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>"
   ```

   Follow up with one short line so the user knows the hash moved, e.g.
   "Amended HEAD to add Assisted-by trailer."

## Mode 3 — explicit "tag the whole branch" request

Triggered by phrases like "add assisted-by to commits in this branch", "tag the
commits on this branch", or "backfill the trailer". This is the **only** mode
that rewrites more than HEAD, and only because the explicit request authorizes
it. Never enter this mode on autopilot.

### Pick the base

Default to `@{u}` — it guarantees the range is only unpushed commits, which
removes the force-push question entirely. If the branch has no upstream, ask
the user for an explicit base ref rather than guessing. If the user names a
base themselves ("from the last release tag"), honor it.

### Show the plan, then confirm

1. `git log --oneline <base>..HEAD` so the user can see the commits that will
   be rewritten.
2. If `<base>` is anything other than `@{u}`, run
   `git rev-list <base>..@{u} 2>/dev/null`. If non-empty, those commits are
   already on the remote — warn the user that after the rebase they will need
   to force-push to publish the rewrite, and confirm before proceeding.
3. If the range contains merge commits, stop and ask how to handle them.
   Default rebase linearizes merges (destructive), and `--rebase-merges` with
   `--exec` on merges is fragile — not worth the risk without the user's
   judgment.

### Run it

The helper adds only the trailers each commit is missing and is a no-op when a
commit already carries them all, so the pass is idempotent:

```
git rebase <base> --exec '<skill-dir>/scripts/add-trailers.sh "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>" "Assisted-by: <agent-name>/<model-id>/<reasoning-effort>"'
```

Afterwards, report how many commits were tagged vs skipped. If the branch was
already pushed, tell the user they will need to run `git push --force-with-lease`
themselves to publish the rewrite.

If the rebase hits a conflict, do not try to resolve it. Surface the conflict
to the user and let them choose `--continue` vs `--abort`.

## Anti-patterns

- Never run `git push` yourself in any mode, even after a rebase. Publishing
  rewritten history is the user's call — surface the state and let them decide.
- Don't use `Co-authored-by:` — AI assistants are not GitHub users and the
  co-author convention is reserved for human collaborators. `Assisted-by:` is
  the correct semantic.
- Don't fabricate or prettify the agent name, model id, or reasoning effort.
- Never put the agent's name or a pseudonym in the sign-off.

## Attribution

Adapted from
[`fluxcd/agent-skills`](https://github.com/fluxcd/agent-skills/tree/main/internal/skills/commit-assisted-by)
(Apache-2.0). The reasoning-effort segment in the trailer value, the
multi-agent trailer repetition, and the dedup helper are local extensions.
