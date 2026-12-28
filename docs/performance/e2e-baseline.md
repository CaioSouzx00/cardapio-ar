# Baseline de desempenho ponta a ponta

## Estado da medição

Status: instrumentação implementada; baseline físico ainda não medido. Nenhuma meta está declarada como cumprida. Medições de testes automatizados ou de uma execução local não substituem os cenários abaixo.

| Cenário                            | Ambiente/aparelho         | Navegador | Região    | Rede controlada                                      | Amostra | p50 | p95 | p99 | Erros | Meta inicial                                                 |
| ---------------------------------- | ------------------------- | --------- | --------- | ---------------------------------------------------- | ------: | --: | --: | --: | ----: | ------------------------------------------------------------ |
| Abrir QR e obter cardápio          | PREENCHER                 | PREENCHER | PREENCHER | LTE: 20 Mbps down / 5 Mbps up / RTT 80 ms / perda 0% |       0 |   — |   — |   — |     — | TTFB p95 ≤ 500 ms                                            |
| Primeira imagem de capa            | PREENCHER                 | PREENCHER | PREENCHER | Mesmo perfil LTE                                     |       0 |   — |   — |   — |     — | pronta p95 ≤ 1 s                                             |
| Abrir foto ampliada                | PREENCHER                 | PREENCHER | PREENCHER | Mesmo perfil LTE                                     |       0 |   — |   — |   — |     — | medir; sem meta inicial                                      |
| Baixar GLB e tornar viewer visível | PREENCHER                 | PREENCHER | PREENCHER | Mesmo perfil LTE                                     |       0 |   — |   — |   — |     — | registrar download e render separadamente                    |
| Trocar entre pratos já carregados  | PREENCHER                 | PREENCHER | PREENCHER | cache quente, mesmo aparelho                         |       0 |   — |   — |   — |     — | p95 ≤ 1,5 s                                                  |
| API leitura                        | servidor/versão PREENCHER | N/A       | PREENCHER | rede do servidor                                     |       0 |   — |   — |   — |     — | p95 ≤ 200 ms                                                 |
| API escrita                        | servidor/versão PREENCHER | N/A       | PREENCHER | rede do servidor                                     |       0 |   — |   — |   — |     — | p95 ≤ 300 ms                                                 |
| Espera na fila / processamento 3D  | worker/engine PREENCHER   | N/A       | PREENCHER | rede interna                                         |       0 |   — |   — |   — |     — | comparar em separado; rotas públicas não devem esperar o job |

Substitua cada linha por um resultado separado por modelo de aparelho, navegador e região. Não agregue redes ou dispositivos diferentes em um único percentil.

## SLI e janela

- API: duração no middleware do servidor, agrupada por rota normalizada, método e status. Leitura é `GET`; escrita são `POST`, `PUT`, `PATCH` e `DELETE`. Inclua 4xx/5xx na taxa de erro e apresente latência de sucesso e erro separadamente.
- Cardápio: TTFB do documento e TTFB da chamada de menu são medições distintas. Primeira imagem é o tempo desde o início da navegação até `responseEnd` do primeiro recurso de imagem. O LCP é reportado à parte.
- Mídia: duração e bytes do download de cada tipo (imagem/GLB), abertura do zoom até imagem pronta, e primeira imagem desde o início da navegação; viewer: seleção até evento `load` do model-viewer. Configurar `Timing-Allow-Origin` no CDN para expor tamanho e fases de timing cross-origin.
- Worker: espera BullMQ (`job.timestamp` até início do worker), duração do processador, duração por estágio `ingest`, `photogrammetry`, `mesh_optimize`, `compress_export`, `validate` e `store`, além da taxa de falhas por código. Esses valores não compõem a latência da API pública.
- Relatório de baseline: pelo menos 30 execuções por combinação aparelho/navegador/rede, distribuídas por três dias, com cache frio para abertura/foto/GLB e cache quente para troca. Registre modo de cache e perfil aplicado em cada sessão.
- Para avaliação de SLO: janela móvel de 28 dias, pelo menos 1.000 observações para cada classe API e 30 sessões físicas por combinação móvel. Se faltar amostra, publique “insuficiente”, sem afirmar cumprimento.
- Apresente p50, p95, p99, tamanho da amostra e taxa de erro. Use histogramas OTLP/Prometheus e consultas de quantil sobre as observações da janela; não calcule conformidade pela média.

## Roteiro reproduzível em aparelho

1. Registre modelo/versão do aparelho, sistema, navegador/versão, região, data/hora, versão do app e perfil LTE aplicado.
2. Limpe cache do navegador para a execução fria. Aplique 20 Mbps down, 5 Mbps up, RTT 80 ms e perda 0%; mantenha o perfil até concluir a sequência.
3. Abra o QR, aguarde o cardápio, confirme a primeira foto, abra a foto ampliada e feche-a. Anote falha, retry ou conteúdo incompleto.
4. Carregue um GLB, registre bytes/duração de rede e tempo seleção→viewer visível. Carregue outro GLB e meça a troca com cache quente.
5. Repita pelo menos 30 vezes em cada combinação e em três dias. Guarde exportação de métricas, traceIds amostrados e capturas do perfil de rede; não armazene token de QR ou URL que contenha token.
6. No servidor, exporte a mesma janela para rotas de leitura/escrita, status, worker e estágios. Compare com as metas acima.

## Gargalos e ações corretivas

| Prioridade | Evidência / meta falha                                                                 | Ação corretiva                                                                           | Responsável | Issue                               |
| ---------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------- | ----------------------------------- |
| —          | Baseline físico ainda não executado; não há resultado que permita classificar gargalos | Executar o roteiro acima e substituir a linha vazia por resultado com amostra suficiente | —           | Criar issue priorizada após medição |

Após a primeira coleta, abra uma issue priorizada para cada meta que falhar. Ordene por impacto no p95, taxa de erro e quantidade de sessões afetadas; inclua trace/rota/estágio, amostra, aparelho/rede e uma hipótese verificável. Não abra issue de otimização com base em um teste isolado.

## Coleta local e produção

O Compose local inicia o collector OTLP em `localhost:4318`, escreve traces resumidos no log do container e expõe métricas Prometheus em `localhost:9464/metrics`. API e worker usam `OTEL_EXPORTER_OTLP_ENDPOINT`; o browser envia por `/otlp` same-origin, encaminhado pelo Vite local ao collector. Produção precisa configurar um collector OTLP gerenciado e o proxy `/otlp` no mesmo domínio do frontend. Sem collector conectado, não haverá exportação persistente.
