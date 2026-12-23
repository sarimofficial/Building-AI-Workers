import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [cloudflare()],
  // The connector has 8787. The scripts look for this host at 8790 when they are told --local.
  server: { port: 8790, strictPort: true },
});
