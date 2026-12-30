import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  // The session matrix (../portal/matrix) gives the three Workers a state of their own, apart from the one you work with.
  // The debugger's port is different in each of the three, because they run at the same time.
  // With a relay (../evals) nothing here needs Cloudflare, so the server also starts where nobody is signed in to it.
  plugins: [cloudflare({ inspectorPort: 9231, persistState: process.env.LSIW_STATE_DIR ? { path: process.env.LSIW_STATE_DIR } : true, remoteBindings: !process.env.LSIW_AI_RELAY })],
  // The connector has 8787. The scripts look for this host at 8790 when they are told --local.
  server: { port: 8790, strictPort: true },
});
