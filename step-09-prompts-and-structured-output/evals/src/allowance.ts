import { Stop } from "../../agent/cli/files.ts";
import { kindOfStatus } from "../../agent/src/errors.ts";

/** The free allowance of today is used up. Trying again helps only tomorrow, so nothing here does. */
export class AllowanceUsed extends Stop {
  constructor() {
    super("Today's free allowance of the model is used up. It starts again at 00:00 UTC. Give the same command again then: what is finished is kept.");
  }
}

export const saysAllowanceUsed = (message: string): boolean => kindOfStatus(429, message) === "daily_allowance_used";

/** For the commands: one plain sentence for this, and everything Node knows about any other mistake. */
export function endPlainly(): void {
  process.on("uncaughtException", (error) => {
    console.error(error instanceof Stop ? error.message : error);
    process.exit(1);
  });
}
