# Cardápio AR

Fundação técnica do monorepo para a Sprint 1. Este repositório prepara o ambiente executável; não implementa o MVP.

## Requisitos

- Node.js 22 LTS
- Corepack habilitado (fornece pnpm 10.12.4 via `packageManager`)
- Docker com Docker Compose

## Configuração local

```sh
corepack enable
pnpm install --frozen-lockfile
```

Copie `.env.example` para `.env` se quiser personalizar as variáveis. O Compose lê `.env` automaticamente. Os valores padrão servem apenas para desenvolvimento local.

```sh
docker compose -f infra/docker/docker-compose.yml up -d
```

Antes de iniciar a API, configure em `.env` (ignorado pelo Git) `AUTH_ENCRYPTION_KEY`, `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` e `BOOTSTRAP_ADMIN_TOTP_SECRET`. Gere a chave de cifragem com um gerenciador de segredos ou `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Gere 20 bytes aleatórios para o segredo TOTP e codifique-os em Base32 usando um autenticador confiável; cadastre o mesmo segredo no aplicativo autenticador do responsável. Nunca use valores gerados por este exemplo em produção.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/001_admin_auth.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/002_admin_totp_mfa.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/003_dishes.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/004_tables.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/005_dish_captures.sql
pnpm --filter @cardapio/api bootstrap:admin
pnpm typecheck
pnpm test
pnpm build
pnpm dev
```

A interface Vite fica em http://localhost:5173 e a API em http://localhost:3000. Verifique a API com `curl http://localhost:3000/health/live`; ela retorna `{"status":"ok"}`. `GET /health/ready` consulta o PostgreSQL e retorna HTTP 503 se o banco estiver indisponível.

## Captura guiada de fotos 3D (piloto)

- As fotos enviadas passam por validação de assinatura binária (JPEG, PNG, WebP), leitura real de dimensões (mínimo 720×1280 px, independente de orientação), remoção de metadados EXIF/GPS no servidor e armazenamento local em `CAPTURE_STORAGE_DIR` (padrão `apps/api/storage/captures`).
- O protocolo padrão (`v1`) exige no mínimo **20 fotos** distribuídas em três voltas (`12` na volta baixa ~40°, `6` na volta elevada ~65° e `2` no topo ~90°, máximo de `36`). Conjuntos incompletos são bloqueados tanto na interface quanto em `POST /admin/dishes/:id/captures/:captureId/submit`.
- Para testar câmera ao vivo (`getUserMedia`) em **iPhone (Safari)** e **Android (Chrome)** reais na rede local, sirva a aplicação Web em contexto seguro **HTTPS** (túnel TLS ou proxy reverso HTTPS apontando para o Vite com `/api` encaminhado para a API), pois navegadores móveis bloqueiam `getUserMedia` em endereços `http://` não-`localhost`.

Confira o PostgreSQL com:

```sh
docker compose -f infra/docker/docker-compose.yml ps
```

O volume `postgres_data` mantém os dados entre reinicializações. Para encerrar sem remover os dados, use `docker compose -f infra/docker/docker-compose.yml down`.

## Scripts

- `pnpm dev`: inicia Web e API em paralelo
- `pnpm build`: compila os workspaces
- `pnpm typecheck`: verifica os tipos strict
- `pnpm lint`: executa ESLint nos fontes TypeScript
- `pnpm test`: executa os testes automatizados dos workspaces

O workflow do GitHub Actions instala com lockfile congelado e executa lint, typecheck, testes e build em pushes para `main` e pull requests.

## Acesso administrativo

A API exige senha e código TOTP de seis dígitos (MFA), conforme o requisito L2 para autenticação. Guarda a senha somente como hash scrypt e armazena o segredo TOTP cifrado com AES-256-GCM; a chave de cifragem fica em `AUTH_ENCRYPTION_KEY` no ambiente do servidor. O código TOTP tem janela de 30 segundos, tolerância de um intervalo e cada intervalo só pode ser usado uma vez. Cada usuário pode ter uma sessão ativa; um novo login revoga a sessão anterior. O hash SHA-256 do token de sessão é persistido no PostgreSQL. O cookie é `HttpOnly`, `SameSite=Lax`, tem validade absoluta de 12 horas e a sessão expira após 30 minutos sem atividade. Em produção ele usa o prefixo `__Host-` e o atributo `Secure`. As mutações de autenticação exigem `Origin` igual a `PUBLIC_APP_ORIGIN`. O login limita cinco falhas por combinação de conta e endereço de cliente, além de 30 falhas por endereço, por 15 minutos e por processo. Em produção atrás de proxy, ative `TRUST_PROXY=true` somente se o proxy confiável substituir `X-Forwarded-For`; use uma única instância da API nesta configuração de piloto.

Para criar o usuário inicial, aplique as duas migrations. Configure um segredo Base32 aleatório com ao menos 160 bits no autenticador TOTP do responsável. Forneça a mesma chave, junto com os demais dados, pelo gerenciador local de segredos: `DATABASE_URL`, `AUTH_ENCRYPTION_KEY` (chave aleatória de 32 bytes em Base64), `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_ADMIN_TOTP_SECRET`, `PILOT_RESTAURANT_ID` e `PILOT_RESTAURANT_NAME`. A senha inicial precisa ter ao menos 15 caracteres. O bootstrap consulta a lista de senhas vazadas por k-anonymity: só envia o prefixo de cinco caracteres do SHA-1, nunca a senha ou o hash completo; essa etapa precisa de acesso à internet. Após o bootstrap, remova `BOOTSTRAP_ADMIN_PASSWORD` e `BOOTSTRAP_ADMIN_TOTP_SECRET` do ambiente; mantenha a chave de cifragem protegida e respaldada. Para redefinir fatores, um operador deve verificar a identidade do responsável fora de banda antes de executar o bootstrap novamente.

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/001_admin_auth.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/api/migrations/002_admin_totp_mfa.sql
pnpm --filter @cardapio/api bootstrap:admin
pnpm --filter @cardapio/api test
```

O bootstrap associa explicitamente o usuário ao restaurante configurado no servidor. O navegador não pode escolher um `restaurantId`. `/admin/me` é um exemplo de rota protegida e deriva o restaurante da sessão autenticada.

## Estrutura

- `apps/web`: React, TypeScript e Vite
- `apps/api`: Hono em Node.js
- `apps/worker`: reservado para Sprint 3
- `packages/contracts`: schemas compartilhados com Zod
- `infra/docker`: serviços locais
- `docs/adr`: decisões de arquitetura
