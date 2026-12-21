[English](./errors.md) | **Français**

# Catalogue d'erreurs — @raiton/integrations

Chaque erreur publique expose un code stable `INTEGRATIONS_*`, un message français par défaut, un statut HTTP, des détails optionnels et une ancre de documentation. Les codes ne révèlent jamais de secret, de credential ni l'existence d'un enregistrement d'un autre tenant.

| Code | Statut | Signification | Remédiation |
|---|---|---|---|
| `INTEGRATIONS_CONFIG_INVALID` | 500 | Configuration invalide. | Corrigez les champs signalés ; exécutez `raiton integrations doctor`. |
| `INTEGRATIONS_CONFIG_EXISTS` | 409 | Une configuration existe déjà. | Relancez avec `--force` pour la remplacer. |
| `INTEGRATIONS_CONTRACT_INCOMPATIBLE` | 500 | Version de configuration ou contrat incompatible. | Suivez le guide de migration et alignez `configVersion`. |
| `INTEGRATIONS_CAPABILITY_UNKNOWN` | 500 | Capacité inconnue. | Utilisez un identifiant, code ou alias de `CAPABILITIES`. |
| `INTEGRATIONS_CAPABILITY_DEPENDENCY` | 500 | Dépendance de capacité manquante. | Activez la capacité requise (fail-closed). |
| `INTEGRATIONS_CAPABILITY_DISABLED` | 403 | Capacité désactivée. | Activez-la dans la configuration ou via `raiton integrations init`. |
| `INTEGRATIONS_SECRET_MISSING` | 500 | Secret requis absent. | Définissez `INTEGRATIONS_ENCRYPTION_KEY` et `INTEGRATIONS_SIGNING_KEY`. |
| `INTEGRATIONS_ADAPTER_MISSING` | 500 | Aucun adaptateur configuré. | Fournissez `MemoryIntegrationsAdapter`, un adaptateur généré ou montez le plugin. |
| `INTEGRATIONS_ADAPTER_INCOMPLETE` | 500 | Adaptateur incomplet. | Implémentez les opérations manquantes ; régénérez l'adaptateur. |
| `INTEGRATIONS_CONNECTOR_INVALID` | 422 | Déclaration de connecteur invalide. | Corrigez id, fournisseur, auth, schémas et environnements. |
| `INTEGRATIONS_CONNECTOR_NOT_FOUND` | 404 | Connecteur introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `INTEGRATIONS_CONNECTOR_CONFLICT` | 409 | Identifiant de connecteur déjà existant. | Utilisez un autre identifiant ou mettez à jour l'existant. |
| `INTEGRATIONS_CONNECTOR_DISABLED` | 409 | Connecteur désactivé. | Activez-le ou mettez en pause/reprenez les jobs. |
| `INTEGRATIONS_CONNECTOR_INCOMPATIBLE` | 409 | Connecteur incompatible après dérive de schéma. | Corrigez le schéma fournisseur ou redéclarez la version. |
| `INTEGRATIONS_CONNECTION_NOT_FOUND` | 404 | Connexion introuvable dans le périmètre. | Vérifiez l'identifiant et le tenant. |
| `INTEGRATIONS_CONNECTION_NOT_ACTIVE` | 409 | Connexion non active. | Reconnectez ou réactivez la connexion. |
| `INTEGRATIONS_CONNECTION_RECONNECT_REQUIRED` | 401 | La connexion doit être renouvelée. | Rafraîchissez l'OAuth ou relancez l'autorisation. |
| `INTEGRATIONS_CONNECTION_REVOKED` | 410 | Connexion révoquée. | Créez une nouvelle connexion. |
| `INTEGRATIONS_OAUTH_STATE_INVALID` | 422 | État OAuth absent, expiré ou invalide. | Relancez le flux OAuth avec un nouvel état. |
| `INTEGRATIONS_OAUTH_EXCHANGE_FAILED` | 502 | Échange de jeton OAuth échoué. | Vérifiez les identifiants client, l'URL de redirection et la disponibilité. |
| `INTEGRATIONS_OAUTH_SCOPE_MISMATCH` | 403 | Scopes accordés insuffisants. | Demandez les scopes requis au fournisseur. |
| `INTEGRATIONS_CREDENTIAL_NOT_FOUND` | 404 | Credential introuvable dans le périmètre. | Vérifiez l'identifiant/la connexion. |
| `INTEGRATIONS_CREDENTIAL_EXPIRED` | 401 | Credential expiré. | Rafraîchissez ou faites tourner le credential. |
| `INTEGRATIONS_CREDENTIAL_REVOKED` | 410 | Credential révoqué. | Créez un nouveau credential. |
| `INTEGRATIONS_CREDENTIAL_DECRYPTION_FAILED` | 500 | Déchiffrement du credential impossible. | Vérifiez la clé de chiffrement et sa version. |
| `INTEGRATIONS_SYNC_NOT_FOUND` | 404 | Synchronisation introuvable dans le périmètre. | Vérifiez l'identifiant du job et le tenant. |
| `INTEGRATIONS_SYNC_LOCKED` | 409 | Une synchronisation est déjà en cours pour cette connexion. | Attendez la fin ou reprenez le job existant. |
| `INTEGRATIONS_SYNC_FAILED` | 422 | Synchronisation échouée. | Inspectez l'historique et le code d'erreur ; rejouez si réessayable. |
| `INTEGRATIONS_SYNC_NOT_RESUMABLE` | 409 | Synchronisation non reprenable. | Démarrez une nouvelle synchronisation ou rejouez le job. |
| `INTEGRATIONS_RATE_LIMITED` | 429 | Limite de débit fournisseur atteinte. | Réessayez après le délai annoncé ; le curseur est conservé. |
| `INTEGRATIONS_CIRCUIT_OPEN` | 503 | Circuit breaker ouvert pour ce fournisseur. | Attendez la fermeture ou vérifiez la santé du fournisseur. |
| `INTEGRATIONS_SCHEMA_DRIFT` | 409 | Réponse fournisseur non conforme au schéma déclaré. | Mettez à jour les schémas et redéclarez le connecteur. |
| `INTEGRATIONS_PROVIDER_UNAVAILABLE` | 503 | Fournisseur externe indisponible. | Vérifiez la connectivité et réessayez selon la politique. |
| `INTEGRATIONS_TENANT_REQUIRED` | 403 | Un tenant résolu côté serveur est requis. | Résolvez le tenant côté serveur en mode multi-tenant. |
| `INTEGRATIONS_TENANT_FORBIDDEN` | 403 | Accès au tenant refusé. | Vérifiez le périmètre tenant effectif. |
| `INTEGRATIONS_PERMISSION_DENIED` | 403 | L'acteur n'a pas la permission. | Authentifiez-vous avec le scope requis. |
| `INTEGRATIONS_QUOTA_EXCEEDED` | 429 | Quota d'intégrations dépassé. | Inspectez la dimension/limite et augmentez les quotas si voulu. |
| `INTEGRATIONS_VALIDATION_FAILED` | 422 | Requête invalide. | Corrigez le champ signalé. |
| `INTEGRATIONS_DESTRUCTIVE_CONFIRMATION_REQUIRED` | 409 | Opération destructive sans confirmation. | Passez `--yes` ou `--force`. |
| `INTEGRATIONS_IDEMPOTENCY_CONFLICT` | 409 | Opération déjà traitée avec un autre contenu. | Réutilisez la clé/résultat d'origine. |
| `INTEGRATIONS_NOT_IMPLEMENTED` | 501 | Opération non implémentée. | Utilisez une action supportée ou mettez à jour le paquet. |
