# Cardápio AR

Monorepo em TypeScript para cardápio digital de restaurantes com preparação para visualização 3D/AR. No estágio atual de piloto single-tenant, o projeto já implementa autenticação administrativa com MFA (TOTP), CRUD de pratos, gerenciamento de mesas e QR Codes, cardápio público e fluxo guiado de captura de fotos 3D com sanitização de metadados.

## Funcionalidades atuais

- **Autenticação administrativa (`apps/api` + `apps/web`)**: login por e-mail, senha (`scrypt`) e TOTP de 6 dígitos (RFC 6238), sessões opacas com hash SHA-256 no PostgreSQL, cookie `HttpOnly` (`SameSite=Lax`, prefixo `__Host-` e `Secure` em produção), validação de `Origin` contra CSRF e rate limiting por conta/IP.
- **Gestão de pratos (`/admin`)**: criação, listagem, edição e desativação lógica de pratos com categoria, preço em centavos, descrição e imagem de capa.
- **Mesas e QR Codes (`/admin`)**: cadastro de mesas, ativação/desativação, geração de QR Code para download/impressão e rotação do token público.
- **Cardápio público (`/menu/:token` e `GET /dishes`)**: exibição rápida de pratos ativos agrupados por categoria, com cache HTTP/ETag em `GET /public/tables/:token`, foto 2D ampliável com zoom e informações completas do prato como caminho primário suportado (Safari iOS e Chrome Android), prévia 3D interativa com `<model-viewer>`, troca de prato no mesmo viewer e prefetch limitado por intenção/rede/memória. A entrada explícita em AR está disponível para pratos com foto de capa HTTPS válida e GLB publicado. Safari iOS abre Quick Look e Chrome Android tenta Scene Viewer; modelos sem AR compatível continuam disponíveis para inspeção 3D e a foto 2D permanece como fallback quando a prévia falha. Eventos públicos mínimos são enviados sem bloquear a interface e exportados como CSV autenticado no painel.
- **Captura guiada de fotos 3D (`/admin/dishes/:id/capture`)**: fluxo mobile-first com checklist de preparo, câmera traseira guiada (`getUserMedia` + fallback de upload), rascunho local em `IndexedDB`, validação do protocolo `v1` no cliente e no servidor, remoção de metadados EXIF/GPS/XMP/COM e gravação fora de diretórios públicos.
- **Worker assíncrono (`apps/worker` + `apps/photogrammetry-worker`)**: relay de Transactional Outbox (`capture_outbox_events`), fila Redis/BullMQ (`capture-processing`), consumidor idempotente com heartbeat, retry limitado com backoff exponencial + jitter, pipeline Python isolado de reconstrução/otimização GLB (Meshopt/KTX2 + `gltf-validator`), artefatos versionados imutáveis (`capture_model_artifacts`), consulta de status por prato/captura (`GET /admin/dishes/processing-status`, `GET /admin/dishes/:id/processing-status`, `GET /admin/dishes/:id/captures/:captureId/job`), atualização no painel com polling moderado/backoff e prévia 3D autenticada.
- **Controle de qualidade, publicação versionada e auditoria (`/admin`)**: painel de revisão com viewer Three.js (rotação, zoom e reset), exibição de data, status, tamanho e resultado detalhado da validação técnica, bloqueio de GLB não validado, aprovação/publicação transacional e idempotente de versões imutáveis com rollback e despublicação, rejeição com solicitação de reprocessamento ou nova captura, invalidação do cache do cardápio público (`PublicMenuCache` + `menu_cache_version`/ETag) e trilha de auditoria append-only (`model_publication_audit_logs`).

## Estrutura do repositório

