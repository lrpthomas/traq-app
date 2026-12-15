import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Node.js scripts (use CommonJS)
    "scripts/**",
    ".project/**",
    // Minified library files
    "public/**/*.min.mjs",
    "public/**/*.min.js",
    // Mobile build artifacts
    "android/**",
    "ios/**",
    // Supabase Deno edge functions
    "supabase/**",
    // Generated acceptance evidence, including extracted/minified APK web assets.
    "test-results/**",
    "playwright-report/**",
    "artifacts/**",
  ]),
]);

export default eslintConfig;
