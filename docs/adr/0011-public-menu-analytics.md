# ADR 0011: Analytics mínimos do cardápio público

- Status: adotado para o piloto
- Contexto: o piloto precisa mostrar abertura do cardápio, pratos consultados, intenção de usar 3D/AR e uso de fallback sem identificar clientes.
- Decisões:
  - O contrato `schemaVersion: 1` aceita somente `menu_opened`, `dish_viewed`, `view_3d_clicked`, `ar_started`, `ar_unavailable` e `fallback_shown`. Campos extras são rejeitados.
  - `menu_opened` é emitido após a resposta válida do menu; `dish_viewed` no primeiro clique de detalhe/foto/3D por prato durante a abertura; `view_3d_clicked` ao abrir o viewer; `ar_started` na tentativa explícita de AR; `ar_unavailable` quando o aparelho/runtime não consegue iniciar; `fallback_shown` quando o retorno 2D é apresentado.
  - O navegador envia cada evento em uma requisição best-effort sem esperar pela resposta para continuar a interação. Cada evento usa `eventId` UUID; a chave `(table_id, event_id)` torna reenvios idempotentes.
  - A API resolve o token do QR em memória/servidor e persiste somente o ID interno da mesa, ID interno do prato, nome/versionamento do evento e horário do servidor. O token, IP, User-Agent, nome/e-mail e conteúdo do prato não são gravados.
  - A exportação CSV é autenticada e sempre filtrada pelo restaurante da sessão no servidor. Linhas agregam por dia UTC, mesa, prato e evento, sem identificador de cliente.
  - Eventos são retidos por até 90 dias; a API remove registros expirados no startup e em varredura diária. O acesso operacional fica restrito ao painel autenticado.
- Consequências: o piloto consegue comparar consultas de menu/prato com tentativas 3D/AR e fallback. Eventos podem ser perdidos se a rede ou API falhar, pois não bloqueiam a UX nem há persistência de fila no dispositivo.
