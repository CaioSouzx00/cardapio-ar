# Photogrammetry Worker (`cardapio-photogrammetry-worker`)

Worker Python isolado para reconstrução 3D, limpeza de malha, decimação, geração/empacotamento de UV e textura, otimização (Meshopt / KTX2 quando disponível e compatível), validação de `.glb` e armazenamento imutável.

## Etapas determinísticas do pipeline

1. **Ingestão isolada (`ingest`)**: cria diretório temporário `0700` por job, copia fotos válidas do storage conferindo SHA-256, tamanho e protocolo `v1`.
2. **Fotogrametria (`photogrammetry`)**: executa o adaptador configurado (`colmap_openmvs`, `meshroom`, `external_command`) registrando versão e configuração.
3. **Limpeza e normalização (`mesh_cleanup`)**: remove vértices/faces inválidos, remove componentes espúrios isolados, alinha eixo vertical (`+Y` up, base em `y=0`), centraliza em X/Z e normaliza escala.
4. **Decimação (`decimate`)**: reduz contagem de polígonos via QEM (`fast-simplification`) preservando silhueta e detalhes.
5. **UV e texturas (`uv_texture`)**: gera atlas UV sem sobreposição (`xatlas`) e faz bake de textura RGB para GPU móvel.
6. **Otimização e exportação GLB (`compress_export`)**: aplica Meshopt (`EXT_meshopt_compression`) quando validado no decodificador/viewer e KTX2 (`KHR_texture_basisu`) quando `toktx`/`ktx` está disponível e validado.
7. **Validação e orçamento (`validate`)**: valida header GLB, chunks JSON/BIN, `gltf-validator`, abertura, escala/orientação, textura visível e orçamento inicial `< 10 MB` (tolerância `+2 MB` somente com prova de qualidade registrada).
8. **Armazenamento e limpeza (`store`)**: grava `.glb` imutável de forma atômica e remove o diretório temporário em sucesso ou falha.

## Instalação e testes locais

```sh
uv venv .venv --python 3.11
uv pip install --python .venv -e ".[dev]"
.venv/bin/pytest
```
