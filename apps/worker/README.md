# Worker de processamento (`@cardapio/worker`)

Worker assíncrono em Node.js separado do ciclo HTTP da API.

## Responsabilidades

- **Outbox Relay (`OutboxRelay`)**: lê lotes pendentes de `capture_outbox_events` com `FOR UPDATE SKIP LOCKED`, publica na fila BullMQ (`capture-processing`) com `jobId` determinístico e aplica backoff exponencial com jitter em falhas transitórias do Redis, movendo eventos esgotados para `dead_letter` (e falhando o job associado para visibilidade no painel).
- **Consumidor BullMQ (`CaptureJobRunner`)**: assume o job atomicamente no PostgreSQL (idempotente para mensagens duplicadas e reentrega), atualiza `last_heartbeat_at`, aplica timeout por execução e registra `attempt_count`, `duration_ms` e `failure_reason` sanitizado.
- **Processador (`CaptureValidationProcessor`)**: porta `CaptureProcessor` que valida integridade SHA-256 e leitura das fotos sanitizadas em `CAPTURE_STORAGE_DIR` sem bloquear a API, pronta para acoplar o motor 3D nas próximas etapas.

## Execução local

```sh
pnpm --filter @cardapio/contracts build
pnpm --filter @cardapio/worker dev
```
