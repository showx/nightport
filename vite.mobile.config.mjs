import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST || "127.0.0.1";

export default defineConfig({
  server: {
    host,
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/target/**"] },
    // On a device the CLI supplies the development host; loopback also supports Android adb reverse.
    hmr: host === "127.0.0.1" ? { protocol: "ws", host, clientPort: 1420 } : false,
  },
});
