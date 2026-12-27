import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Isolated Vite build strictly for the Cadence iOS (.ipa) shell.
 * Outputs to dist-ios/ with ios.html as its sole entry so iOS UI/CSS changes
 * can evolve independently without risking web PWA or desktop regressions.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/mcp": "http://127.0.0.1:8000",
    },
  },
  build: {
    outDir: "dist-ios",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        ios: resolve(__dirname, "ios.html"),
      },
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("@fullcalendar")) return "vendor-fullcalendar";
          if (id.includes("framer-motion") || id.includes("/motion/")) return "vendor-motion";
          if (id.includes("lucide-react")) return "vendor-icons";
          if (id.includes("react-dom") || id.includes("/react/")) return "vendor-react";
          return undefined;
        },
      },
    },
  },
});