```text
.
├── .github/workflows/ci.yml      # Pipeline de CI (format:check, lint, typecheck, test, build)
├── apps/
│   ├── api/                      # API Hono + PostgreSQL (pg)
│   │   ├── migrations/           # Migrations SQL numeradas (001 a 011)
│   │   ├── scripts/              # Bootstrap inicial do administrador (bootstrap-admin.ts)
│   │   └── src/
│   │       ├── domain/           # Entidades, erros e interfaces de repositório
│   │       ├── application/      # Casos de uso, senha, TOTP e sanitizadores de imagem
│   │       ├── infrastructure/   # Repositórios PostgreSQL, storage local e fila BullMQ
│   │       ├── presentation/     # Rotas HTTP Hono, mappers e guards de segurança
│   │       └── __tests__/        # Testes automatizados e fixtures
│   ├── web/                      # SPA React 19 + Vite 6 + Hono RPC client
│   │   └── src/
│   │       ├── admin/            # Login, gestão de pratos e mesas/QR
│   │       ├── public/           # Cardápio público acessível por QR Code
│   │       └── capture/          # Fluxo guiado 3D (components, hooks, services, __tests__)
│   ├── photogrammetry-worker/    # Pipeline Python isolado de reconstrução e otimização GLB
│   └── worker/                   # Worker BullMQ + Outbox Relay fora do ciclo HTTP
├── docs/adr/                     # Architecture Decision Records (ADRs 0001–0004)
├── infra/docker/                 # Docker Compose com PostgreSQL, Redis e OpenTelemetry locais
├── packages/contracts/           # Schemas Zod, DTOs e regras do protocolo v1 (@cardapio/contracts)
├── .env.example                  # Modelo de variáveis de ambiente locais
├── biome.json                    # Configuração do formatador Biome
├── eslint.config.mjs             # Configuração ESLint flat (typescript-eslint)
├── GEMINI.md                     # Regras de engenharia e arquitetura do repositório
├── package.json                  # Scripts raiz e versão pinada do pnpm
├── pnpm-workspace.yaml           # Definição dos workspaces (apps/* e packages/*)
└── tsconfig.base.json            # Configuração strict compartilhada do TypeScript
```

## Requisitos

- **Node.js 22 LTS** (`.nvmrc` define `22`; `engines` exige `>=22 <23`)
- **Corepack habilitado** (fornece `pnpm@10.12.4`, definido em `packageManager`)
- **Docker** com **Docker Compose** (para PostgreSQL 17 e Redis 7 locais)

## Configuração local

### 1. Instalar dependências

```sh
corepack enable
pnpm install --frozen-lockfile
```

### 2. Configurar variáveis de ambiente

Copie `.env.example` para `.env` (o `.env` é ignorado pelo Git e lido pela API e pelo Docker Compose):

```sh
cp .env.example .env
```

Em PowerShell:

```powershell
Copy-Item .env.example .env
```

Antes de iniciar a API ou executar o bootstrap, gere e preencha no `.env`:

- `AUTH_ENCRYPTION_KEY`: chave aleatória de 32 bytes em Base64 para cifrar segredos TOTP (`AES-256-GCM`).

  ```sh
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  ```
- Apenas para o bootstrap inicial do admin (`BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_ADMIN_TOTP_SECRET`): gere um segredo TOTP aleatório em Base32 com ao menos 160 bits (20 bytes) e cadastre o mesmo segredo no aplicativo autenticador do responsável.

> [!IMPORTANT]
> Nunca reutilize chaves ou senhas de desenvolvimento em produção. Após executar o `bootstrap:admin`, remova `BOOTSTRAP_ADMIN_PASSWORD` e `BOOTSTRAP_ADMIN_TOTP_SECRET` do `.env`.

### 3. Subir o PostgreSQL e o Redis e aplicar as migrations

```sh
docker compose --env-file .env -f infra/docker/docker-compose.yml up -d
```

Aplique **todas as 11 migrations** na ordem (`001` a `011`):

**Linux / macOS (com `psql` local e `.env` carregado):**

```sh
for f in apps/api/migrations/*.sql; do
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"
done
```

**Windows PowerShell (usando o `psql` dentro do container Docker, sem precisar instalar `psql` local):**

