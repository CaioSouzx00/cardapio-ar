import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/coverage/**",
      "**/.corepack/**",
      "**/.pnpm-store/**",
    ],
  },
  ...tseslint.configs.recommended,
);
