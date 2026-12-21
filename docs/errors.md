**English** | [Français](./errors.fr.md)

# Error catalogue — @raiton/integrations

Every public error exposes a stable `INTEGRATIONS_*` code, a French default message, an HTTP status,
optional details and a documentation anchor. Codes never reveal secrets, credentials or whether a
foreign tenant record exists.

| Code | Status | Meaning | Remediation |
|---|---|---|---|
| `INTEGRATIONS_CONFIG_INVALID` | 500 | Configuration is invalid. | Fix the reported fields; run `raiton integrations doctor`. |
| `INTEGRATIONS_CONFIG_EXISTS` | 409 | Configuration already exists. | Re-run with `--force` to replace it. |
| `INTEGRATIONS_CONTRACT_INCOMPATIBLE` | 500 | Config or contract version is incompatible. | Follow the migration guide and align `configVersion`. |
| `INTEGRATIONS_CAPABILITY_UNKNOWN` | 500 | Unknown capability. | Use an id, code or alias from `CAPABILITIES`. |
| `INTEGRATIONS_CAPABILITY_DEPENDENCY` | 500 | A capability dependency is missing. | Enable the required capability (dependencies are fail-closed). |
| `INTEGRATIONS_CAPABILITY_DISABLED` | 403 | Capability is disabled. | Enable it in configuration or via `raiton integrations init`. |
| `INTEGRATIONS_SECRET_MISSING` | 500 | A required secret is absent. | Define `INTEGRATIONS_ENCRYPTION_KEY` and `INTEGRATIONS_SIGNING_KEY`. |
| `INTEGRATIONS_ADAPTER_MISSING` | 500 | No persistence adapter is configured. | Provide `MemoryIntegrationsAdapter`, a generated adapter, or mount the plugin. |
| `INTEGRATIONS_ADAPTER_INCOMPLETE` | 500 | Adapter lacks required operations. | Implement the missing operations named in details; regenerate the adapter. |
| `INTEGRATIONS_CONNECTOR_INVALID` | 422 | Connector declaration is invalid. | Fix id, provider, auth, schemas and environments. |
| `INTEGRATIONS_CONNECTOR_NOT_FOUND` | 404 | Connector not found in scope. | Check the connector id and tenant. |
| `INTEGRATIONS_CONNECTOR_CONFLICT` | 409 | Connector id already exists. | Use another id or update the existing connector. |
| `INTEGRATIONS_CONNECTOR_DISABLED` | 409 | Connector is disabled. | Enable it or pause/resume jobs according to policy. |
| `INTEGRATIONS_CONNECTOR_INCOMPATIBLE` | 409 | Connector marked incompatible after schema drift. | Fix provider schema or redeclare the connector version. |
| `INTEGRATIONS_CONNECTION_NOT_FOUND` | 404 | Connection not found in scope. | Check the connection id and tenant. |
| `INTEGRATIONS_CONNECTION_NOT_ACTIVE` | 409 | Connection is not active. | Reconnect or reactivate the connection. |
| `INTEGRATIONS_CONNECTION_RECONNECT_REQUIRED` | 401 | Connection must be renewed. | Refresh OAuth or restart authorization. |
| `INTEGRATIONS_CONNECTION_REVOKED` | 410 | Connection was revoked. | Create a new connection. |
| `INTEGRATIONS_OAUTH_STATE_INVALID` | 422 | OAuth state is missing, expired or invalid. | Restart the OAuth flow with a fresh state. |
| `INTEGRATIONS_OAUTH_EXCHANGE_FAILED` | 502 | OAuth token exchange failed. | Check client credentials, redirect URI and provider availability. |
| `INTEGRATIONS_OAUTH_SCOPE_MISMATCH` | 403 | Granted scopes are insufficient. | Request the required scopes from the provider. |
| `INTEGRATIONS_CREDENTIAL_NOT_FOUND` | 404 | Credential not found in scope. | Check the credential id/connection. |
| `INTEGRATIONS_CREDENTIAL_EXPIRED` | 401 | Credential expired. | Refresh or rotate the credential. |
| `INTEGRATIONS_CREDENTIAL_REVOKED` | 410 | Credential was revoked. | Create a new credential. |
| `INTEGRATIONS_CREDENTIAL_DECRYPTION_FAILED` | 500 | Credential could not be decrypted. | Verify encryption key and key version. |
| `INTEGRATIONS_SYNC_NOT_FOUND` | 404 | Synchronization job not found in scope. | Check the job id and tenant. |
| `INTEGRATIONS_SYNC_LOCKED` | 409 | A sync is already running for this connection. | Wait for completion or resume the existing job. |
| `INTEGRATIONS_SYNC_FAILED` | 422 | Synchronization failed. | Inspect job history and error code; replay if retryable. |
| `INTEGRATIONS_SYNC_NOT_RESUMABLE` | 409 | Sync job cannot be resumed. | Start a new sync or replay the failed job. |
| `INTEGRATIONS_RATE_LIMITED` | 429 | Provider rate limit reached. | Retry after advertised delay; cursor is preserved. |
| `INTEGRATIONS_CIRCUIT_OPEN` | 503 | Circuit breaker is open for this provider. | Wait until the circuit half-opens or inspect provider health. |
| `INTEGRATIONS_SCHEMA_DRIFT` | 409 | Provider response no longer matches declared schema. | Update connector schemas and redeclare the connector. |
| `INTEGRATIONS_PROVIDER_UNAVAILABLE` | 503 | External provider unavailable. | Check connectivity and retry according to policy. |
| `INTEGRATIONS_TENANT_REQUIRED` | 403 | A server-resolved tenant is required. | Resolve tenant server-side in multi-tenant mode. |
| `INTEGRATIONS_TENANT_FORBIDDEN` | 403 | Tenant access refused. | Check the effective tenant scope. |
| `INTEGRATIONS_PERMISSION_DENIED` | 403 | Actor lacks permission. | Authenticate with the required scope. |
| `INTEGRATIONS_QUOTA_EXCEEDED` | 429 | Configured integration quota is exceeded. | Inspect dimension/limit and raise quotas if intended. |
| `INTEGRATIONS_VALIDATION_FAILED` | 422 | Request is invalid. | Fix the reported field. |
| `INTEGRATIONS_DESTRUCTIVE_CONFIRMATION_REQUIRED` | 409 | Destructive operation requires confirmation. | Pass `--yes` or `--force`. |
| `INTEGRATIONS_IDEMPOTENCY_CONFLICT` | 409 | Operation already processed with different content. | Reuse the original key/result. |
| `INTEGRATIONS_NOT_IMPLEMENTED` | 501 | Operation not implemented. | Use a supported action or upgrade the package. |
