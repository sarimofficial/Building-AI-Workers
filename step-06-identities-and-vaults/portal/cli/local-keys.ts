import { main, save, settingFrom } from "./settings.ts";

// The local portal's key for the local host, copied from ../agent. Never shown.
//
//   npm run keys:local
main(() => {
  save(".dev.vars", "HOST_API_KEY", settingFrom("../agent/.dev.vars", "HOST_API_KEY", "make agent/.dev.vars as agent/.dev.vars.example says"));
  settingFrom(".dev.vars", "PORTAL_CLIENT_SECRET", "npm run portal:create in ../connector");
  console.log("The local portal has both its keys, in .dev.vars.");
});
