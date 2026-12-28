import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiProxy = {
  "/api": {
    target: "http://localhost:3000",
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
};
const telemetryProxy = {
  "/otlp": {
    target: "http://localhost:4318",
    rewrite: (path: string) => path.replace(/^\/otlp/, ""),
  },
};

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-dom/client"],
        },
      },
    },
  },
  server: {
    proxy: { ...apiProxy, ...telemetryProxy },
  },
  preview: {
    host: "localhost",
    port: 5173,
    proxy: { ...apiProxy, ...telemetryProxy },
  },
});
