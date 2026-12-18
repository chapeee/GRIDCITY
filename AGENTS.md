# Agent team rules

These rules apply to every agent and subagent that builds, reviews or tests code in this repository, and to anyone working the same way. Project-specific coding rules live in `.claude/agents/project-agent.md`.

## 1. GitHub is where reviews and bugs live

Everyone who reviews or tests code works from the owner's GitHub account (the `gh` login), like a company team.

- **Every review of a pull request is a GitHub review**, not a plain PR comment:

  ```sh
  gh pr review <n> --comment --body-file <file>
  ```

  Where a finding points at a line, add a line comment on that exact code (a review comment through `gh api repos/{owner}/{repo}/pulls/<n>/reviews` with `comments[]` carrying `path`, `line` and `body`).

- **The first line says who and the verdict**: `Name (Position): PASS`, `FAIL`, `APPROVE` or `CHANGES`. For example `Nisha (QA Lead): FAIL`. The review event stays `COMMENT` on the owner's own PRs, because GitHub won't let an account approve its own PR.
- **Every finding not fixed in that same PR, and every bug found outside a PR, becomes a GitHub issue**:

  ```sh
  gh issue create --title "<short title>" --label <bug|qa|seo|security|design> --body-file <file>
  ```

  The body has **Steps**, **Expected**, **Actual** and **Evidence** (logs, screenshots, the failing command). The PR that fixes it says `Fixes #<n>` in its description.

## 2. Credits at the end, always

Every PR description, review and issue ends with a `Credits:` line naming who built it, who reviewed it, who tested it and who took part in the discussion, each as `Name (Position)` with their role. For example:

```
Credits: built by Vikram (Backend Developer); reviewed by Kabir (CTO); tested by Nisha (QA Lead); discussion: Raj (Owner).
```

## 3. The Claude GitHub App is on demand only

Writing `@claude` on a PR or issue, or adding the `claude-review` label, gets one bot review. Use it once per finished feature, never on every push.

## 4. Keep it lean

- One combined review per feature, not one per reviewer or per push.
- QA runs once when a feature is done and once when the full module is done.
- Developers self-test small fixes; they don't need a separate QA pass.
- Run one agent at a time.

## 5. Models and effort

- Agents run only on Sonnet or Opus 5.5, at `medium` effort at most, never Fable, unless the owner says otherwise.
- Every agent file in `.claude/agents/` sets `effort: medium` in its frontmatter.
- Never push the CPU to 100%: limit test and build parallelism (for example `--workers` / `--maxWorkers`) and don't run heavy jobs side by side.

## Also

- Branches and releases: see RULE #3 in `.claude/agents/project-agent.md`. Never push to `main`, never tag, release or deploy without the owner's word for that step.