```powershell
Get-ChildItem apps/api/migrations/*.sql | Sort-Object Name | ForEach-Object {
  Get-Content -Raw $_.FullName | docker compose -f infra/docker/docker-compose.yml exec -T postgres psql -U cardapio -d cardapio -v ON_ERROR_STOP=1
}
```

### 4. Provisionar o usuário administrador inicial

```sh
pnpm --filter @cardapio/api bootstrap:admin
```

Regras do bootstrap ([`apps/api/scripts/bootstrap-admin.ts`](apps/api/scripts/bootstrap-admin.ts)):

- A senha inicial precisa ter entre 15 e 1024 caracteres e não pode conter termos do restaurante/e-mail.
- O script consulta a API Have I Been Pwned por _k-anonymity_ (envia apenas os 5 primeiros caracteres do SHA-1, nunca a senha completa), portanto requer acesso à internet durante o bootstrap.
- O usuário é vinculado explicitamente ao `PILOT_RESTAURANT_ID` configurado no servidor; o cliente nunca escolhe `restaurantId`.

### 5. Executar em desenvolvimento

```sh
pnpm dev
```

- **Web (Vite)**: `http://localhost:5173` (encaminha `/api/*` para a API removendo o prefixo `/api`)
- **API (Hono)**: `http://localhost:3000`
- **Worker (BullMQ + Outbox)**: inicie em paralelo em outro terminal com `pnpm --filter @cardapio/worker dev`
- **Modo enxuto compilado (menor memória/latência local)**: após `pnpm build`, execute `node apps/api/dist/main.js`, `node apps/worker/dist/main.js` e `pnpm --filter @cardapio/web preview --port 5173`
- **Liveness**: `GET http://localhost:3000/health/live` → `{"status":"ok"}`
- **Readiness**: `GET http://localhost:3000/health/ready` → consulta o PostgreSQL e o Redis (se `REDIS_URL` configurada) e retorna HTTP `503` se indisponíveis

Para acompanhar ou encerrar o PostgreSQL preservando o volume `postgres_data`:

```sh
docker compose -f infra/docker/docker-compose.yml ps
docker compose -f infra/docker/docker-compose.yml down
```

## Variáveis de ambiente

