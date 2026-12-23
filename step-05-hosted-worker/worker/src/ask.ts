import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { APPROVAL_WAIT_MS } from "./limits.ts";
import type { AskPerson } from "./proposals.ts";
import { visible } from "./visible.ts";

// Asks on the command line and waits. Only a clear yes is a yes. With nobody at the keyboard, the answer is "nobody".
export function askOnCommandLine(input: Readable & { isTTY?: boolean } = process.stdin, output: Writable = process.stdout, waitMs = APPROVAL_WAIT_MS): AskPerson {
  return async ({ company, invoice, reason }) => {
    if (!input.isTTY) return "nobody";
    const screen = createInterface({ input, output });
    const waited = AbortSignal.timeout(waitMs);
    const closed = new AbortController();
    screen.once("close", () => closed.abort());
    output.write(`
----------------------------------------------------------------
READY TO PAY?  The run waits for your answer. Nothing is paid.
  Company:   ${company}
  Invoice:   ${visible(invoice.invoiceNumber)}, ${invoice.invoiceDate}, supplier ${visible(invoice.supplierId)}
  Order:     ${visible(invoice.poNumber ?? "none")}
  Total:     Rs ${invoice.total.toLocaleString("en-US")}
  Checked:   ${visible(reason)}
----------------------------------------------------------------
`);
    try {
      for (;;) {
        const answer = (await screen.question("Type yes to approve or no to reject: ", { signal: AbortSignal.any([waited, closed.signal]) })).trim().toLowerCase();
        if (answer === "yes" || answer === "y") return "approved";
        if (answer === "no" || answer === "n") return "rejected";
      }
    } catch {
      return "nobody";
    } finally {
      screen.close();
    }
  };
}
