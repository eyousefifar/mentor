import eslint from "@eslint/js";
import prettierConfig from "eslint-config-prettier";
import tseslint from "typescript-eslint";

/**
 * Phase 0 lint layer (docs/09). Non-type-aware on purpose: `bun check` is
 * the type gate; eslint catches structural issues without a second compiler
 * pass. Prettier owns formatting; eslint-config-prettier disables the
 * stylistic rules that would fight it.
 */
export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "drizzle/**",
      "data/**",
      "runs/**",
      "test-results/**",
      "playwright-report/**",
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  prettierConfig,
);