| Variável                                              | Obrigatória  | Padrão em `.env.example`                                 | Descrição                                                                      |
| ----------------------------------------------------- | ------------ | -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `NODE_ENV`                                            | Não          | `development`                                            | Em `production`, ativa cookies `__Host-` + `Secure`                            |
| `API_PORT`                                            | Não          | `3000`                                                   | Porta HTTP da API Node.js                                                      |
| `DATABASE_URL`                                        | Sim          | `postgresql://cardapio:cardapio@localhost:5432/cardapio` | String de conexão PostgreSQL                                                   |
| `POSTGRES_HOST_PORT`                                  | Docker       | `5432`                                                   | Porta exposta no host para o container PostgreSQL                              |
| `REDIS_URL`                                           | Worker/Fila  | `redis://localhost:6379`                                 | String de conexão Redis usada pela fila BullMQ e worker                        |
| `REDIS_HOST_PORT`                                     | Docker       | `6379`                                                   | Porta exposta no host para o container Redis                                   |
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` | Docker       | `cardapio`                                               | Credenciais iniciais do container Postgres                                     |
| `PUBLIC_APP_ORIGIN`                                   | Recomendada  | `http://localhost:5173`                                  | Origem permitida para mutações (`Origin`) e geração de URLs de QR Code         |
| `AUTH_ENCRYPTION_KEY`                                 | Sim          | _(vazia)_                                                | Chave Base64 de 32 bytes para cifrar segredos TOTP                             |
| `OTEL_EXPORTER_OTLP_ENDPOINT`                         | Não          | `http://localhost:4318`                                  | Endpoint OTLP/HTTP do collector para traces e métricas da API e workers        |
| `TRUST_PROXY`                                         | Não          | `false`                                                  | Ative `true` apenas atrás de proxy confiável que sobrescreva `X-Forwarded-For` |
| `PILOT_RESTAURANT_ID`                                 | Sim          | `00000000-0000-4000-8000-000000000001`                   | UUID do restaurante do piloto                                                  |
| `PILOT_RESTAURANT_NAME`                               | No bootstrap | `Restaurante Piloto`                                     | Nome do restaurante gravado pelo `bootstrap:admin`                             |
| `CAPTURE_STORAGE_DIR`                                 | Worker / API | `./apps/api/storage/captures`                            | Diretório local (fora de rotas públicas) para fotos sanitizadas                |
| `MODEL_STORAGE_DIR`                                   | Worker / API | `./apps/api/storage/models`                              | Diretório local (fora de rotas públicas) para artefatos `.glb` versionados     |
| `PHOTOGRAMMETRY_MODULE_ROOT`                          | Sim (Worker) | `./apps/photogrammetry-worker/src`                       | Diretório fonte do módulo Python `photogrammetry_worker`                       |
| `PHOTOGRAMMETRY_PYTHON_BIN`                           | Não          | _(autodetect `.venv` / `python`)_                        | Caminho opcional do binário Python usado pelo worker                           |
| `PHOTOGRAMMETRY_ENGINE`                               | Não          | `colmap_openmvs`                                         | Motor 3D (`colmap_openmvs`, `meshroom`, `external_command`)                    |
| `PHOTOGRAMMETRY_TARGET_TRIANGLES`                     | Não          | `35000`                                                  | Alvo de decimação de triângulos preservando silhueta                           |
| `PHOTOGRAMMETRY_MAX_TEXTURE_PX`                       | Não          | `1024`                                                   | Resolução máxima de textura para dispositivos móveis                           |
| `PHOTOGRAMMETRY_MAX_MEMORY_MB`                        | Não          | `2048`                                                   | Limite de memória por job no worker Python                                     |
| `PHOTOGRAMMETRY_ENABLE_KTX2` / `_ENABLE_MESHOPT`      | Não          | `true`                                                   | Ativa compressão KTX2 (quando `toktx`/`ktx` disponível) e Meshopt validado     |
| `BOOTSTRAP_ADMIN_EMAIL`                               | No bootstrap | _(não versionada)_                                       | E-mail do administrador inicial                                                |
| `BOOTSTRAP_ADMIN_PASSWORD`                            | No bootstrap | _(não versionada)_                                       | Senha inicial (>= 15 caracteres); remover após o bootstrap                     |
| `BOOTSTRAP_ADMIN_TOTP_SECRET`                         | No bootstrap | _(não versionada)_                                       | Segredo TOTP Base32 (>= 160 bits); remover após o bootstrap                    |

## Segurança e autenticação administrativa

- Senhas armazenadas somente com `scrypt` (`N=32768`, `r=8`, `p=1`, salt de 128 bits).
- TOTP de 6 dígitos (janela de 30 s, tolerância de ±1 intervalo, uso único por intervalo) com segredo cifrado via AES-256-GCM.
- Sessão única ativa por usuário (novo login revoga a anterior), validade absoluta de 12 h e expiração por inatividade de 30 min, com hash SHA-256 do token salvo no PostgreSQL.
- Mutações em `/auth/*` e `/admin/*` exigem `Origin` igual a `PUBLIC_APP_ORIGIN`.
- Rate limiting em memória por processo: 5 falhas por conta/endereço e 30 falhas por endereço em janelas de 15 minutos (adequado apenas à instância única de piloto).

## Captura guiada de fotos 3D (piloto)

