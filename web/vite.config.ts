import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiPort = process.env.UI_API_PORT ?? "4380";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: false,
      },
    },
  },
});
