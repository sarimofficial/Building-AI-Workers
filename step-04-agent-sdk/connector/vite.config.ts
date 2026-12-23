import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Cloudflare's plugin builds the Worker from cloudflare.config.ts and runs it in the Workers runtime.
export default defineConfig({
  plugins: [cloudflare()],
  // The address in cloudflare.config.ts. Another port would break sign-in, so stop instead of picking one.
  server: { port: 8787, strictPort: true },
});
