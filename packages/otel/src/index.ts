import { AsyncLocalStorage } from 'node:async_hooks';
import { OpenTelemetry } from '@ai-sdk/otel';
import { registerTelemetry, type Telemetry, type TelemetryOptions } from 'ai';
import { ROOT_CONTEXT, SpanStatusCode, trace, type Attributes, type AttributeValue, type Span } from '@opentelemetry/api';
import { hrTimeDuration, millisToHrTime } from '@opentelemetry/core';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { AlwaysOnSampler, TracerProvider, type ReadableSpan, type Span as SdkSpan } from '@opentelemetry/sdk-trace';
import { isRecord, jsonData, omitSpanMedia, promptMessages, readableFile, redactedContent, redactedNumber, setTraceField, traceInput, traceSource, type ToolView } from './ai-trace-content.ts';
import pkg from '../package.json' with { type: 'json' };

/** The runner owns the scope. Consumers of the recorder can typecheck without core installed. */
interface ActiveScope {
  readonly scope: {
    readonly test: string;
    readonly testId: string;
    readonly target: string;
    readonly agent: string;
    readonly attempt: number;
    readonly api?: string;
    readonly label?: string;
  };
  readonly parent?: ActiveScope;
  readonly startMs: number;
  readonly endMs?: number;
  readonly verdict?: {
    readonly status: string;
    readonly error?: { readonly code: string; readonly message: string };
  };
}

export interface RecorderOptions {
  scopeStorage: { getStore(): ActiveScope | undefined };
  redact: (text: string) => string;
  providerFailureMessage: (cause: unknown) => string;
}

type Rejection = { time: ReadableSpan['endTime']; statusCode: number | undefined; message: string | undefined };

/** The OTLP serializer owns the contents of each resource. */
export interface AiTraceDocument {
  readonly resourceSpans: readonly unknown[];
}

/** A failed batch invalidates the whole file, even when other workers succeeded. */
export type AiTraceSnapshot = AiTraceDocument & { readonly failed?: true };

const durationHook = 'recordInferenceDuration';
if (typeof Reflect.get(OpenTelemetry.prototype, durationHook) !== 'function') {
  throw new Error('cannot isolate @ai-sdk/otel metrics');
}

function toolKey(callId: string, toolId: string): string {
  return JSON.stringify([callId, toolId]);
}

function spanToolKey({ attributes }: ReadableSpan): string | undefined {
  const call = attributes['e2e.internal.call'];
  const tool = attributes['gen_ai.tool.call.id'];
  return typeof call === 'string' && typeof tool === 'string' ? toolKey(call, tool) : undefined;
}

function chatCallId({ attributes }: ReadableSpan): string | undefined {
  const call = attributes['e2e.internal.call'];
  return typeof call === 'string' && attributes['gen_ai.operation.name'] === 'chat' ? call : undefined;
}

function attribution(active: ActiveScope | undefined): Attributes {
  if (!active) return {};
  const { test, testId, target, agent, attempt, api, label } = active.scope;
  return {
    'gen_ai.agent.name': agent,
    'e2e.test.title': test,
    'e2e.test.id': testId,
    'e2e.test.attempt': attempt,
    'e2e.target': target,
    ...(api === undefined ? {} : { 'e2e.step.api': api, 'e2e.step.label': label }),
  };
}

function scopeName({ scope }: ActiveScope, redact: (text: string) => string): string {
  if (scope.api !== undefined) {
    const label = redact(scope.label ?? '');
    return label === '' ? scope.api : `${scope.api} ${JSON.stringify(label.length <= 80 ? label : label.slice(0, 80) + '…')}`;
  }
  const parts = [scope.test];
  if (scope.agent !== 'default') parts.push(`as ${scope.agent}`);
  if (scope.attempt > 0) parts.push(`attempt ${scope.attempt + 1}`);
  return parts.join(' · ');
}

function abortSpan(span: Span, message: string): void {
  span.setAttribute('error.type', 'aborted');
  span.setStatus({ code: SpanStatusCode.ERROR, message });
}

