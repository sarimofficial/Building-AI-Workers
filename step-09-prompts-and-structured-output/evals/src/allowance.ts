import { Stop } from "../../agent/cli/files.ts";
import { kindOfStatus } from "../../agent/src/errors.ts";

/** What ends an eval and has nothing to do with any single case. So the sealed exam may say it too. */
export class EvalStopped extends Stop {}

/** The free allowance of today is used up. Trying again helps only tomorrow, so nothing here does. */
export class AllowanceUsed extends EvalStopped {
  constructor() {
    super("Today's free allowance of the model is used up. It starts again at 00:00 UTC. Give the command again then, without --fresh: what is finished is kept.");
  }
}

/** More than all sessions of this part together are allowed to spend. */
export class LimitReached extends EvalStopped {
  constructor(neurons: number) {
    super(`This part of the eval may use ${neurons} neurons, and they are used up. Its sessions can't need as many, so something starts again and again. What is finished is kept. Find the reason before you give the command again.`);
  }
}

/** Otherwise nobody could say which version of the worker the results belong to. */
export class WorkerChanged extends EvalStopped {
  constructor() {
    super("A file of the worker was changed while the eval ran, so it stops here. What had ended before that is kept for the old version. Give the command again when the files are as you want them: a changed worker starts from the beginning.");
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
