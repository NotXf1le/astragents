# Astragents Cloud

The browser starts a durable research job. The service manages identity, consent,
credits/BYOK, scientific artifacts and results. Signed QStash callbacks progress
jobs without an open browser tab. The Python implementation is a differential
scientific reference, not a participant runtime.

## Local development

From the repository root, install dependencies with `npm ci` and `npm --prefix cloud ci`.
Run `npm --prefix cloud run init:dev` to create local development secrets, then
`npm --prefix cloud run build` and `npm --prefix cloud run dev:local`.
The local launcher uses an isolated local database and artifacts. It does not
connect to the Astragents production service. The loopback-only development launcher enables its local development identity. Never enable development authentication on a deployed instance. Live research requires separate provider and scheduler configuration.

## Deployment

Allocate your own D1 database, R2 bucket and asset binding. Use the provided
`wrangler.jsonc` or the hosting example, then configure the deployment's own
origin and secrets; do not copy another installation's configuration.
Apply `migrations/` in order on an empty database. Never rewrite an applied migration.
The complete deployment build is `npm --prefix cloud run build`.
Follow the host's documentation for provisioning and secret storage.
Set account identity, scheduler, provider and research gates independently;
keep research disabled until its integration tests pass. Store credentials
only on the server, never in the frontend or in version control.

## Validation

`npm --prefix cloud run check` runs type checking, schema validation, Cloud tests,
Python pipeline tests and differential reference tests. Real provider calls and
external scientific queries are not part of the normal offline test suite.
The API contract is in [API.md](API.md); scientific rules are in
[the protocol](../benchmarks/README.md#scientific-protocol-and-evaluation-design).
