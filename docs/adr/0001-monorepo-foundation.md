# ADR 0001: Fundação em monorepo pnpm

- Status: aceito
- Contexto: web, API e contratos precisam compartilhar versões e validações.
- Decisão: organizar as aplicações em `apps/` e os pacotes compartilhados em `packages/`, usando pnpm workspaces e TypeScript strict.
- Consequências: instalação e validações são executadas na raiz; o worker permanece reservado para Sprint 3.
