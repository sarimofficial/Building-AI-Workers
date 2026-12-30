import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

// A small local trace viewer: turns one trace file into a page with a bar for every span.
// The same .json file is plain OTLP JSON, so another viewer that reads OTLP can open it too.
const Value = z.looseObject({}).transform((value): string => {
  const inner = Object.values(value)[0];
  const list = z.looseObject({ values: z.array(z.looseObject({})) }).safeParse(inner);
  return list.success ? list.data.values.map((item) => String(Object.values(item)[0])).join(", ") : String(inner);
});
const SpanSchema = z.looseObject({
  traceId: z.string(),
  name: z.string(),
  startTimeUnixNano: z.string(),
  endTimeUnixNano: z.string(),
  parentSpanId: z.string().optional(),
  status: z.looseObject({ code: z.number().optional() }).optional(),
  attributes: z.array(z.looseObject({ key: z.string(), value: Value })).default([]),
});
const TraceFile = z.looseObject({
  resourceSpans: z.array(z.looseObject({ scopeSpans: z.array(z.looseObject({ spans: z.array(SpanSchema) })) })),
});

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
const toMilliseconds = (nanoseconds: string) => Number(BigInt(nanoseconds) / 1000n) / 1000;

export function tracePage(otlpJson: string, fileName: string): string {
  const spans = TraceFile.parse(JSON.parse(otlpJson))
    .resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans))
    .map((span) => ({
      ...span,
      start: toMilliseconds(span.startTimeUnixNano),
      end: toMilliseconds(span.endTimeUnixNano),
      get: (key: string) => span.attributes.find((attribute) => attribute.key === key)?.value ?? "",
    }));
  const run = spans.find((span) => !span.parentSpanId);
  if (!run) throw new Error("This file has no run in it.");
  const total = Math.max(1, run.end - run.start);
  const children = spans.filter((span) => span !== run).sort((a, b) => a.start - b.start);

  const rows = [run, ...children].map((span) => {
    const kind = span === run ? "run" : span.name.startsWith("chat ") ? "model" : span.name === "wait_for_person" ? "person" : span.name === "outer_loop_check" ? "check" : "tool";
    const left = ((span.start - run.start) / total) * 100;
    const width = Math.max(0.3, ((span.end - span.start) / total) * 100);
    const seconds = (span.end - span.start) / 1000;
    const cost = span.get("lsiw.cost.usd");
    const input = span.get("gen_ai.usage.input_tokens");
    const label = {
      run: "whole run",
      model: `model call, turn ${span.get("lsiw.turn")}, attempt ${span.get("lsiw.attempt")}`,
      tool: span.get("gen_ai.tool.name") ? `${span.get("gen_ai.tool.name")} (${span.get("lsiw.tool.ran_on")})` : span.name === "host_refused" ? "stopped by the allow list" : "the program's own lookups (connector)",
      person: "waiting for a person",
      check: `the outer loop's check, look ${span.get("lsiw.outer.round")}`,
    }[kind];
    const outcome = {
      run: span.get("lsiw.stop_reason"),
      model: span.get("error.type") || span.get("gen_ai.response.finish_reasons"),
      tool: [span.get("error.type"), span.get("lsiw.tool.input_summary") || span.get("server.address") || (span.get("lsiw.tool.calls") && `${span.get("lsiw.tool.calls")} calls`)].filter(Boolean).join(": "),
      person: `${span.get("lsiw.invoice")}: ${span.get("lsiw.approval")}`,
      check: span.get("lsiw.outer.result"),
    }[kind];
    const cells = [
      label,
      outcome,
      `${seconds.toFixed(kind === "tool" ? 3 : 1)} s`,
      input && `${input} / ${span.get("gen_ai.usage.cache_read.input_tokens")} / ${span.get("gen_ai.usage.output_tokens")}`,
      cost && `$${Number(cost).toFixed(5)}`,
      span.get("lsiw.request_id"),
    ];
    const bar = `<i style="left:${left.toFixed(2)}%;width:${Math.min(width, 100 - left).toFixed(2)}%"></i>`;
    return `<tr class="${kind}${span.status?.code === 2 ? " failed" : ""}">${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}<td class="line">${bar}</td></tr>`;
  });

  const title = `${run.get("gen_ai.agent.name")}, version ${run.get("lsiw.agent.version")}: ${run.get("lsiw.stop_reason")}`;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
body { font: 13px/1.35 system-ui, sans-serif; margin: 20px; color: #1c2330; background: #fff; }
h1 { font-size: 18px; margin: 0 0 4px; }
p { margin: 0 0 12px; color: #56607a; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; padding: 2px 10px 2px 0; border-bottom: 1px solid #e8ebf2; white-space: nowrap; }
th { color: #56607a; font-weight: 600; }
td:nth-child(6) { font-family: ui-monospace, monospace; font-size: 11px; }
td:nth-child(2) { white-space: normal; max-width: 420px; }
.line { width: 34%; min-width: 180px; position: relative; }
.line i { position: absolute; top: 4px; bottom: 4px; background: #8a94ab; border-radius: 2px; }
.model .line i { background: #2f6fde; }
.model td:first-child, .tool td:first-child, .person td:first-child, .check td:first-child { padding-left: 14px; }
.person .line i { background: #d98a00; }
.check .line i { background: #1a7f37; }
.tool { color: #56607a; }
.run { font-weight: 600; }
.failed td { color: #b3261e; }
.failed .line i { background: #b3261e; }
</style>
<h1>${escapeHtml(title)}</h1>
<p>session ${escapeHtml(run.get("gen_ai.conversation.id"))} · company ${escapeHtml(run.get("lsiw.company"))} · ${escapeHtml(fileName)} · trace ${escapeHtml(run.traceId)} · ${children.length} spans under the run</p>
<table>
<tr><th>Span</th><th>Outcome or input</th><th>Took</th><th>Tokens in / cached / out</th><th>Cost</th><th>Request id</th><th>When</th></tr>
${rows.join("\n")}
</table>
</html>
`;
}

function newestTrace(folder: string): string {
  const files = existsSync(folder) ? readdirSync(folder).map((name) => join(folder, name, "trace.json")).filter((file) => existsSync(file)) : [];
  const [newest] = files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  if (!newest) throw new Error("There is no trace yet. Start a session first.");
  return newest;
}

if (import.meta.main) {
  const file = process.argv[2] ?? newestTrace(join(import.meta.dirname, "..", "runs"));
  if (!file.endsWith(".json")) throw new Error("Give a trace file that ends in .json.");
  const page = file.replace(/\.json$/, ".html");
  writeFileSync(page, tracePage(readFileSync(file, "utf8"), basename(file)));
  console.log(`Open this file in your browser:\n${page}`);
}
