# ADR 0003: Captura guiada de fotos do prato e armazenamento sanitizado no piloto

- Status: aceito para o piloto single-tenant
- Contexto: A captura de fotos pelo celular do gestor precisa garantir cobertura angular, resolução mínima e sobreposição adequadas para a futura reconstrução 3D (Sprint 3), permitindo revisão e retomada antes do envio, com bloqueio autoritativo de conjuntos incompletos e remoção de metadados de localização (EXIF GPS).
- Decisões:
  - Protocolo compartilhado: definir a versão `v1` em `@cardapio/contracts` (mínimo de 20 fotos: 12 na volta baixa/média, 6 na volta elevada e 2 no topo; máximo de 36; menor lado >= 720 px e maior lado >= 1280 px, independente de orientação; JPEG, PNG ou WebP até 15 MiB por imagem).
  - Rascunho e retomada local: manter fotos em revisão no `IndexedDB` do navegador antes do upload para permitir revisão, remoção, refazer e retomada após interrupção.
  - Envio autoritativo por sessão e slot: criar/retomar sessão `draft` na API, enviar fotos por slot autenticado e validar completude final em transação no endpoint `POST .../submit`, bloqueando conjuntos incompletos com HTTP 422.
  - Sanitização e armazenamento local no piloto: validar magic bytes e dimensões reais no servidor e remover segmentos EXIF/GPS/XMP/COM em TypeScript puro antes de gravar no diretório configurado por `CAPTURE_STORAGE_DIR` (fora de caminhos públicos, com chaves UUID), mantendo metadados técnicos não sensíveis no PostgreSQL.
- Consequências: evita novos serviços de infraestrutura (S3/MinIO) e dependências nativas no piloto; manter `PhotoStorage` como interface de domínio permite substituir disco local por object storage sem alterar casos de uso ou contratos.