class Recording extends OpenTelemetry {
  readonly tool = new AsyncLocalStorage<Span>();
  readonly tools = new Map<string, Span>();
  readonly views = new Map<string, ToolView[]>();
  readonly chats = new Map<string, { span: Span; rejection?: Rejection }>();
  aborting = false;

  constructor(options: ConstructorParameters<typeof OpenTelemetry>[0], private readonly describeError: RecorderOptions['providerFailureMessage']) {
    super(options);
  }

  private withProviderMessage<T extends { error: unknown }>(event: T): T {
    const { error } = event;
    const message = this.describeError(error);
    if (!(error instanceof Error)) return { ...event, error: new Error(message) };
    if (message === error.message) return event;
    return { ...event, error: Object.create(error, { message: { value: message } }) };
  }

  override async executeLanguageModelCall<T>(
    { callId, execute, recordInputs, recordOutputs }: Pick<TelemetryOptions, 'recordInputs' | 'recordOutputs'> & {
      callId: string; execute: () => PromiseLike<T>;
    },
  ): Promise<T> {
    const chat = this.chats.get(callId);
    if (!chat) return execute();
    delete chat.rejection;
    const rejected = (error: unknown) => {
      chat.rejection = {
        time: millisToHrTime(Date.now()),
        statusCode: isRecord(error) && typeof error['statusCode'] === 'number' ? error['statusCode'] : undefined,
        message: recordInputs === false || recordOutputs === false ? undefined : this.describeError(error),
      };
    };
    let result: T;
    try {
      result = await execute();
    } catch (error) {
      rejected(error);
      throw error;
    }
    const response: unknown = result;
    if (isRecord(response) && response['stream'] instanceof ReadableStream) {
      response['stream'] = response['stream'].pipeThrough(new TransformStream({
        transform(part: unknown, controller) {
          if (isRecord(part) && part['type'] === 'error') rejected(part['error']);
          controller.enqueue(part);
        },
      }));
    }
    return result;
  }

  override executeTool<T>({ callId, toolCallId, execute }: { callId: string; toolCallId: string; execute: () => PromiseLike<T> }): PromiseLike<T> {
    const span = this.tools.get(toolKey(callId, toolCallId));
    return span ? this.tool.run(span, execute) : execute();
  }

  override onStart(event: Parameters<OpenTelemetry['onStart']>[0]): void {
    const start = { ...event, runtimeContext: {} };
    if ('prompt' in start && Array.isArray(start.prompt)) {
      return super.onStart({ ...start, prompt: promptMessages(start.prompt) });
    }
    super.onStart('messages' in start && start.messages ? { ...start, messages: promptMessages(start.messages) } : start);
  }

  override onObjectStepStart(event: Parameters<OpenTelemetry['onObjectStepStart']>[0]): void {
    super.onObjectStepStart(event.promptMessages ? { ...event, promptMessages: promptMessages(event.promptMessages) } : event);
  }

  override onLanguageModelCallStart(event: Parameters<OpenTelemetry['onLanguageModelCallStart']>[0]): void {
    super.onLanguageModelCallStart({ ...event, messages: promptMessages(event.messages) });
  }

  override experimental_onDecideStart(event: Parameters<OpenTelemetry['experimental_onDecideStart']>[0]): void {
    super.experimental_onDecideStart({ ...event, runtimeContext: {}, state: Array.isArray(event.state) ? event.state.map(readableFile) : event.state });
  }

  override experimental_onExtractStart(event: Parameters<OpenTelemetry['experimental_onExtractStart']>[0]): void {
    super.experimental_onExtractStart({ ...event, runtimeContext: {} });
  }

  override experimental_onDecisionModelCallStart(event: Parameters<OpenTelemetry['experimental_onDecisionModelCallStart']>[0]): void {
    super.experimental_onDecisionModelCallStart({ ...event, state: event.state.map(readableFile) });
  }

  override onStepError(event: Parameters<OpenTelemetry['onStepError']>[0]): void {
    super.onStepError(this.withProviderMessage(event));
  }

