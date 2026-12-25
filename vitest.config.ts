import { mergeConfig } from "vite";
import { defineConfig } from "vitest/config";
import app from "./vite.config";

export default mergeConfig(app, defineConfig({ test: { setupFiles: ["src/test-setup.ts"] } }));
