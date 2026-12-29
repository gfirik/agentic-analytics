import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The proxy keeps the Host header: the engine takes a write only from its own origin.
// The viewer is served by `aa serve` from dist/ at `/`; in dev, API calls go to the engine on :8080.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/v1": { target: "http://127.0.0.1:8080", changeOrigin: false } } },
});
