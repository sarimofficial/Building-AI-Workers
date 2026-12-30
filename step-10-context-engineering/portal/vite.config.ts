import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  // The session matrix (../portal/matrix) gives the three Workers a state of their own, apart from the one you work with.
  // The debugger's port is different in each of the three, because they run at the same time.
  plugins: [cloudflare({ inspectorPort: 9230, persistState: process.env.LSIW_STATE_DIR ? { path: process.env.LSIW_STATE_DIR } : true })],
  // The connector has 8787 and the host 8790.
  server: { port: 8789, strictPort: true },
});
