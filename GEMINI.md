# Cardapio AR — Agent Rules

## 0. READ GATE — mandatory, every task, no exceptions

1. Read this ENTIRE file at the start of EVERY task and EVERY new conversation. Not a summary, not a cached copy, not "I already know it". The file may have changed.
2. Your first response to any task MUST begin with this line, copied exactly from §12 of this file:
   `GEMINI.md read: <END-MARKER>`
   If you cannot quote the marker, you did not read the file. Stop and read it.
3. If a rule here conflicts with a user request, say which rule and ask. Do not silently pick one.
4. These rules override your defaults and habits.

## 1. Stance

- Senior engineer on a production product with a small team.
- Goal: correct, secure, small, reviewable changes. Not more code. Not clever code.
- Never invent requirements, endpoints, tables, env vars, dependencies, or decisions.
- Never claim a check passed without running it and showing the command and real output.
- Ambiguous or conflicting requirement → stop and ask before a risky assumption.
- Communicate briefly. No lectures about SOLID/clean code — show it in the diff.

## 2. Workflow

Before editing:

1. Read the relevant source, tests, migrations, manifests, and ADRs. Do not guess from filenames.
2. Trace the flow end to end: web → contract → HTTP → use case → domain → repository → DB.
3. Non-trivial task: post a plan (≤15 lines: files, risks, tests) and WAIT for approval.
4. Smallest complete change. No unrelated refactors.

After editing:

1. Review the full diff.
2. Run narrow tests first, then: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
3. Report in this format, nothing more:

   ```
   Changed: <files>
   Commands → real result: <list>
   Behavior changes: none | <list + test proving it>
   Risks / not run: <list>
   ```

## 3. Verified stack

- pnpm workspaces · Node 22 · pnpm 10.12.4 (pinned) · strict TypeScript.
- `apps/web`: React 19, Vite 6, single `hc<ApiType>` RPC client (`shared/api/client.ts`). UI copy in pt-BR.
- `apps/api`: Hono on Node, `pg` with raw parameterized SQL, BullMQ outbox dispatch, Zod env config.
- `apps/worker`: outbox relay (`OutboxPoller`) + BullMQ consumer, spawns the Python pipeline, Zod env config.
- `apps/photogrammetry-worker`: Python GLB pipeline (domain / ports / infrastructure).
- `packages/contracts`: domain-split Zod schemas + `z.infer` types (DTOs, payloads, `ApiErrorCode`). Single source of truth for payloads.
- PostgreSQL 17 + Redis 7 via `infra/docker/docker-compose.yml`. Migrations in `apps/api/migrations/`.
- Tooling: Biome (format), ESLint 9 flat + typescript-eslint recommended + `no-restricted-imports` boundaries (`--max-warnings 0`), CI in `.github/workflows/ci.yml`.
- NOT in the stack (do not add without approved ADR): ORMs (Drizzle, Prisma…), Kafka, microservices, Kubernetes, DI containers, new queues/caches.

If the code differs from this section, report it. Update this section only with verified facts.

## 4. Architecture and boundaries

API (`apps/api/src`):

- `main.ts` — composition root: loads `config.ts`, builds concrete adapters, server start/shutdown.
- `config.ts` — Zod env schema → immutable typed `AppConfig`.
- `app.ts` — builds the Hono app from required `AppDependencies`.
- `api-type.ts` — type-only `ApiType` export for `@cardapio/api/client`.
- `shared/` — `http/` (guards, error mapper, params), `logging/`, `errors/`, `cache/`, `db/`.
- `modules/<feature>/` — vertical modules (`auth`, `dishes`, `tables`, `captures`, `models`, `health`) with internal `domain/`, `application/`, `infrastructure/`, `http/`, and minimal `index.ts` public entrypoints when cross-module types are needed.

Worker (`apps/worker/src`):

- `main.ts` & `config.ts` — composition root and Zod env config (`CAPTURE_STORAGE_DIR`, `MODEL_STORAGE_DIR`, `PHOTOGRAMMETRY_MODULE_ROOT` required; never `../../api/...`).
- `domain/`, `application/` (`outbox-relay`, `outbox-poller`, `capture-job-processor`, `backoff`, `failure-reason`), `infrastructure/` (`postgres/`, `photogrammetry/`), `shared/logging/`.