  override onStepEnd(event: Parameters<OpenTelemetry['onStepEnd']>[0]): void {
    const chat = this.chats.get(event.callId);
    if (event.finishReason === 'error' && chat?.rejection) {
      chat.span.setStatus({ code: SpanStatusCode.ERROR });
      chat.span.end(chat.rejection.time);
    }
    super.onStepEnd(event);
  }

  override onError(event: unknown): void {
    super.onError(event && typeof event === 'object' && 'error' in event ? this.withProviderMessage(event) : event);
  }

  override onLanguageModelCallEnd(event: Parameters<OpenTelemetry['onLanguageModelCallEnd']>[0]): void {
    const sources = event.content.filter(part => part.type === 'source');
    if (sources.length) this.chats.get(event.callId)?.span.setAttribute('ai.response.sources', JSON.stringify(sources.map(traceSource)));
    super.onLanguageModelCallEnd({ ...event, content: event.content.map(traceInput) });
  }

  override onToolExecutionStart(event: Parameters<OpenTelemetry['onToolExecutionStart']>[0]): void {
    super.onToolExecutionStart({ ...event, toolCall: traceInput(event.toolCall) });
  }

  override onToolExecutionEnd(event: Parameters<OpenTelemetry['onToolExecutionEnd']>[0]): void {
    const output = event.toolOutput;
    if (output.type !== 'tool-result') return super.onToolExecutionEnd(event);
    const binary: ToolView[] = [];
    const data = jsonData(output.output, binary);
    if (binary.length) this.views.set(toolKey(event.callId, event.toolCall.toolCallId), binary);
    super.onToolExecutionEnd({ ...event, toolOutput: { ...output, output: data } });
  }

  override onEnd(event: Parameters<OpenTelemetry['onEnd']>[0]): void {
    if ('object' in event) return super.onEnd({ ...event, object: jsonData(event.object) });
    if (!('content' in event)) return super.onEnd(event);
    const content = event.content.filter(part => part.type !== 'tool-result').map(traceInput);
    super.onEnd({ ...event, content });
  }

  override onAbort(event: Parameters<OpenTelemetry['onAbort']>[0]): void {
    this.aborting = true;
    try {
      super.onAbort(event);
    } finally {
      this.aborting = false;
    }
  }
}

type TraceRun = { telemetry?: Telemetry };
const currentRun = new AsyncLocalStorage<TraceRun>();
let activeRuns = 0;

const scopedTelemetry = new Proxy<Telemetry>({}, {
  get(_, key: keyof Telemetry) {
    const telemetry = currentRun.getStore()?.telemetry;
    const hook = telemetry?.[key];
    return typeof hook === 'function' ? hook.bind(telemetry) : hook;
  },
});

function unregisterScopedTelemetry(): void {
  const integrations = globalThis.AI_SDK_TELEMETRY_INTEGRATIONS;
  if (!integrations) return;
  const index = integrations.indexOf(scopedTelemetry);
  if (index >= 0) integrations.splice(index, 1);
}

/** Capture only calls made by this run, including calls in user tests and custom agents. */
export async function withAiTrace<T>(
  options: RecorderOptions & { onSpans: (snapshot: AiTraceSnapshot) => void },
  work: () => Promise<T>,
): Promise<T> {
  const recorder = new AiTraceRecorder(options);
  const run: TraceRun = { telemetry: recorder.telemetry };
  if (activeRuns === 0) registerTelemetry(scopedTelemetry);
  activeRuns++;
  try {
    return await currentRun.run(run, work);
  } finally {
    delete run.telemetry;
    activeRuns--;
    if (activeRuns === 0) unregisterScopedTelemetry();
    const snapshot = recorder.drain({ all: true });
    recorder.dispose();
    options.onSpans(snapshot);
  }
}

/** A child worker owns its process, including bootstrap and every subsequent IPC request. */
export function registerWorkerAiTrace(options: RecorderOptions) {
  const recorder = new AiTraceRecorder(options);
  registerTelemetry(recorder.telemetry);
  return recorder;
}

