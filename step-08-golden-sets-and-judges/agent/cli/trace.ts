import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes } from "@opentelemetry/api";
import { JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import type { SessionEvent } from "../src/events.ts";

// Turns a session's events into one OpenTelemetry trace: a span for the session, and under it one for each model call,
// each tool call, each lookup and each wait for a person. The events already hold no bill's text, prompt or key.
export async function traceOf(sessionId: string, events: SessionEvent[]): Promise<{ traceId: string; json: string }> {
  const created = events.find((event) => event.type === "session.created");
  const last = events.at(-1);
  if (!created || !last) throw new Error("There are no events to make a trace of.");
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ resource: resourceFromAttributes({ "service.name": "stockroom-ap-desk" }), spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  const tracer = provider.getTracer("lsiw-step-08");
  const time = (at: string) => new Date(at);
  const run = tracer.startSpan(
    `invoke_agent ${created.agent.name}`,
    {
      kind: SpanKind.INTERNAL,
      startTime: time(created.at),
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": created.agent.name,
        "gen_ai.agent.id": created.agent.id,
        "gen_ai.conversation.id": sessionId,
        "lsiw.agent.version": created.agent.version,
        "lsiw.environment.id": created.environment.id,
        "lsiw.company": created.company,
        "lsiw.trigger": created.trigger,
        "lsiw.budget.usd": created.budget_usd,
      },
    },
    ROOT_CONTEXT,
  );
  const inRun = trace.setSpan(ROOT_CONTEXT, run);
  const add = (name: string, kind: SpanKind, start: string, end: string, attributes: Attributes, error?: string) => {
    const span = tracer.startSpan(name, { kind, startTime: time(start), attributes }, inRun);
    if (error) span.setAttribute("error.type", error).setStatus({ code: SpanStatusCode.ERROR, message: error });
    span.end(time(end));
  };

  const uses = new Map(events.flatMap((event) => (event.type === "agent.mcp_tool_use" || event.type === "agent.tool_use" ? [[event.tool_use_id, event] as const] : [])));
  let asked: { ids: string[]; at: string } | undefined;
  let listed: string | undefined;
  for (const event of events) {
    if (event.type === "span.model_request_end") {
      const { input_tokens, output_tokens, cache_read_input_tokens } = event.model_usage;
      add(
        `chat ${created.model}`,
        SpanKind.CLIENT,
        event.started_at,
        event.at,
        {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": "cloudflare.workers_ai",
          "gen_ai.request.model": created.model,
          "gen_ai.response.finish_reasons": [event.outcome],
          "gen_ai.usage.input_tokens": input_tokens,
          "gen_ai.usage.output_tokens": output_tokens,
          "gen_ai.usage.cache_read.input_tokens": cache_read_input_tokens,
          "lsiw.turn": event.turn,
          "lsiw.attempt": event.attempt,
          "lsiw.cost.usd": event.cost_usd,
          ...(event.request_id && { "lsiw.request_id": event.request_id }),
        },
        event.is_error ? event.outcome : undefined,
      );
    } else if (event.type === "agent.mcp_tool_result" || event.type === "agent.tool_result") {
      const ranOn = event.type === "agent.mcp_tool_result" ? "connector" : "host";
      const use = uses.get(event.tool_use_id);
      add(
        `execute_tool ${event.name}`,
        ranOn === "connector" ? SpanKind.CLIENT : SpanKind.INTERNAL,
        event.started_at,
        event.at,
        {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": event.name,
          "gen_ai.tool.call.id": event.tool_use_id,
          "lsiw.tool.input_summary": use?.input_summary ?? "",
          "lsiw.tool.permission": use?.evaluated_permission ?? "",
          "lsiw.tool.ran_on": ranOn,
        },
        event.is_error ? "tool_error" : undefined,
      );
    } else if (event.type === "host.lookup") {
      add("read_order_records", SpanKind.CLIENT, event.started_at, event.at, { "lsiw.tool.ran_on": "connector", "lsiw.lookup": event.what, "lsiw.tool.calls": event.calls });
    } else if (event.type === "environment.host_refused") {
      add("host_refused", SpanKind.CLIENT, event.at, event.at, { "server.address": event.host, "lsiw.tool.ran_on": "host" }, "host_not_allowed");
    } else if (event.type === "session.status_idle" && event.stop_reason.type === "requires_check") {
      listed = event.at;
    } else if (event.type === "host.outer_check") {
      // From the worker's list to the portal's answer: mostly the queue's own waiting time.
      add("outer_loop_check", SpanKind.INTERNAL, listed ?? event.at, event.at, { "lsiw.outer.round": event.round, "lsiw.outer.result": event.result });
    } else if (event.type === "session.status_idle" && event.stop_reason.type === "requires_action") {
      asked = { ids: event.stop_reason.event_ids, at: event.at };
    } else if (event.type === "user.tool_confirmation" && asked) {
      const use = uses.get(event.tool_use_id);
      add("wait_for_person", SpanKind.INTERNAL, asked.at, event.at, { "lsiw.invoice": use?.name === "record_verdicts" ? "the list of verdicts" : (use?.input_summary ?? ""), "lsiw.approval": event.result });
      // The next question on the screen starts when this one is answered.
      asked.at = event.at;
    }
  }
  const stop = events.findLast((event) => event.type === "session.status_idle")?.stop_reason.type ?? "running";
  const usage = events.findLast((event) => event.type === "session.usage");
  run.setAttributes({ "lsiw.stop_reason": stop, ...(usage && { "lsiw.turns": usage.turns, "lsiw.cost.usd": usage.list_cost_usd }) });
  if (stop !== "end_turn") run.setStatus({ code: SpanStatusCode.ERROR, message: stop });
  run.end(time(last.at));
  await provider.forceFlush();
  const bytes = JsonTraceSerializer.serializeRequest([...exporter.getFinishedSpans()]);
  if (!bytes) throw new Error("The trace could not be written as JSON.");
  return { traceId: run.spanContext().traceId, json: new TextDecoder().decode(bytes) };
}
