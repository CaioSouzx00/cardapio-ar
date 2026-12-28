# ADR 0010: Telemetria de desempenho ponta a ponta com OpenTelemetry

- Status: adotado para o piloto
- Contexto: os limites do cardápio, mídia e pipeline 3D precisam ser medidos separadamente antes do piloto, com contexto rastreável entre as camadas e sem dados de cliente nos atributos.
- Decisões:
  - API e worker exportam traces e métricas por OTLP/HTTP. O browser exporta pelo caminho same-origin `/otlp`; em desenvolvimento o Vite encaminha esse caminho para o collector local.
  - A API mede duração/status por método e rota normalizada. `X-Correlation-ID` usa o traceId W3C (32 dígitos hexadecimais) quando gerado pelo frontend/servidor e aceita UUID legado válido. O `traceparent` W3C é extraído na entrada.
  - A migration 010 adiciona apenas o `traceparent` W3C opcional à Outbox. O relay o transmite em metadados BullMQ e o worker continua o trace no processo Python. O DTO público e os payloads de domínio não mudam.
  - O pipeline registra espera de fila, duração do processamento, durações individuais de estágio e falhas como métricas distintas. O tempo de rota pública é independente do tempo de processamento 3D.
  - O browser registra TTFB, LCP, duração/tamanho de recursos de imagem e GLB e tempo entre seleção do prato e viewer visível. URL de mídia, token de QR, IP, User-Agent, nome de prato, texto de erro e conteúdo de request não são atributos de telemetria.
  - O collector local mantém traces no exporter de depuração e expõe métricas Prometheus em `:9464`; não persiste dados. Produção deve apontar `OTEL_EXPORTER_OTLP_ENDPOINT` a um collector gerenciado e configurar `/otlp` same-origin no proxy de borda.
- Consequências: traces correlacionam API, banco instrumentado, Outbox, fila, worker e subprocesso Python. O relatório define janela/amostra para que a telemetria operacional local não seja confundida com validação de SLO.
