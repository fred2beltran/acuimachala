import { configDefaults, defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  // Las skills de .claude/ traen ejemplos de pruebas que no son de esta app.
  test: { exclude: [...configDefaults.exclude, ".claude/**"] },
});
