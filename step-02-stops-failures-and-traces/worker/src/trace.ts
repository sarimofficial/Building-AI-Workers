import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type Context, type Span, type Tracer } from "@opentelemetry/api";
import { JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { MODEL } from "./config.ts";

// One trace per run: a span for the run, and under it one for each model call and each tool call.
// Names starting gen_ai. are OpenTelemetry's generative AI conventions; names starting lsiw. are ours.
// No prompt, invoice, reason or key ever goes in a span.
export class RunTrace {
  readonly #exporter = new InMemorySpanExporter();
  readonly #provider: TracerProvider;
  readonly #tracer: Tracer;
  readonly #run: Span;
  readonly #context: Context;

  constructor(attributes: Attributes) {
    this.#provider = new TracerProvider({
      resource: resourceFromAttributes({ "service.name": "stockroom-ap-desk" }),
      spanProcessors: [new SimpleSpanProcessor({ exporter: this.#exporter })],
    });
    this.#tracer = this.#provider.getTracer("lsiw-step-02");
    this.#run = this.#tracer.startSpan(
      "invoke_agent ap-desk",
      { kind: SpanKind.INTERNAL, attributes: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "ap-desk", ...attributes } },
      ROOT_CONTEXT,
    );
    this.#context = trace.setSpan(ROOT_CONTEXT, this.#run);
  }

  get traceId(): string {
    return this.#run.spanContext().traceId;
  }

  modelCall(turn: number, attempt: number, maxReplyTokens: number): Span {
    return this.#tracer.startSpan(
      `chat ${MODEL}`,
      {
        kind: SpanKind.CLIENT,
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": "cloudflare.workers_ai",
          "gen_ai.request.model": MODEL,
          "gen_ai.request.max_tokens": maxReplyTokens,
          "lsiw.turn": turn,
          "lsiw.attempt": attempt,
        },
      },
      this.#context,
    );
  }

  toolCall(name: string, callId: string, inputSummary: string, startTime: number): Span {
    return this.#tracer.startSpan(
      `execute_tool ${name}`,
      {
        kind: SpanKind.INTERNAL,
        startTime,
        attributes: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name, "gen_ai.tool.call.id": callId, "lsiw.tool.input_summary": inputSummary },
      },
      this.#context,
    );
  }

  // Ends the run's span and returns every span. Call it once.
  async finish(attributes: Attributes, error?: string): Promise<readonly ReadableSpan[]> {
    this.#run.setAttributes(attributes);
    if (error) this.#run.setStatus({ code: SpanStatusCode.ERROR, message: error });
    this.#run.end();
    await this.#provider.forceFlush();
    return this.#exporter.getFinishedSpans();
  }
}

export function failSpan(span: Span, errorType: string): void {
  span.setAttribute("error.type", errorType);
  span.setStatus({ code: SpanStatusCode.ERROR, message: errorType });
}

// OTLP JSON, the format that Jaeger and other trace viewers open.
export function toOtlpJson(spans: readonly ReadableSpan[]): string {
  const bytes = JsonTraceSerializer.serializeRequest([...spans]);
  if (!bytes) throw new Error("The trace could not be written as JSON.");
  return new TextDecoder().decode(bytes);
}
