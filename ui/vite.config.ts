import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import path from "node:path";
import os from "node:os";

// Move Vite's dep-optimizer cache OUT of the project tree so WSL ↔ Windows
// rename races on /mnt/c don't break HMR. This is the real-world fix for the
// "EACCES: permission denied, rename '...node_modules/.vite/deps_temp...'" error.
const cacheDir = path.join(os.tmpdir(), "vite-cache-mado");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  cacheDir,
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  server: {
    proxy: {
      "/api": { target: "http://localhost:8000", changeOrigin: true },
    },
    // WSL on /mnt/c: native FS events are unreliable; force polling.
    watch: {
      usePolling: true,
      interval: 300,
    },
  },
  optimizeDeps: {
    // Pre-bundle eagerly so the optimizer doesn't keep re-running mid-session.
    include: [
      "react",
      "react-dom",
      "react-dom/client",
      "react-router-dom",
      "recharts",
      "lucide-react",
      "clsx",
      "tailwind-merge",
      "class-variance-authority",
    ],
  },
});