/** One private provider per recorder. No global tracer or context manager is installed. */
export class AiTraceRecorder {
  private readonly scopeSpans = new WeakMap<ActiveScope, Span>();
  private readonly scopes = new Set<ActiveScope>();
  private readonly open = new Map<string, SdkSpan>();
  private readonly ended: { span: ReadableSpan; rejection: Rejection | undefined }[] = [];
  private disposed = false;
  private readonly tracer = new TracerProvider({
    sampler: new AlwaysOnSampler(),
    resource: resourceFromAttributes({ 'service.name': 'e2e' }),
    spanProcessors: [{
      onStart: span => {
        this.open.set(span.spanContext().spanId, span);
        const call = chatCallId(span);
        if (call !== undefined) this.recording.chats.set(call, { span });
        const key = spanToolKey(span);
        if (key) this.recording.tools.set(key, span);
      },
      onEnding: span => {
        const call = span.attributes['e2e.internal.call'];
        omitSpanMedia(span, typeof call === 'string' ? id => this.recording.views.get(toolKey(call, id)) : undefined);
        if (this.recording.aborting && span.status.code === SpanStatusCode.UNSET) abortSpan(span, 'the generation was aborted');
      },
      onEnd: span => {
        this.open.delete(span.spanContext().spanId);
        const key = spanToolKey(span);
        if (key) this.recording.tools.delete(key);
        const call = chatCallId(span);
        let rejection: Rejection | undefined;
        if (call !== undefined) {
          if (span.status.code === SpanStatusCode.ERROR) rejection = this.recording.chats.get(call)?.rejection;
          this.recording.chats.delete(call);
        }
        if (!this.disposed) this.ended.push({ span, rejection });
      },
      forceFlush: async () => {},
      shutdown: async () => {},
    }],
  }).getTracer('@e2e-dev/otel', pkg.version);

  private readonly recording: Recording;
  private readonly redact: RecorderOptions['redact'];

  constructor(private readonly options: RecorderOptions) {
    this.redact = options.redact;
    this.recording = new Recording({
      tracer: {
        startSpan: (name, spanOptions, context) => {
          const parent = context && trace.getSpan(context);
          return this.tracer.startSpan(name, spanOptions, parent ? trace.setSpan(ROOT_CONTEXT, parent) : this.parent());
        },
        startActiveSpan: this.tracer.startActiveSpan.bind(this.tracer),
      },
      enrichSpan: ({ callId }) => ({ ...attribution(options.scopeStorage.getStore()), 'e2e.internal.call': callId }),
      agentSpanName: 'functionId',
      usage: true,
      providerMetadata: true,
      toolChoice: true,
      experimental_decision: true,
    }, options.providerFailureMessage);
    Object.defineProperty(this.recording, durationHook, { value: () => {} });
  }

  get telemetry(): Telemetry {
    return this.recording;
  }

  private parent() {
    const tool = this.recording.tool.getStore();
    if (tool) return trace.setSpan(ROOT_CONTEXT, tool);
    const scope = this.options.scopeStorage.getStore();
    return scope ? trace.setSpan(ROOT_CONTEXT, this.scopeSpan(scope)) : ROOT_CONTEXT;
  }

  private scopeSpan(active: ActiveScope): Span {
    const existing = this.scopeSpans.get(active);
    if (existing) return existing;
    const parent = active.parent ? trace.setSpan(ROOT_CONTEXT, this.scopeSpan(active.parent)) : ROOT_CONTEXT;
    const span = this.tracer.startSpan('', { startTime: active.startMs, attributes: attribution(active) }, parent);
    this.scopeSpans.set(active, span);
    this.scopes.add(active);
    return span;
  }

  private endScope(active: ActiveScope): void {
    const { verdict, startMs, endMs } = active;
    const span = this.scopeSpan(active);
    span.updateName(scopeName(active, this.redact));
    if (endMs === undefined) {
      abortSpan(span, 'run ended before this did');
    } else if (verdict && verdict.status !== 'passed' && verdict.status !== 'skipped') {
      span.setAttribute('error.type', verdict.error?.code ?? verdict.status);
      const message = this.redact(verdict.error?.message ?? verdict.status).split('\n', 1)[0] ?? '';
      span.setStatus({ code: SpanStatusCode.ERROR, message });
    }
    span.end(Math.max(startMs, endMs ?? Date.now()));
  }