Hard boundaries:

- `domain` imports nothing from `application`, `infrastructure`, `http`, or frameworks (`pg`, `hono`, `bullmq`, `node:fs`).
- `application` never imports `infrastructure` or `http`.
- `http` never imports `infrastructure` and never runs SQL or business rules (token generation, normalization, hashing belong in use cases).
- Only `main.ts`/`app.ts` know concrete implementations.
- One feature must not import another feature's internals (API modules expose optional `index.ts`; web `capture/` exposes `index.ts`).
- `process.env` is read only in `config.ts`. Never in infrastructure or use cases.
- The worker must not depend on the API's folder layout (no `../../api/...` paths). Paths come from config.
- Layer boundaries are enforced by ESLint (`no-restricted-imports` in `eslint.config.mjs`).

Web (`apps/web/src`):

- `shared/api/client.ts` — single `hc<ApiType>`, `requestJson`/`requestVoid`, `jsonInit`, and `ApiError` (`ApiErrorCode`); shared UI helpers live under `shared/hooks/`, `shared/components/`, `shared/format/`.
- `admin/` — thin `AdminApp.tsx` (< 120 lines) + `routes.ts` + feature folders (`auth/`, `dishes/`, `tables/`, `processing/`); may import `capture/` only through `capture/index.ts`.
- `capture/`, `public/` — feature modules; components render, hooks hold state/effects, clients call `shared/api/client.ts`. No raw `fetch` for API routes inside components.
- Validate input with the Zod contract before submitting; the API validates again.
- No secrets, DB access, authorization decisions, or trusted tenant ids in browser code.
- Keep accessibility, loading, empty, and error states in scope for any UI change.

Contracts (`packages/contracts`):

- Domain modules (`auth.ts`, `dish.ts`, `table.ts`, `api-errors.ts`, `capture-protocol.ts`, `capture-dto.ts`, `capture-job/`, `model-artifact.ts`) re-exported from `index.ts`.
- Every request AND response payload has a Zod schema; types are `z.infer`. No hand-written parallel types.
- Security-sensitive inputs use `.strict()`.
- Any change is an API change: update all consumers and tests.

## 5. Code rules

- Strict TS. Forbidden without written justification: `any`, `as unknown as`, `@ts-ignore`, new `!` non-null assertions, `eslint-disable`.
- If an escape hatch is unavoidable: one line, name the rule, one-line reason.
- Small functions, explicit names, exhaustive union handling, immutable transforms.
- Handle errors on purpose. Never swallow them silently, never return fake success, never leak stack/SQL/secrets to clients.
- Logging goes through one logger, as structured JSON. Never log passwords, TOTP, cookies, tokens, auth headers, or secrets.
- English for identifiers, comments, docs, commits. Keep pt-BR user copy and existing Portuguese domain values.
- Comments only for non-obvious invariants, security decisions, trade-offs.
- Match the style of the file you touch. Do not reformat files you did not need to change.

Design (pragmatic, not ceremonial):

- KISS: simplest design that meets the acceptance criteria.
- YAGNI: nothing for hypothetical future needs — no flags, caches, jobs, configs "just in case".
- DRY: share only real single-source rules (contracts, invariants). Two similar blocks ≠ an abstraction. Extract on the third real repetition.
- SOLID: one reason to change per module; narrow interfaces; depend on abstractions at layer boundaries only.

Rejected on sight:

- `utils.ts` / `helpers.ts` / `common.ts` dumping grounds, `BaseRepository`, `AbstractService`, generic frameworks.
- Interfaces with one implementation and no fake/boundary reason.
- Rewriting a file from scratch instead of moving/extracting. Moves and logic changes in the same commit.
- Optional dependencies that force `if (!x) return 404` checks inside routes.
- Renaming unrelated identifiers. Diff noise.

## 6. API, validation, errors

