# 3. SQLite through `node:sqlite`

**Decision.** `DictamenRepository` is implemented over Node's built-in `node:sqlite`: one table,
`dictamenes (id, created_at, verdict, json)`.

**Why.** Dictámenes are written once and read by id or by recency, in a single process. An embedded
file database covers that with no server and no native dependency to compile, and Node 24 or newer
ships the driver. The full dictamen is stored as JSON, so the schema does not follow the domain.

**Consequences.** `DATABASE_PATH` is the only storage setting; Docker keeps it on a volume. The
repository contract tests run against both the SQLite and the in-memory implementation.
