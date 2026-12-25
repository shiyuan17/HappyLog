import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Rust build artifacts are watched by Tauri; Vite only reloads the frontend.
      ignored: ["**/src-tauri/**"],
    },
  },
});
