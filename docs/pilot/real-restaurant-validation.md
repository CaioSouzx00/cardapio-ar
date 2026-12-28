# Validação de piloto em restaurante real

Este roteiro registra evidências do fluxo do gestor e do cliente em um salão real. Preencha uma cópia por restaurante autorizado. Não marque cenários como aprovados sem executá-los no aparelho e na rede descritos.

## Estado da validação

- Estado inicial deste roteiro: **pendente de execução presencial**.
- Restaurante e uso de dados reais autorizados por: `pendente`.
- Responsável pela sessão: `pendente`.
- Data/hora local e fuso: `pendente`.
- Região/cidade (sem endereço público): `pendente`.
- Versão/commit da aplicação implantada: `pendente`.
- Quantidade de pratos ativos publicados: `0 / mínimo 5`.
- Blockers P0/P1: `a avaliar após execução`.

Não registrar nomes, telefones, e-mails, credenciais, tokens de QR ou imagens identificáveis de clientes. O token impresso é uma capacidade de acesso ao cardápio; não o copiar para relatórios ou capturas de evidência. Armazenar fotos de pratos e capturas de tela apenas no local aprovado pelo restaurante, com acesso restrito.

## Pré-requisitos e inventário

- [ ] Autorização do restaurante para usar fotos e modelos reais e executar testes no salão.
- [ ] Acesso administrativo individual autorizado; MFA disponível; sessão e capturas protegidas.
- [ ] Pelo menos cinco pratos reais cadastrados, com nome, categoria, preço e foto de capa revisados.
- [ ] Modelo de cada prato revisado tecnicamente; registrar abaixo quais foram publicados. Pratos sem modelo publicado podem validar o caminho 2D, mas não contam como modelo disponível para AR.
- [ ] QR gerado pelo painel para cada mesa de teste, impresso em tamanho legível e posicionado sem obstrução/reflexo excessivo.
- [ ] API, worker, armazenamento de capturas/modelos e fila disponíveis; registrar incidentes operacionais durante a sessão.

| Prato (rótulo ou ID interno) | Foto revisada | Captura enviada | Processamento concluído | Modelo revisado | Publicado | Observações |
| ---------------------------- | ------------- | --------------- | ----------------------- | --------------- | --------- | ----------- |
| 1                            | [ ]           | [ ]             | [ ]                     | [ ]             | [ ]       |             |
| 2                            | [ ]           | [ ]             | [ ]                     | [ ]             | [ ]       |             |
| 3                            | [ ]           | [ ]             | [ ]                     | [ ]             | [ ]       |             |
| 4                            | [ ]           | [ ]             | [ ]                     | [ ]             | [ ]       |             |
| 5                            | [ ]           | [ ]             | [ ]                     | [ ]             | [ ]       |             |

## Ambiente de cada sessão

Preencha esses dados para cada combinação de aparelho e rede. Não misture medições de Wi-Fi e rede móvel.

| Campo                                                        | Registro |
| ------------------------------------------------------------ | -------- |
| Código da sessão (sem dados de cliente)                      |          |
| Data/hora e fuso                                             |          |
| Região/cidade                                                |          |
| Aparelho e geração/modelo                                    |          |
| Versão do sistema operacional                                |          |
| Navegador e versão                                           |          |
| Rede: Wi-Fi ou móvel; operadora quando móvel                 |          |
| Condição observada: sinal, congestionamento e captive portal |          |
| Build/commit e ambiente da aplicação                         |          |
| Pratos/modelos testados (IDs internos ou rótulos)            |          |
| Tamanho da amostra por cenário                               |          |
| Observador e protocolo de observação                         |          |

## Fluxo do gestor

Executar com a conta autorizada, sem compartilhar credenciais. Marcar resultado e registrar horário, erro visível e referência de evidência sanitizada.

| Etapa                                   | Resultado (passou/falhou/não executado) | Duração observada | Evidência/observação |
| --------------------------------------- | --------------------------------------- | ----------------- | -------------------- |
| Login e MFA                             |                                         |                   |                      |
| Cadastrar/editar prato e foto de capa   |                                         |                   |                      |
| Criar mesa e gerar QR                   |                                         |                   |                      |
| Imprimir e posicionar QR                |                                         |                   |                      |
| Abrir captura guiada e permitir câmera  |                                         |                   |                      |
| Capturar/revisar/enviar fotos           |                                         |                   |                      |
| Ver estado e conclusão do processamento |                                         |                   |                      |
| Abrir revisão técnica do GLB            |                                         |                   |                      |
| Publicar modelo revisado                |                                         |                   |                      |
| Confirmar cardápio após publicação      |                                         |                   |                      |

## Fluxos do cliente e matriz de aparelhos

Executar o caminho feliz em **Safari no iPhone e Chrome no Android**, em Wi-Fi e rede móvel. Registrar cada par aparelho/rede como sessão separada. Para medir repetibilidade, repetir os cenários e anotar o tamanho real de cada amostra; não resumir por uma única tentativa nem declarar SLO com esse piloto.

