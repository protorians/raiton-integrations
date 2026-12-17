# @raiton/integrations — Integrations

**English** | [Français](./README.fr.md)

> Connectors, OAuth tokens, rate limiting, retries, typed clients and synchronization.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/integrations` provides the integration framework for third-party services: connectors, OAuth connections, token storage and rotation, rate limiting, retries, typed clients, webhooks and incremental synchronization. It is consumed by business kits and by `@raiton/trust`, `@raiton/payments` and `@raiton/notify`.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `connectors` | Connector declaration, capabilities, schemas and environments. | — |
| `oauth` | OAuth2/OIDC authorization, callback, tokens, refresh and revocation. | connectors |
| `credentials` | Encrypted storage, rotation, scopes and token verification. | oauth |
| `rate-limit` | Provider quotas, backoff, queues and header compliance. | connectors |
| `retries` | Idempotent retries, DLQ, transient errors and circuit breaker. | rate-limit |
| `clients` | Typed clients generated from connector schemas. | connectors |
| `sync` | Full or incremental synchronization, cursors, conflicts and resume. | clients |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `integrations.connect`, `integrations.sync`, `integrations.status`.
- **CLI**: `raiton integrations init`, `raiton integrations connect`, `raiton integrations sync`, `raiton integrations doctor`.
- **Studio**: admin resources generated from contracts.

## Dependencies

- **`@raiton/auth`**: users, organizations, consent and scopes.
- **`@raiton/vault`**: token encryption and rotation.
- **`@raiton/webhooks`**: provider events and delivery.
- **`@raiton/queues`**: sync jobs, retries and DLQ.
- **`@raiton/compliance`**: credential retention and deletion.
- **`@raiton/studio`**: connection status and replay.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-integrations-foundation/spec.md
$speckit-plan specs/001-integrations-foundation/spec.md
$speckit-tasks specs/001-integrations-foundation/spec.md
```
