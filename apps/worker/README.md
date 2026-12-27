# Worker de processamento (`@cardapio/worker`)

Worker assíncrono em Node.js separado do ciclo HTTP da API.

## Responsabilidades

- **Outbox Relay (`OutboxRelay`)**: lê lotes pendentes de `capture_outbox_events` com `FOR UPDATE SKIP LOCKED`, publica na fila BullMQ (`capture-processing`) com `jobId` determinístico e aplica backoff exponencial com jitter em falhas transitórias do Redis, movendo eventos esgotados para `dead_letter` (e falhando o job associado para visibilidade no painel).
- **Consumidor BullMQ (`CaptureJobRunner`)**: assume o job atomicamente no PostgreSQL (idempotente para mensagens duplicadas e reentrega), atualiza `last_heartbeat_at`, aplica timeout por execução e registra `attempt_count`, `duration_ms` e `failure_reason` sanitizado.
- **Processador (`PythonPhotogrammetryProcessor` / `CaptureValidationProcessor`)**: porta `CaptureProcessor` que aciona o worker Python isolado (`apps/photogrammetry-worker`) com diretório temporário `0700`, limpeza em sucesso/falha, otimização Meshopt/KTX2 (`glb-tools-cli`), validação Khronos `gltf-validator` e registro imutável/versionado em `capture_model_artifacts` e `MODEL_STORAGE_DIR`.

## Execução local

```sh
pnpm --filter @cardapio/contracts build
uv venv apps/photogrammetry-worker/.venv --python 3.11
uv pip install --python apps/photogrammetry-worker/.venv -e "apps/photogrammetry-worker[dev]"
pnpm --filter @cardapio/worker dev
```
