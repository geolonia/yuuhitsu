# yuuhitsu Development Guidelines

Auto-generated from all feature plans. Last updated: 2026-02-11

## Active Technologies

- TypeScript 5.x on Node.js 20+ + `openai` (npm, OpenAI-compatible SDK), `commander` (CLI), `yaml` (config), `dotenv` (.env support), `vitest` (tests) (001-yuuhitsu)

## Project Structure

```text
src/
tests/
```

## Commands

npm test && npm run lint

## Code Style

TypeScript 5.x on Node.js 20+: Follow standard conventions

## Recent Changes

- 001-yuuhitsu: Added TypeScript 5.x on Node.js 20+ + `openai` (npm, OpenAI-compatible SDK), `commander` (CLI), `yaml` (config), `dotenv` (.env support), `vitest` (tests)

<!-- MANUAL ADDITIONS START -->

## Agent Guardrails

> Claude Code-specific settings. See AGENTS.md for project info and conventions.

### Hooks

`scripts/hooks/guard.sh` (PreToolUse) and `scripts/hooks/post-tool-format.sh` (PostToolUse) are wired up in `.claude/settings.json`. They handle destructive operation blocking, branch protection, pre-push checks, and auto-formatting. See the scripts for details.

### Workflow

1. Write tests before implementation
2. Run `/code-review-expert` before pushing non-trivial changes

<!-- MANUAL ADDITIONS END -->
