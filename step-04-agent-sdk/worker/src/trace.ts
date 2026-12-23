import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Attributes, type Context, type Span, type Tracer } from "@opentelemetry/api";
import { JsonTraceSerializer } from "@opentelemetry/otlp-transformer";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from "@opentelemetry/sdk-trace";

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
    this.#tracer = this.#provider.getTracer("lsiw-step-04");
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

  modelCall(call: { provider: string; model: string; maxReplyTokens: number; turn: number; attempt: number; startTime?: number }): Span {
    return this.#tracer.startSpan(
      `chat ${call.model}`,
      {
        kind: SpanKind.CLIENT,
        ...(call.startTime !== undefined && { startTime: call.startTime }),
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.provider.name": call.provider,
          "gen_ai.request.model": call.model,
          "gen_ai.request.max_tokens": call.maxReplyTokens,
          "lsiw.turn": call.turn,
          "lsiw.attempt": call.attempt,
        },
      },
      this.#context,
    );
  }

  // A tool the model asked for. It ran on the connector, or in this program.
  toolCall(tool: { name: string; callId: string; inputSummary: string; ranOn: "connector" | "worker"; startTime: number }): Span {
    return this.#tracer.startSpan(
      `execute_tool ${tool.name}`,
      {
        kind: tool.ranOn === "connector" ? SpanKind.CLIENT : SpanKind.INTERNAL,
        startTime: tool.startTime,
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": tool.name,
          "gen_ai.tool.call.id": tool.callId,
          "lsiw.tool.input_summary": tool.inputSummary,
          "lsiw.tool.ran_on": tool.ranOn,
        },
      },
      this.#context,
    );
  }

  // The program's own lookups on the connector, which no model asked for: one span for all of them.
  programReads(): Span {
    return this.#tracer.startSpan("read_order_records", { kind: SpanKind.CLIENT, attributes: { "lsiw.tool.ran_on": "connector" } }, this.#context);
  }

  // The run stands still until a person answers.
  waitForPerson(invoiceNumber: string): Span {
    return this.#tracer.startSpan("wait_for_person", { kind: SpanKind.INTERNAL, attributes: { "lsiw.invoice": invoiceNumber } }, this.#context);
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