  /** A tool can register a secret after a model span ends. Sanitize at the worker boundary. */
  drain({ all = false } = {}): AiTraceSnapshot {
    try {
      for (const active of this.scopes) {
        if (!all && active.endMs === undefined) continue;
        this.scopes.delete(active);
        this.endScope(active);
      }
      if (all) {
        for (const span of this.open.values()) {
          span.updateName(this.redact(span.name));
          abortSpan(span, 'run ended before this did');
          span.end();
        }
      }
      const request = JsonTraceSerializer.serializeRequest(this.ended.map(({ span, rejection }) => this.redacted(span, rejection)));
      const document: unknown = JSON.parse(new TextDecoder().decode(request));
      if (isRecord(document) && Array.isArray(document['resourceSpans'])) {
        return { resourceSpans: document['resourceSpans'] };
      }
    } catch {
    } finally {
      this.ended.length = 0;
      if (!this.open.size) this.recording.views.clear();
    }
    return { resourceSpans: [], failed: true };
  }

  /** Stop capturing even if the SDK retained callbacks for work that outlived the run. */
  dispose(): void {
    this.disposed = true;
  }

  private redacted(span: ReadableSpan, rejection?: Rejection): ReadableSpan {
    const attributes = { ...span.attributes };
    if (rejection?.statusCode !== undefined) attributes['http.response.status_code'] = rejection.statusCode;
    if (span.status.code === SpanStatusCode.ERROR && attributes['error.type'] === undefined) {
      const status = attributes['http.response.status_code'];
      const type = span.events.findLast(event => event.name === 'exception')?.attributes?.['exception.type'];
      const exception = typeof type === 'string' && type ? type : '_OTHER';
      attributes['error.type'] = typeof status === 'number' ? String(status) : exception;
    }
    const message = span.status.message ?? rejection?.message;
    const endTime = rejection?.time ?? span.endTime;
    return {
      name: this.redact(span.name),
      kind: span.kind,
      spanContext: () => span.spanContext(),
      ...(span.parentSpanContext && { parentSpanContext: span.parentSpanContext }),
      startTime: span.startTime,
      endTime,
      duration: hrTimeDuration(span.startTime, endTime),
      ended: span.ended,
      status: { code: span.status.code, ...(message ? { message: this.redact(message) } : {}) },
      attributes: this.attributes(attributes),
      links: span.links.map(link => ({ ...link, ...(link.attributes && { attributes: this.attributes(link.attributes) }) })),
      events: span.events.map(event => ({
        ...event, name: this.redact(event.name), ...(event.attributes && { attributes: this.attributes(event.attributes) }),
      })),
      resource: span.resource,
      instrumentationScope: span.instrumentationScope,
      droppedAttributesCount: span.droppedAttributesCount,
      droppedEventsCount: span.droppedEventsCount,
      droppedLinksCount: span.droppedLinksCount,
    };
  }

  private attributes(input: Attributes): Attributes {
    const attributes = new Map<string, AttributeValue>();
    for (const [key, value] of Object.entries(input)) {
      if (key.startsWith('e2e.internal.')) continue;
      let kept: AttributeValue;
      if (typeof value === 'string') kept = redactedContent(key, value, this.redact) ?? this.redact(value);
      else if (typeof value === 'boolean') kept = value;
      else if (typeof value === 'number' && Math.abs(value) < 2 ** 63) kept = redactedNumber(value, this.redact);
      else if (Array.isArray(value) && value.every(item => typeof item === 'string')) kept = value.map(this.redact);
      else continue;
      const name = key === 'gen_ai.usage.cache_creation.input_tokens' ? 'gen_ai.usage.cache_write.input_tokens' : key;
      setTraceField(attributes, this.redact(name), kept);
    }
    return Object.fromEntries(attributes);
  }
}