- **Protocolo `v1` (`@cardapio/contracts`)**: mínimo de **20 fotos** (`12` na volta baixa ~40°, `6` na volta elevada ~65° e `2` no topo ~90°), máximo de **36**.
- **Validação e sanitização no servidor**: verificação de assinatura binária (`JPEG`, `PNG` ou `WebP`, até 15 MiB), dimensões reais mínimas (`720×1280 px`, independente de orientação) e remoção de segmentos EXIF/GPS/XMP/COM antes da gravação em `CAPTURE_STORAGE_DIR`.
- **Bloqueio autoritativo**: conjuntos incompletos são bloqueados tanto na interface quanto no endpoint `POST /admin/dishes/:id/captures/:captureId/submit` (HTTP `422`).
- **Câmera ao vivo no celular**: navegadores móveis (iOS Safari e Android Chrome) bloqueiam `getUserMedia` fora de contexto seguro; para testar na rede local com aparelho real, sirva o front-end via **HTTPS** (túnel TLS ou proxy reverso HTTPS encaminhando `/api` para a API).

## Scripts e CI

Na raiz do repositório:

- `pnpm dev`: compila `@cardapio/contracts` e inicia `web` + `api` em paralelo
- `pnpm build`: compila todos os workspaces
- `pnpm typecheck`: executa `tsc --noEmit` nos workspaces
- `pnpm lint`: executa `eslint . --max-warnings 0`
- `pnpm format`: formata os arquivos do repositório com o Biome
- `pnpm format:check`: verifica a formatação com o Biome sem modificar arquivos
- `pnpm test`: compila `@cardapio/contracts` e executa os testes da API (`tsx --test`) e da Web (`vitest run`)

O workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) executa `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test` e `pnpm build` em pushes para `main` e pull requests.

## Observabilidade e baseline de desempenho

O Compose local inicia um collector OTLP em `localhost:4318`; traces resumidos aparecem no log do collector e métricas Prometheus ficam em `localhost:9464/metrics`. API e worker exportam por `OTEL_EXPORTER_OTLP_ENDPOINT`; o frontend usa `/otlp` same-origin, encaminhado pelo Vite local. O collector não persiste dados. Para produção, configure um collector gerenciado e um proxy same-origin `/otlp`.

O relatório, os SLIs/janelas e o roteiro de execução em aparelhos físicos estão em [`docs/performance/e2e-baseline.md`](docs/performance/e2e-baseline.md). A instrumentação não comprova as metas até existir amostra real suficiente por aparelho, navegador, região e rede.

## Documentação e diretrizes

- [ADR 0001 — Fundação em monorepo pnpm](docs/adr/0001-monorepo-foundation.md)
- [ADR 0002 — Sessões opacas e MFA no painel administrativo](docs/adr/0002-admin-authentication.md)
- [ADR 0003 — Captura guiada de fotos e armazenamento sanitizado](docs/adr/0003-guided-dish-photo-capture.md)
- [ADR 0004 — Processamento assíncrono com Transactional Outbox e worker BullMQ](docs/adr/0004-async-capture-processing-outbox-worker.md)
- [ADR 0005 — Pipeline Python de fotogrametria, otimização GLB e artefatos versionados](docs/adr/0005-photogrammetry-glb-pipeline.md)
- [ADR 0006 — Estrutura modular por vertical, fronteiras impostas por lint e contratos tipados](docs/adr/0006-modular-structure-and-boundaries.md)
- [ADR 0007 — Fallback 2D como caminho primário no cardápio público e telemetria agregada de falhas 3D](docs/adr/0007-public-dish-2d-fallback-and-telemetry.md)
- [ADR 0008 — Prévia 3D e posicionamento AR nativo no cardápio público](docs/adr/0008-public-model-viewer-native-ar.md)
- [ADR 0009 — Troca rápida de prato e prefetch limitado](docs/adr/0009-public-dish-switch-prefetch.md)
- [ADR 0010 — Telemetria de desempenho ponta a ponta com OpenTelemetry](docs/adr/0010-e2e-performance-observability.md)
- [ADR 0011 — Analytics mínimos do cardápio público](docs/adr/0011-public-menu-analytics.md)
- [Baseline de desempenho ponta a ponta](docs/performance/e2e-baseline.md)
- Os eventos mínimos do cardápio e a exportação CSV autenticada estão descritos em [ADR 0011](docs/adr/0011-public-menu-analytics.md).
- [Regras de engenharia para agentes (`GEMINI.md`)](GEMINI.md)
