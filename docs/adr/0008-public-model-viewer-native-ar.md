# ADR 0008: Prévia 3D e posicionamento AR nativo no cardápio público

- Status: adotado para o MVP; validação física pendente
- Contexto: o QR Code é somente a entrada do cardápio. O produto não depende do QR como âncora espacial. A prévia 3D precisa permanecer no navegador e AR deve ser uma melhoria progressiva acionada pelo cliente.
- Decisões:
  - Um adaptador de apresentação `PublicDishViewer` usa `<model-viewer>` para a prévia 3D e a ativação de AR. A dependência fica no app web; contratos, domínio e backend continuam sem dependências de AR.
  - Os modos nativos são `scene-viewer` no Android e `quick-look` no iOS. O GLB publicado é a fonte comum; sem `ios-src`, `<model-viewer>` gera USDZ no aparelho quando Quick Look é ativado. Não há artefato USDZ separado no backend.
  - A colocação usa `ar-placement="floor"` para pedir uma superfície horizontal e `ar-scale="fixed"` para manter tamanho real e desabilitar redimensionamento gestual. O botão só chama `activateAR()` após o gesto explícito do cliente.
  - A fotogrametria já grava GLB em metros, centraliza a base na origem e normaliza pratos fora do intervalo de 12–45 cm para um diâmetro horizontal de 28 cm. As dimensões validadas permanecem no DTO do artefato. O viewer não aplica um segundo fator de escala.
  - Se AR não estiver disponível ou for encerrado, a prévia 3D continua montada. Se o GLB/prévia falhar, o cardápio volta para a foto 2D e sua telemetria agregada existente.
- Limitações conhecidas:
  - Quick Look e Scene Viewer são experiências do sistema. A página não controla o detector de planos, iluminação, interface de posicionamento, permissões ou todos os motivos de cancelamento.
  - A conversão GLB→USDZ ocorre durante a ativação no iPhone e pode variar com materiais/extensões do GLB. Modelos animados não fazem parte do catálogo atual.
  - `ar-scale="fixed"` evita redimensionamento pelo usuário, mas coerência física ainda precisa ser verificada com pratos/objetos de referência em aparelhos reais. A validação em gerações distintas de iPhone e Android continua pendente; até lá, suporte não deve ser anunciado como validado.
  - Chrome Android depende de aparelho compatível e ARCore/Google Play Services. Outros navegadores ou aparelhos usam a prévia 3D e a foto 2D.
- Validação automatizada: o teste do adaptador verifica as opções de posicionamento/escala, acionamento só por clique explícito, falha de abertura AR, cancelamento e erro de carregamento com fallback. Testes de navegador não substituem validação física.
- Referências: [documentação de `<model-viewer>`](https://modelviewer.dev/docs/) e [exemplos de AR](https://modelviewer.dev/examples/augmented-reality.html).