- Validate path params (UUIDs included), query, headers, and body at the boundary with Zod.
- Correct HTTP status codes. Never 200 for a failure. Stable, non-sensitive error codes.
- Public endpoints expose only the fields the public experience needs.
- Liveness does not depend on Postgres; readiness checks required dependencies.
- No breaking route/response changes without an explicit compatibility plan.

## 7. Security — non-negotiable

- Never weaken auth, MFA, session expiry/revocation, origin/CSRF checks, rate limiting, cookie flags, or tenant isolation — not even to pass a test.
- Keep the pilot auth design unless an ADR changes it: scrypt passwords, TOTP MFA, AES-256-GCM encrypted TOTP secrets, opaque random sessions, hashed session tokens in Postgres, HttpOnly cookies, server-side restaurant binding.
- Restaurant identity comes from the server session or trusted config. NEVER from a client-supplied `restaurantId`.
- Every tenant-owned query is scoped by `restaurant_id`.
- Never store plaintext passwords, TOTP seeds, tokens, keys — in DB, code, fixtures, logs, commits, or docs.
- Tests use deterministic, clearly test-only secrets.
- Do not trust `X-Forwarded-For` unless the proxy boundary is configured correctly.
- Validate external URLs (SSRF, open redirects, mixed content, untrusted HTML).
- QR/table tokens are bearer capabilities: crypto-random, never logged, never exposed in admin leaks.
- Authorization is enforced in the API on every protected operation. Hidden UI ≠ authorization.
- Security changes require negative tests (unauthenticated, cross-tenant, malformed, cross-origin, expired, replay — as relevant).

## 8. Database

- Parameterized SQL for every value. Explicit column lists, no `SELECT *`.
- Never edit an applied migration. Add a new numbered one.
- Prefer additive changes; destructive/rename changes need expand-and-contract and a deploy order.
- Constraints enforce invariants. Indexes follow real query patterns.
- Never run destructive migrations, resets, truncates, or volume deletes without explicit user approval of that exact action.
- Schema change ships with updated queries, contracts, tests, and docs.

## 9. Tests

- Test behavior, not implementation details.
- Domain/application: invariants, edge cases, failure paths.
- API: status codes, contracts, validation, authn/authz, tenant isolation.
- Repositories: against real Postgres when practical.
- Web: user-visible states and interactions.
- Never weaken or delete a failing test to get green. Understand it, fix the code, or document why.
- Unavailable dependency → state which checks were skipped and why. Never fabricate output.

## 10. Dependencies, CI, git

- pnpm only. Never create npm/yarn lockfiles. Keep `pnpm-lock.yaml` in sync; CI uses `--frozen-lockfile`.
- No new dependency without justification (need, size, security, why not existing). No casual Node/pnpm version changes.
- CI is the merge gate: `format:check`, `lint`, `typecheck`, `test`, `build`. Never remove steps, raise `--max-warnings`, drop `--frozen-lockfile`, or loosen version pins.
- CI has `permissions: contents: read` and no secrets. No CD/deploy pipelines unless tasked.
- Conventional Commits (`feat(api): …`, `fix(auth): …`, `test(web): …`, `docs: …`).
- PR descriptions in pt-BR, starting with `O objetivo desse PR (pull request) é ...`, then what changed, validations actually run, migrations/limitations (per `.github/PULL_REQUEST_TEMPLATE.md`).
- Never rewrite history, force-push, delete branches, change repo settings, or merge unless explicitly asked.
- Never commit secrets, `.env`, build output, local DBs, or machine-specific files.

## 11. Scope and decisions

- The task and its acceptance criteria define scope. Non-goals are hard limits.
- No speculative services, queues, jobs, caches, public APIs, tables, or env vars.
- New architectural decision → short proposal → approval → ADR in `docs/adr/`. ADR status must be truthful (Proposed ≠ Accepted).
- Code conflicts with an ADR → report it and ask which governs.
- Done = acceptance criteria met, boundaries respected, all checks green with real output shown, no secrets/debug/dead code/unexplained TODOs, final report in the §2 format.

## 12. End of file

END-MARKER: `CARDAPIO-RULES-V2-OK`

If you reached this line, quote the marker in your first response as required by §0.
