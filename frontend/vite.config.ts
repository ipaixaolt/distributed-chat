import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

// Em dev, o proxy aponta para o gateway do Docker Compose (porta 8080).
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      "/auth": "http://localhost:8080",
      "/chat": "http://localhost:8080",
      "/ws": { target: "ws://localhost:8080", ws: true },
    },
  },
});
