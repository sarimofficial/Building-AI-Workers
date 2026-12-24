import { keepOrMake, main, save, settingFrom } from "./settings.ts";

// The local portal's key for the local host, copied from ../agent, and a key that suppliers' webhooks are signed with.
// Never shown.
//
//   npm run keys:local
await main(() => {
  save(".dev.vars", "HOST_API_KEY", settingFrom("../agent/.dev.vars", "HOST_API_KEY", "make agent/.dev.vars as agent/.dev.vars.example says"));
  settingFrom(".dev.vars", "PORTAL_CLIENT_SECRET", "npm run portal:create in ../connector");
  keepOrMake(".dev.vars", "WEBHOOK_SIGNING_SECRET");
  console.log("The local portal has its three keys, in .dev.vars.");
});
