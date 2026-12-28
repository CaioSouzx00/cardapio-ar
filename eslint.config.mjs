import tseslint from "typescript-eslint";

const API_MODULES = ["auth", "captures", "dishes", "models", "tables", "health"];

function siblingInternalPatterns(currentModule, includeIndexAllowed = true) {
  const siblings = API_MODULES.filter((mod) => mod !== currentModule);
  const layers = ["domain", "application", "infrastructure", "http"];
  const patterns = [];
  for (const sibling of siblings) {
    for (const layer of layers) {
      patterns.push(`../${sibling}/${layer}/*`, `../${sibling}/${layer}/**`);
      patterns.push(`../../${sibling}/${layer}/*`, `../../${sibling}/${layer}/**`);
      patterns.push(`../../../${sibling}/${layer}/*`, `../../../${sibling}/${layer}/**`);
    }
    if (!includeIndexAllowed) {
      patterns.push(`../${sibling}/index.js`, `../../${sibling}/index.js`);
    }
  }
  return patterns;
}

const apiModuleConfigs = API_MODULES.flatMap((mod) => [
  {
    files: [`apps/api/src/modules/${mod}/domain/**/*.ts`],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "pg", message: "API domain must not depend on Postgres." },
            { name: "hono", message: "API domain must not depend on Hono." },
            { name: "bullmq", message: "API domain must not depend on BullMQ." },
            { name: "node:fs", message: "API domain must not access the filesystem." },
            { name: "node:fs/promises", message: "API domain must not access the filesystem." },
          ],
          patterns: [
            {
              group: [
                "hono/*",
                "../application/*",
                "../application/**",
                "../infrastructure/*",
                "../infrastructure/**",
                "../http/*",
                "../http/**",
                "**/shared/db/**",
                "**/shared/http/**",
                "**/shared/cache/**",
                "**/shared/logging/**",
                ...siblingInternalPatterns(mod),
              ],
              message:
                "API domain can only import its own folder, @cardapio/contracts, shared errors, or another module's public index.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [`apps/api/src/modules/${mod}/application/**/*.ts`],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "pg", message: "API application must not depend on Postgres." },
            { name: "hono", message: "API application must not depend on Hono." },
            { name: "bullmq", message: "API application must not depend on BullMQ." },
            { name: "node:fs", message: "API application must not access the filesystem." },
            {
              name: "node:fs/promises",
              message: "API application must not access the filesystem.",
            },
          ],
          patterns: [
            {
              group: [
                "hono/*",
                "../infrastructure/*",
                "../infrastructure/**",
                "../../infrastructure/*",
                "../../infrastructure/**",
                "../http/*",
                "../http/**",
                "../../http/*",
                "../../http/**",
                "**/shared/db/**",
                "**/shared/http/**",
                "**/shared/cache/public-menu-cache.js",
                ...siblingInternalPatterns(mod),
              ],
              message:
                "API application may only depend on its own domain, shared ports/logging, @cardapio/contracts, or module public indexes.",
            },
          ],
        },
      ],
    },
  },
  {
    files: [`apps/api/src/modules/${mod}/http.ts`, `apps/api/src/modules/${mod}/http/**/*.ts`],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "pg", message: "API HTTP handlers must not import pg." },
            { name: "bullmq", message: "API HTTP handlers must not import BullMQ." },
            {
              name: "node:fs",
              message: "API HTTP handlers must not access the filesystem directly.",
            },
            {
              name: "node:fs/promises",
              message: "API HTTP handlers must not access the filesystem directly.",
            },
          ],
          patterns: [
            {
              group: [
                "../infrastructure/*",
                "../infrastructure/**",
                "../../infrastructure/*",
                "../../infrastructure/**",
                "**/shared/db/**",
                ...siblingInternalPatterns(mod),
              ],
              message:
                "API HTTP handlers must call application use cases and must never import infrastructure or SQL helpers.",
            },
          ],
        },
      ],
    },
  },
]);

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      "**/.corepack/**",
      "**/.pnpm-store/**",
      "**/.venv/**",
      "**/__pycache__/**",
      "**/.pytest_cache/**",
    ],
  },
  ...tseslint.configs.recommended,
  ...apiModuleConfigs,
  {
    files: ["apps/worker/src/domain/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "pg", message: "Worker domain must not depend on Postgres." },
            { name: "bullmq", message: "Worker domain must not depend on BullMQ." },
            { name: "node:fs", message: "Worker domain must not access the filesystem." },
            { name: "node:fs/promises", message: "Worker domain must not access the filesystem." },
          ],
          patterns: [
            {
              group: ["../application/**", "../infrastructure/**", "../shared/**"],
              message: "Worker domain must only depend on @cardapio/contracts and itself.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/worker/src/application/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "pg", message: "Worker application must not depend on Postgres." },
            { name: "bullmq", message: "Worker application must not depend on BullMQ." },
            { name: "node:fs", message: "Worker application must not access the filesystem." },
            {
              name: "node:fs/promises",
              message: "Worker application must not access the filesystem.",
            },
          ],
          patterns: [
            {
              group: ["../infrastructure/**"],
              message:
                "Worker application must depend on domain ports/interfaces and never infrastructure.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/src/admin/**/*.ts", "apps/web/src/admin/**/*.tsx"],
    ignores: ["apps/web/src/**/__tests__/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../capture/*", "../capture/**", "../../capture/*", "../../capture/**"],
              message:
                "Admin feature must only import capture via its public entrypoint (capture/index.ts).",
            },
            {
              group: ["../public/**", "../../public/**"],
              message: "Admin feature must not import public menu internals.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/src/public/**/*.ts", "apps/web/src/public/**/*.tsx"],
    ignores: ["apps/web/src/**/__tests__/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../admin/**", "../../admin/**", "../capture/**", "../../capture/**"],
              message: "Public menu feature must only depend on @cardapio/contracts and shared/*.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["apps/web/src/capture/**/*.ts", "apps/web/src/capture/**/*.tsx"],
    ignores: ["apps/web/src/**/__tests__/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["../admin/**", "../../admin/**", "../public/**", "../../public/**"],
              message: "Capture feature must not depend on admin or public feature modules.",
            },
          ],
        },
      ],
    },
  },
);
