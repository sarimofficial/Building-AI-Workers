import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Two commands write eval-report.md: `npm run eval` the release report, and `npm run eval:long` its own section at the end.
// Each leaves the other's part as it is.

const FROM = "<!-- eval:long writes from here -->";
const TO = "<!-- eval:long writes to here -->";

function partsOf(file: string): { release: string; long: string } {
  const text = existsSync(file) ? readFileSync(file, "utf8").replaceAll("\r\n", "\n") : "";
  const [from, to] = [text.indexOf(FROM), text.indexOf(TO)];
  if (from === -1 && to === -1) return { release: text.trimEnd(), long: "" };
  // Better no report than one half of somebody else's numbers.
  if (from === -1 || to < from) throw new Error(`${file} has only one of its two marks for the long runs, so nothing was written. Take out what is left of that section and give the command again.`);
  return { release: text.slice(0, from).trimEnd(), long: text.slice(from + FROM.length, to).trim() };
}
function write(file: string, { release, long }: { release: string; long: string }): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${[release.trimEnd(), long && `${FROM}\n\n${long.trim()}\n\n${TO}`].filter(Boolean).join("\n\n")}\n`);
}

export const writeRelease = (file: string, release: string): void => write(file, { ...partsOf(file), release });
export const writeLong = (file: string, long: string): void => {
  const { release } = partsOf(file);
  write(file, { release: release || "# Eval report, step 10\n\n`npm run eval` has not written the release report yet.", long });
};
