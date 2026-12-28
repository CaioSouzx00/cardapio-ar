# Parecer de liberação do piloto

## Decisão

**NO-GO — evidências insuficientes para liberar o MVP ao piloto.** Não há evidência de um defeito reproduzido no salão, mas também não há evidência para liberar os fluxos críticos. O status `Done` das issues CAR-19 e CAR-21 não substitui resultados medidos ou a aprovação do responsável.

- Revisão: 2026-12-28.
- Responsável pelo aceite do piloto: **não identificado / aprovação pendente**.
- Registro de campo: [checklist do restaurante real](real-restaurant-validation.md), ainda sem sessão preenchida.

## Fontes revisadas

- CAR-19 (`Como time, medimos latência e jitter em aparelhos reais`): Linear marca `Done`; a issue não tem comentários de resultado. [Baseline no repositório](../performance/e2e-baseline.md) ainda declara amostra zero e nenhuma meta cumprida.
- CAR-21 (`Como gestor, publico ≥5 pratos e testo no salão`): Linear marca `Done`; a issue não tem comentários de resultado. O [checklist de salão](real-restaurant-validation.md) ainda não registra restaurante, pratos, QR ou aparelhos.
- ADRs 0007, 0008, 0010 e 0011, testes automatizados da API/web/worker e árvore de dependências de produção.

## Gates e classificação

| Gate                                                                         | Severidade de liberação                                    | Impacto                                                                           | Frequência/amostra                                                     | Evidência e ação para liberar                                                                                         |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| QR impresso, cinco pratos e fluxos gestor/cliente em restaurante real        | P1 — bloqueio por evidência ausente; não é bug reproduzido | Pode impedir abrir o menu, consultar pratos ou publicar conteúdo no ambiente real | 0 sessões registradas; frequência desconhecida                         | Preencher checklist com autorização, inventário, aparelho, navegador, rede, resultado e evidência sanitizada.         |
| iPhone Safari e Android Chrome, Wi-Fi e rede móvel; AR/GLB/fallback e falhas | P1 — bloqueio por evidência ausente; não é bug reproduzido | AR pode falhar por compatibilidade/permissões e precisa preservar o caminho 2D    | 0 execuções físicas registradas; frequência desconhecida               | Reexecutar cada combinação e falhas controladas; registrar evidência por cenário.                                     |
| Baseline de latência e taxa de erro                                          | P1 — bloqueio por evidência ausente                        | Sem percentis e amostra não se sabe se as metas de serviço/mídia são atendidas    | 0 amostras no baseline; p50/p95/p99 indisponíveis                      | Cumprir o protocolo de 30 execuções por combinação ao longo de três dias; publicar amostra, percentis e taxa de erro. |
| Collector OTLP e encaminhamento `/otlp` em produção                          | P1 — configuração operacional não verificada               | Sem collector persistente, traces/metrics de produção não sustentam a decisão     | Sem evidência de configuração de produção                              | Validar destino gerenciado, proxy same-origin e chegada de traces/metrics sem atributos sensíveis.                    |
| Backup/restore PostgreSQL e operação de fila/storage/worker                  | P1 — procedimento operacional não verificado               | Recuperação de dados, artefatos e processamento não está demonstrada              | Nenhum ensaio ou runbook encontrado em `docs/`, `infra/` ou `.github/` | Publicar runbooks e registrar ensaio de restore e recuperação dos serviços antes do Go.                               |
| Vulnerabilidade alta de Zod                                                  | Resolvida nesta branch                                     | Validação de coleções poderia esgotar memória                                     | Audit apontava `zod 3.25.76`                                           | Atualizado para `zod 4.6.7`; typecheck, testes e builds passaram.                                                     |

As quatro vulnerabilidades moderadas ainda retornadas por `pnpm audit --prod` são: `@opentelemetry/core` (baggage), `@hono/node-server` (decode de `serveStatic`), `semver` (ReDoS) e `cron-parser` (expansão de campos). O audit as encontrou por dependências transitivas; a triagem de alcance no runtime e o aceite de risco/responsável permanecem pendentes. Não há finding crítica ou alta após corrigir Zod.

## Comportamentos comprovados automaticamente

- 15 testes web de menu/viewer passaram, cobrindo erro de GLB, AR indisponível/cancelado, retorno à visualização 2D e continuidade da navegação.
- 31 testes da API passaram, incluindo autorização/isolamento, publicação validada, rollback de versão e despublicação mantendo o prato 2D.
- 10 testes do worker passaram, incluindo retry, falha, isolamento do subprocesso e processamento de artefato.
- Esses testes demonstram comportamento em ambiente automatizado; não comprovam Quick Look/Scene Viewer, câmera, impressão do QR, rede do salão nem configurações da implantação.

## Observabilidade, dados e rollback

- O ADR 0010 e o baseline separam latência de API, TTFB/imagem/GLB/viewer e espera/processamento do worker; o baseline físico continua vazio.
- Testes cobrem redaction de logs e fallback sem token, IP ou User-Agent; a configuração e coleta na implantação real ainda precisam ser verificadas.
- Publicação versionada, rollback de versão e despublicação possuem rotas e testes automatizados. O procedimento da aplicação implantada não foi exercitado.
- Não foi encontrado procedimento de backup/restore PostgreSQL nem runbook operacional de fila/storage/worker no workspace.

## Condições para mudar para Go

1. Preencher e aprovar o checklist presencial com pelo menos cinco pratos publicados e QR impresso funcional.
2. Registrar resultados em iPhone Safari e Android Chrome, Wi-Fi e rede móvel, incluindo falhas de QR, rede, GLB, suporte AR e permissão; corrigir e reexecutar todo P0/P1 reproduzido.
3. Publicar percentis, amostra e taxa de erro do baseline e abrir correções priorizadas para metas não atingidas.
4. Validar collector/proxy em produção e executar os runbooks de rollback, despublicação e backup/restore.
5. Fazer triagem das vulnerabilidades moderadas e registrar aceite/responsável quando mantidas.
6. Obter aprovação explícita do responsável do piloto; até lá, manter a decisão **NO-GO**.
