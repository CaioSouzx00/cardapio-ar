# ADR 0009: Troca rápida de prato e prefetch limitado

- Status: adotado para o piloto
- Contexto: o cardápio já mantém os DTOs leves em memória depois do primeiro carregamento. A troca entre modelos não deve recarregar a página nem montar viewers WebGL adicionais.
- Decisões:
  - Um único `PublicDishViewer` permanece montado fora dos cards; escolher outro prato atualiza o GLB do mesmo `<model-viewer>`. O viewer é responsável por substituir e liberar os recursos da cena anterior.
  - O navegador registra a última medição User Timing `public-menu.selection-to-visible`, sem ID de prato ou dado de cliente. A medição começa no gesto de seleção e termina no evento de modelo visível.
  - Prefetch acontece somente em `pointerenter`, foco de teclado ou toque no botão do prato pretendido. No máximo um candidato por vez recebe hints para o GLB e sua capa. Modelos acima de 3 MiB, rede offline, `saveData`, conexão 2G ou `deviceMemory` abaixo de 2 GiB desativam o prefetch.
  - Os hints são prioridade baixa e removidos quando outro prato se torna o candidato. A cache HTTP do navegador pode reaproveitar recursos já baixados; a decisão final de manter/evictar dados continua pertencendo ao navegador.
  - Erro ao abrir o próximo GLB preserva os DTOs e fotos do cardápio e mostra o fallback 2D para aquele prato.
- Limitações:
  - Hints `prefetch` são consultivos e sua execução/evicção depende do navegador. O orçamento limita o número de recursos e o tamanho conhecido do GLB, não consegue antecipar o tamanho HTTP da foto.
  - A medição automatizada simula o evento `load` imediato para o caso de cache quente. Dispositivos lentos, rede real e pressão de memória precisam ser medidos em aparelho físico antes de afirmar os 1,5 s como resultado de produção.
- Validação automatizada: testes cobrem troca A→B→A com uma única instância do viewer, User Timing abaixo de 1,5 s no evento simulado, um único candidato de prefetch, limpeza/substituição de hints e guardas de rede/memória/tamanho.
