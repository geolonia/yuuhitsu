# AGENTS.md

> Agent-agnostic project instructions for all AI coding tools.
> Claude Code users: see CLAUDE.md for hooks and workflow.

## Project

**Name**: yuuhitsu (`@geolonia/yuuhitsu`)
**Description**: 右筆 (Yuuhitsu) - AI-powered document operations CLI. Translate, generate, and sync documents using Claude, Gemini, or Ollama.
**License**: MIT

## Commands

```bash
npm install               # Install dependencies (also builds via the prepare script and installs git hooks)
npm run build             # Compile TypeScript → dist/
npm run typecheck         # Type check without emit (tsc --noEmit)
npm run lint              # Same as typecheck in this repo (tsc --noEmit)
npm run lint:fix          # Biome lint + auto-fix (see "Biome scope" below)
npm run format            # Biome format (see "Biome scope" below)
npm test                  # Vitest run (unit + mocked CLI tests, no API key needed)
npm run test:watch        # Vitest watch mode
npm run test:integration  # Real-LLM integration tests (requires ANTHROPIC_API_KEY)
npm run local-qc          # Pre-publish quality checks (scripts/local-qc.ts)
```

## Architecture

```text
src/cli/         # CLI entry point and commands (commander)
src/provider/    # LLM provider abstraction (Claude, Gemini, Ollama)
src/tasks/       # Translation, batch translation, glossary logic
src/templates/   # Prompt templates shipped with the package
scripts/         # Local QC checks (syntax, semantic, LLM judge) and agent hooks
tests/unit/      # Unit tests (mirrors src/ structure)
tests/integration/  # CLI tests; *.real-llm.test.ts call the real API
specs/           # Feature specifications
dist/            # Compiled output (git-ignored)
```

## Conventions

### Branches

```text
feat/<description>    # New features
fix/<description>     # Bug fixes
chore/<description>   # Maintenance, deps
docs/<description>    # Documentation only
```

### Commits — Conventional Commits

```text
feat: add new export function
fix: correct edge case in parser
```

Do not add `Co-Authored-By:` trailers (see CONTRIBUTING.md).

### Pull Requests

- Small PRs preferred (< 400 lines diff)
- Each PR links a GitHub Issue (`Closes #N`)
- All CI checks pass before merge

## Testing

- **Test-first**: Write tests before implementation
- **Tests are specs**: Tests define expected behavior based on requirements — not the current implementation. If a test fails, investigate the implementation first
- **Mirror structure**: `src/foo/bar.ts` → `tests/unit/foo/bar.test.ts`
- Do not add `describe.skip` / `it.skip`

## Gotchas

- **LLM-related changes need a Phase 0 PoC**: changes to sentinel patterns, prompt templates, or chunk/block boundary logic must be validated against the real API before full implementation. Mocked unit tests are not enough. See CONTRIBUTING.md.
- **Biome scope**: `biome.json` currently excludes `src/`, `tests/`, `scripts/` and `specs/`, because the existing code predates the Biome rules. Do not mass-format or mass-fix those directories as a side effect of another change; widen the scope in a dedicated PR.
- **Two lockfiles**: `package-lock.json` (used by CI and contributors) and `pnpm-lock.yaml` (used by the Local QC workflow) are both tracked. Update both when dependencies change.

## Security

- This repository is public. Never embed internal information (internal hostnames, account IDs, customer names, etc.)
- Never commit `.env` or secrets. API keys are supplied via environment variables
- Style and lint rules are enforced by Biome (`biome.json`). Do not weaken rules to suppress errors — fix the code instead