| Aparelho/OS | Navegador/versão | Rede  | Escanear QR e abrir menu | Ver prato/foto | Abrir 3D | Iniciar AR | Fallback 2D | Resultado e evidência |
| ----------- | ---------------- | ----- | ------------------------ | -------------- | -------- | ---------- | ----------- | --------------------- |
| iPhone      | Safari           | Wi-Fi |                          |                |          |            |             |                       |
| iPhone      | Safari           | Móvel |                          |                |          |            |             |                       |
| Android     | Chrome           | Wi-Fi |                          |                |          |            |             |                       |
| Android     | Chrome           | Móvel |                          |                |          |            |             |                       |

Para cada cenário, registrar tamanho da amostra, latências observadas (incluindo mínimo, p50, p95, máximo se a amostra permitir), erros, versão implantada e referência das métricas do servidor/CSV. Separar tempo da API, rede/TTFB, imagem, GLB e inicialização/renderização do viewer sempre que a telemetria disponível permitir. Não colocar tokens de mesa em evidências.

## Falhas e recuperação

Executar de forma controlada e restaurar o caminho normal depois de cada caso. Não simular falhas por meio de alterações destrutivas em dados reais. Usar uma mesa de teste e modelo não publicado ou uma condição reversível apropriada.

| Caso                              | Como provocar com segurança                                                 | Resultado esperado                                                                            | Resultado real/evidência |
| --------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------ |
| QR inválido                       | QR de teste alterado/inexistente                                            | Erro compreensível; nenhum dado de outro restaurante é exibido                                |                          |
| Sem rede antes de abrir           | Desativar conectividade do aparelho de teste                                | Falha tratada e orientação para tentar novamente; sem tela travada                            |                          |
| Conexão perdida após menu abrir   | Desativar rede depois que a foto foi carregada                              | Conteúdo já carregado continua utilizável; requests seguintes falham sem bloquear a interface |                          |
| GLB indisponível                  | Usar prato de teste sem GLB publicado ou retirar acesso de forma controlada | Foto 2D e conteúdo do prato permanecem disponíveis; fallback é indicado                       |                          |
| AR não suportado                  | Usar aparelho/navegador incompatível conhecido, sem assumir compatibilidade | Cliente recebe estado de indisponibilidade e pode continuar em 3D/2D                          |                          |
| Permissão nativa negada/cancelada | Negar ou cancelar a permissão no diálogo do sistema                         | Não repetir abertura automaticamente; permitir voltar ao prato/foto                           |                          |

## Observação de usabilidade sem instrução

- [ ] O participante recebeu somente uma solicitação neutra: “consulte este cardápio e, se desejar, experimente a visualização 3D/AR”.
- [ ] Não foram dadas instruções durante a tentativa; registrar onde pediu ajuda ou parou.
- [ ] Registrar etapa, texto/controle que causou dúvida, tempo até concluir e resultado.
- [ ] Obter autorização adequada para qualquer observação/gravação; não registrar identidade ou conversa pessoal.

| Sessão | Etapa de confusão ou abandono | O que a pessoa tentou | Ajuda solicitada | Tempo/resultado | Evidência sanitizada |
| ------ | ----------------------------- | --------------------- | ---------------- | --------------- | -------------------- |
|        |                               |                       |                  |                 |                      |

## Incidentes, blockers e decisão

Registrar cada problema com cenário reproduzível, aparelho, navegador, rede, frequência (`ocorrências / tentativas`), severidade, evidência sem dados sensíveis e issue de correção. Encaminhar P0/P1 antes do encerramento do piloto; o roteiro não substitui a triagem da equipe.

| ID/issue | Problema e passos para reproduzir | Severidade | Frequência | Evidência | Responsável/ação | Estado |
| -------- | --------------------------------- | ---------- | ---------- | --------- | ---------------- | ------ |
|          |                                   |            |            |           |                  |        |

### Critérios para concluir o piloto

- [ ] Cinco ou mais pratos reais estão publicados e acessíveis pelo cardápio.
- [ ] QRs impressos foram escaneados no salão e abriram as mesas corretas.
- [ ] Fluxos do gestor e do cliente foram registrados com resultado, aparelho, browser, região, rede e amostra.
- [ ] iPhone Safari e Android Chrome foram testados em Wi-Fi e móvel, ou cada limitação está documentada com motivo e plano.
- [ ] Falhas de QR, conectividade, GLB, suporte AR e permissão foram registradas.
- [ ] Métricas e evidências foram agregadas sem segredos, tokens de QR ou dados pessoais desnecessários.
- [ ] Blockers P0/P1 têm issues encaminhadas e responsáveis; nenhum P0/P1 aberto foi declarado resolvido pelo piloto.
- [ ] Decisão final e limitações: `pendente de evidência presencial`.

## Resultado consolidado

- Pratos publicados: `pendente`.
- Mesas/QR testados: `pendente`.
- Sessões e tamanho da amostra: `pendente`.
- Aparelhos, versões, browsers, redes e região cobertos: `pendente`.
- Resultados/percentis com amostra identificada: `pendente`.
- Problemas e issues P0/P1: `pendente`.
- Limitações do piloto: `pendente`.
- Decisão: `não executado — aguarda sessão presencial autorizada`.
