import tseslint from "typescript-eslint";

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
);
