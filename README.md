# MONSTERA AI

MONSTERA AI is a private alpha integration of the T1–T12 application modules. The current main branch includes the integrated Next.js app, Google OIDC flow, PostgreSQL/Drizzle data layer, Redis-backed limits, model registry, provider adapters, chat streaming, and cost/privacy policy checks.

## Current status — 2026-12-04

- The exact PR #2 source head passed all seven pre-merge checks; post-merge main verification passed on commit `4e7e355`.
- Live external AI API calls: 0. Provider and OAuth tests use fixtures; live endpoint behavior is unverified.
- Production deployments: 0. No live-user operation is verified.
- Google OAuth, managed Neon/Upstash connectivity, provider behavior and billing have not been verified with live accounts.
- Paid credit settlement remains disabled. Internal estimates, request caps and registry prices do not control or prove a provider's actual bill.
- Browser chat history is stored in plaintext IndexedDB. It is not encrypted at rest.
- Local Ollama and Venice support are not part of the current main snapshot.

The CI checks cover frozen dependency installation, typecheck, lint, unit/fixture tests, browser journeys, localhost HTTP checks, disposable PostgreSQL and Redis checks, and container smoke. Green CI verifies those isolated checks; it does not certify external account configuration, live provider behavior, production deployment, or charges.

## Run locally

Use Node.js 22 and pnpm 9.15.9:

    corepack pnpm install --frozen-lockfile
    corepack pnpm typecheck
    corepack pnpm lint
    corepack pnpm test
    corepack pnpm build
    corepack pnpm dev

The local browser suite uses Playwright and the app's mock fixtures. CI provisions its browser automatically. On Windows, Next standalone trace packaging can fail if the OS blocks symbolic-link creation; use a symlink-capable environment to reproduce the Linux CI build.

## Environment setup

Copy `.env.example` to `.env.local`. Keep credentials out of Git and use nonproduction accounts.

- `ALPHA_BASIC_USER` / `ALPHA_BASIC_PASSWORD`: temporary alpha access gate, not user identity.
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`: OAuth Web client. Register `MONSTERA_PUBLIC_ORIGIN/api/auth/google/callback`.
- `MONSTERA_PUBLIC_ORIGIN`: public origin; HTTPS outside local development.
- `MONSTERA_SESSION_SECRET`: at least 32 random UTF-8 bytes.
- `DATABASE_URL`: nonproduction PostgreSQL/Neon database.
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`: Redis-backed rate limiting.
- `OPENROUTER_API_KEY` / `DEEPINFRA_API_KEY`: server-side provider credentials.
- `MONSTERA_FREE_CHAT_ENABLED`: defaults to disabled; enables only the configured alpha chat path.
- `MONSTERA_ALPHA_APPROVED_MODELS`: exact `provider:model` allowlist.
- `MONSTERA_ALPHA_DAILY_REQUEST_CAP`: per-user daily request ceiling. This is a request count, not a spending ceiling.

Do not enable provider calls until provider data handling, exact model pricing, upstream spending limits, and account-level controls have been reviewed.

## Release and data notes

- OAuth and provider integrations have automated fixture coverage; real sign-in and external requests remain unverified.
- Chat content is not intentionally stored by the server. The browser keeps conversation history in plaintext IndexedDB, scoped by authenticated user ID.
- Database migrations and billing helpers are tested against disposable fixtures. Production migration, paid credit settlement, backups, monitoring, and rollback have not been verified.
- See [release gates](docs/RELEASE_GATES.md) before any deployment or live-account test.

## Credit hold wiring — isolated evaluation only

- `/api/chat` requires UUID `X-Monstera-Request-Id` when the isolated credit test mode is enabled. Retries reuse the same request ID and payload.
- `MONSTERA_INTERNAL_CREDIT_TEST_MODE=true` enables existing `holdCredits` and `settleCredits` helpers only outside production. It defaults to false and production rejects it; paid billing stays disabled.
- The simulation treats one internal test credit as one estimated USD-micro. It estimates output cost from `usage.outputTokens`, or from characters if usage is absent. It does not reconcile input fees, billed-but-undelivered usage, or provider invoice differences; this is not a real charging formula.
- A bounded `ttlSeconds` value controls reservation expiry; chat currently requests 120 seconds. Manual reclaim at `POST /api/internal/credits/reclaim` requires a strong `MONSTERA_RECLAIM_OPERATOR_KEY`, same-origin request, test mode, and nonproduction `NODE_ENV`.
- Tests use fixture databases and mocked provider responses. They do not make real provider or production database calls.

## Solana wallet sign-in and token tiers

- Wallets are first linked to an existing Google-authenticated account. A previously linked wallet can later sign in with an Ed25519 message signature; wallet-only account creation is disabled.
- A random 32-byte challenge is bound to the configured origin and a five-minute HttpOnly cookie. Redis marks a valid challenge consumed once. The browser asks the wallet extension to sign; MONSTERA never requests a seed phrase or private key.
- Tier checks read the exact configured SPL mint through `getTokenAccountsByOwner` and apply integer token thresholds. Missing thresholds disable promotion; RPC failure lowers the tier to free without changing credits.
- Daily internal grants use a transaction and the `wallet_grants(user_id, day)` composite primary key. Token holdings do not convert to monetary value.
- The migration was generated by `drizzle-kit`. Real wallet-extension signing and real Google OAuth login in staging remain required before proceeding; no production migration or live token RPC was performed.
