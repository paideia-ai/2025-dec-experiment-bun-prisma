# 2025 Dec — Bun + Prisma driver adapter experiment

This repo is an archived experiment exploring whether Prisma’s Driver Adapter API can be backed by Bun’s built-in PostgreSQL client (`Bun.sql`), instead of Node drivers like `pg`.

It contains:

- `packages/adapter-bun-postgres`: a proof-of-concept Prisma Driver Adapter using `Bun.sql`.
- `packages/demo`: a minimal Prisma project + script that uses the adapter against Postgres.

## Why this is interesting

Bun ships a built-in SQL client with a postgres driver (`Bun.sql`) and a postgres.js-inspired API:

- `await Bun.sql.connect(urlOrOptions)`
- `await sql.unsafe("select $1", [value])`
- `await sql.reserve()` / `await reserved.release()` for a dedicated connection (useful for transactions)

Prisma 7 requires a driver adapter when connecting directly to a database.

## Resolution / recommendation

This experiment works for basic CRUD, but it is **not recommended for production** (even “low-stake”) without accepting correctness risk.

The key blocker is **type metadata**:

- Prisma’s driver adapter interface expects the adapter to return `SqlResultSet` with accurate `columnTypes` (Prisma uses these types for serialization/conversion).
- Node `pg` exposes Postgres field metadata (including OIDs / type IDs) per query result, enabling deterministic mapping (see Prisma’s `@prisma/adapter-pg`).
- Bun’s built-in postgres client currently does **not** expose column type IDs / OIDs / field metadata for results.

Because of that, this adapter has to **infer column types** from returned JS values (and strings), which can be ambiguous and silently wrong. Examples:

- `BIGINT` and `NUMERIC` frequently come back as strings, which are indistinguishable from actual `TEXT` that happens to look numeric.
- JSON values come back as objects, which can’t be reliably distinguished from other object-ish values without metadata.
- Empty result sets provide no sample rows to infer from.

These issues can produce “looks fine but wrong result” bugs, which are hard to detect and debug in production.

### What would make this viable

This direction becomes much more credible if Bun exposes result field metadata (column names + column type IDs/OIDs) for Postgres queries.

With that, the adapter can implement the same deterministic mapping strategy as `@prisma/adapter-pg`.

## How to run locally

Prereqs:

- Bun 1.3+ (the experiment was built with Bun 1.3.6).
- PostgreSQL running locally.
- `DATABASE_URL` pointing at an existing database.

Example:

```sh
export DATABASE_URL=postgresql://selveskii@localhost/prisma_bun
```

Install:

```sh
cd experiment-bun-prisma
bun install
```

Migrate + generate client:

```sh
cd packages/demo
bun run migrate
bun run generate
```

Run the demo:

```sh
cd packages/demo
bun run dev
```

## Code notes

- Adapter entrypoint: `packages/adapter-bun-postgres/src/index.ts`
- Factory + adapter implementation: `packages/adapter-bun-postgres/src/prisma-bun-postgres.ts`
- Inference/mapping logic (the main compromise): `packages/adapter-bun-postgres/src/row-mapping.ts`
- Demo script: `packages/demo/src/index.ts`

## Prisma 7 config note

Prisma 7.2 expects the connection URL for CLI commands (migrate/studio/etc.) to come from `prisma.config.ts`, not `schema.prisma`.

See: `packages/demo/prisma.config.ts`

