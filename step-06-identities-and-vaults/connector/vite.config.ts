import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Cloudflare's plugin builds the Worker from cloudflare.config.ts and runs it in the Workers runtime.
export default defineConfig({
  // The session matrix (../portal/matrix) gives the three Workers a state of their own, apart from the one you work with.
  // The debugger's port is different in each of the three, because they run at the same time.
  plugins: [cloudflare({ inspectorPort: 9229, persistState: process.env.LSIW_STATE_DIR ? { path: process.env.LSIW_STATE_DIR } : true })],
  // The address in cloudflare.config.ts. Another port would break sign-in, so stop instead of picking one.
  server: { port: 8787, strictPort: true },
});
