# @raiton/integrations — Intégrations

[English](./README.md) | **Français**

> Connecteurs, OAuth tokens, rate-limit, retries, clients typés et synchronisations.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.23.2-beta.51`

## Rôle

`@raiton/integrations` fournit le cadre d'intégration aux services tiers : connecteurs, connexions OAuth, stockage et rotation de tokens, rate-limit, retries, clients typés, webhooks et synchronisations incrémentales. Il est consommé par les kits métier et par `@raiton/trust`, `@raiton/payments` et `@raiton/notify`.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `connectors` | Déclaration de connecteurs, capacités, schémas et environnements. | — |
| `oauth` | Autorisation OAuth2/OIDC, callback, tokens, refresh et révocation. | connectors |
| `credentials` | Stockage chiffré, rotation, scopes et vérification des tokens. | oauth |
| `rate-limit` | Quotas fournisseur, backoff, files d'attente et respect des en-têtes. | connectors |
| `retries` | Retries idempotents, DLQ, erreurs transitoires et circuit breaker. | rate-limit |
| `clients` | Clients typés générés depuis les schémas de connecteur. | connectors |
| `sync` | Synchronisations complètes ou incrémentales, curseurs, conflits et reprise. | clients |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `integrations.connect`, `integrations.sync`, `integrations.status`.
- **CLI** : `raiton integrations init`, `raiton integrations connect`, `raiton integrations sync`, `raiton integrations doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Dépendances

- **`@raiton/auth`** : utilisateurs, organisations, consentement et scopes.
- **`@raiton/vault`** : chiffrement et rotation des tokens.
- **`@raiton/webhooks`** : événements fournisseur et livraison.
- **`@raiton/queues`** : sync jobs, retries et DLQ.
- **`@raiton/compliance`** : rétention et suppression des credentials.
- **`@raiton/studio`** : état des connexions et replay.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-integrations-foundation/spec.md
$speckit-plan specs/001-integrations-foundation/spec.md
$speckit-tasks specs/001-integrations-foundation/spec.md
```
