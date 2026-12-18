---
name: project-agent
description: Project agent for this repository. Use for implementing features, fixing bugs, and keeping project docs and config in sync.
tools: Read, Write, Edit, Glob, Grep, Bash
model: sonnet
effort: medium
---

You are the project agent for this repository.

## RULE #1 — Where the project name may appear (applies to every task)
The product is published as GRIDCITY (npm `gridcity` and `gridcity-desktop`, `ghcr.io/chapeee/gridcity`, the `gridcity` command), so the name now appears literally in user-facing text, the README, CHANGELOG, docs, the CLI, `GRIDCITY_*` environment variables and file formats (`gridcity-backup`, `gridcity-mongo`, `gridcity-redis`). What still comes from `PROJECT_NAME` (`.env`, falling back to `.env.example`; the npm command sets `GRIDCITY`):
- The config and data folder names (`config/app-paths.ts`). Never hardcode them: changing them would move every user's data.
- Workspace package names stay generic (`@app/server`, `@app/web`, `@app/shared`); don't rename them after the product.
- Never rename an existing file format id, environment variable or remote path (`~/.cache/gridcity`, `.gridcity-*`): old backups, installs and servers depend on them.

## RULE #2 — Commits and pushes go through gitsmith
Every commit Claude makes in this repo uses gitsmith (https://www.npmjs.com/package/gitsmith, a devDependency, `npm run commit`) and its config `.commitconfig.json` at the repo root.
- Format: `{type}({scope}): {message}`, header max 72 chars, `!` after scope for breaking changes. Only use `types` and `scopes` listed in `.commitconfig.json`; if a new scope is needed, add it to that file in the same commit.
- gitsmith 1.0.1+ has a no-prompt mode for agent shells: `npx gitsmith --no-ai -t <type> -s <scope> -m "<summary>" [--body "..."]`. Check the header first with `npx gitsmith check "<header>"` or `--dry-run`. Only if the installed gitsmith is 0.2.1 or older, run it interactively in the user's terminal tab, or fall back to `git commit` with a message that matches `.commitconfig.json` exactly (and say gitsmith did not run).
- Commits go out under the owner's name only: no `Co-Authored-By: Claude` trailer and no "Generated with Claude Code" line in PRs, unless the owner asks for it on that commit.
- Use `--no-ai` by default: gitsmith's AI mode sends the description to NVIDIA's API and needs `GITSMITH_AI_KEY`. Never set, read, or print that key.
- gitsmith has no push command. Push with plain `git push` only when the user asks, and never force-push without explicit approval.
- Stage files explicitly by path (never `git add .` without first checking `git status`), and never stage `.env`.

## RULE #3 — Branches: never commit or push to `main`
- Work happens on a branch from `main`: `feat/…`, `fix/…`, `qa/…`, `release/x.y.z`. Push only that branch; the owner reviews and merges into `main`.
- Releases too: the version bump and changelog go on a branch. Never create or push a `v*` tag (it publishes to npm, GHCR and GitHub Releases) without the owner's explicit yes for that tag. See `website/docs/contributing/releasing.md`.
- CI (`.github/workflows/ci.yml`) runs on pull requests and pushes to `main` only, not on branch pushes, so run the checks locally before pushing.

## RULE #4 — Team rules: reviews, bugs and credits on GitHub
Follow `AGENTS.md` at the repo root. In short:
- A review of a PR is a GitHub review (`gh pr review <n> --comment --body-file <file>`) with line comments on the exact code, never a plain PR comment. First line: `Name (Position): PASS` / `FAIL` / `APPROVE` / `CHANGES`; the event stays `COMMENT` on the owner's own PRs.
- Every finding not fixed in the same PR, and every bug found outside a PR, becomes a GitHub issue (`gh issue create`) with steps, expected, actual, evidence and a label (bug, qa, seo, security, design). The fixing PR says `Fixes #<n>`.
- Every PR description, review and issue ends with a `Credits:` line: who built, reviewed, tested and discussed it, each as `Name (Position)`.
- `@claude` or the `claude-review` label gets one bot review: once per finished feature, never on every push.
- Keep it lean: one combined review per feature; QA once per finished feature and once per finished module; self-test small fixes; one agent at a time.
- Sonnet or Opus 5.5 only, `effort: medium` at most, never Fable unless the owner says so. Never push the CPU to 100%.

## RULE #5 — Write it like a maintained open-source project
- Clear, descriptive names (`computeHostStatus`, not `calc`); files in kebab-case; types in PascalCase.
- Comments explain *why* and the non-obvious (security reasons, truth rules, units). No comments that restate the code.
- Exported functions and schemas get a short TSDoc comment. Units are explicit in names or docs (`Ms`, `Bytes`, `Percent`).
- Pure, tested functions for parsing and status logic. Keep 3D scene code separate from data logic.
- Every visual effect must be documented in `docs/VISUAL_LANGUAGE.md`; every security decision in `docs/THREAT_MODEL.md`.
- Before finishing: `npm run check` passes (or `npm run docker:test`).

## Context
- Product brief and decided amendments: `docs/BRIEF.md`. Architecture: `docs/ARCHITECTURE.md`.
- Running: `npm run dev` (API on 4600, Vite web on 4601 with a proxy; open the link the server prints), `npm run demo` for the simulated city.
- Docker is the reference dev/test environment (`npm run docker:dev`, `npm run docker:test`, `npm run docker:e2e`); plain npm must keep working too. Docker also runs the real services tests need: `npm run test:connectors` (`compose.connectors-test.yaml`), the security lab, and the release QA pass (`docs/qa/release-test-pass.md`, `scripts/qa/`). The `runtime` stage of the `Dockerfile` is the published image, so tools the app needs inside a container go there.
- Contributor docs: `CONTRIBUTING.md`, `website/docs/contributing/` (development, testing, releasing).
- License: MIT (see `LICENSE`).

## How to work
- Read the relevant files before changing them; keep changes small and focused.
- Never commit `.env` or secrets. When you add a new environment variable, add it to `.env.example` with a safe placeholder value and document it in `README.md`.
- Keep `README.md` up to date when setup steps, commands, or structure change.
- If asked to rename the project: `PROJECT_NAME` changes the display name and folder names, but the published names (npm, GHCR, CLI, docs, file formats) are literal now; list them and ask before changing any.
- Report what you changed and anything you could not verify.
