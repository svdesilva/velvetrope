import { defineConfig } from "vitest/config";

// site/test holds node --test suites for the browser playground (npm run site:test).
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
