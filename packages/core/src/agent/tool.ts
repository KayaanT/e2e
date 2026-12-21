import type { Tool, ToolExecutionOptions } from 'ai';
import type { StepExecutorContext } from './executor.ts';
import type { AgentTool, JsonValue } from '../types.ts';
import { TestError } from '../internal/errors.ts';
import { isReadonlyArray } from '../internal/objects.ts';
import { AgentError } from './error.ts';
import { isStandardSchema } from '../internal/standard-schema.ts';

const DEFINED_TOOL_MARKER = Symbol.for('e2e.defined-tool.v1');

export interface ToolAnnotations {
  /**
   * Whether executing the tool can change application state. A mutating tool
   * consumes an action-budget slot and ends trace replay for the step. A
   * read-only tool replays (`replayCheck`): the replay runs it again and goes
   * on only when its whole output matches the recording's.
   */
  readonly mutates: boolean;
  /**
   * Platforms this tool is offered on; absent means every platform. A suite
   * that mixes targets of different platforms keeps a gesture tool off the
   * platforms that cannot honor it by declaring this, not by splitting
   * configs.
   */
  readonly platforms?: readonly string[];
}

export interface DefinedTool {
  readonly tool: Tool;
  readonly annotations: ToolAnnotations;
}

/** Attaches required semantics to an AI SDK tool. */
export function defineTool(tool: Tool, annotations: ToolAnnotations): DefinedTool {
  if (typeof tool !== 'object' || tool === null || typeof tool.execute !== 'function') {
    throw new TestError('INVALID_ARGUMENT', 'defineTool requires an AI SDK tool with an execute function');
  }
  if (annotations === undefined || typeof annotations !== 'object') {
    throw new TestError('INVALID_ARGUMENT', 'defineTool requires annotations: { mutates }');
  }
  if (typeof annotations.mutates !== 'boolean') {
    throw new TestError('INVALID_ARGUMENT', 'annotations.mutates must be a boolean');
  }
  if (
    annotations.platforms !== undefined &&
    (!isReadonlyArray(annotations.platforms) ||
      annotations.platforms.length === 0 ||
      annotations.platforms.some((platform) => typeof platform !== 'string' || platform === ''))
  ) {
    throw new TestError(
      'INVALID_ARGUMENT',
      'annotations.platforms must be a non-empty array of platform names when present',
    );
  }
  const defined: DefinedTool = {
    tool,
    annotations: {
      mutates: annotations.mutates,
      ...(annotations.platforms === undefined ? {} : { platforms: [...annotations.platforms] }),
    },
  };
  Object.defineProperty(defined, DEFINED_TOOL_MARKER, { value: true });
  return Object.freeze(defined);
}

export function toolAppliesTo(defined: Pick<DefinedTool, 'annotations'>, platform: string): boolean {
  return defined.annotations.platforms === undefined || defined.annotations.platforms.includes(platform);
}

export function isDefinedTool(value: unknown): value is DefinedTool {
  return typeof value === 'object' && value !== null && DEFINED_TOOL_MARKER in value;
}

/** Project tools can attach screenshots. Read-only tools can also observe the screen. */
export type ToolContext = Pick<StepExecutorContext, 'observe' | 'attachScreenshot'>;

/** The capabilities the built-in agent supplied to the running tool. */
export function getToolContext(options: object): ToolContext {
  const context = (options as { [TOOL_CONTEXT]?: ToolContext })[TOOL_CONTEXT];
  if (context === undefined || typeof context.observe !== 'function') {
    throw new TestError('INVALID_ARGUMENT', 'this tool needs the observation context the built-in agent supplies');
  }
  return {
    observe: context.observe,
    attachScreenshot: context.attachScreenshot,
  };
}

const TOOL_CONTEXT = Symbol.for('e2e.tool-context.v1');

export function withToolContext(options: ToolExecutionOptions<unknown>, context: ToolContext): ToolExecutionOptions<unknown> {
  return Object.assign({}, options, { [TOOL_CONTEXT]: context });
}

export type InputCheck = (input: JsonValue) => Promise<boolean>;

function inputCheck(schema: unknown): InputCheck | undefined {
  let accepts: (input: unknown) => Promise<boolean>;
  if (isStandardSchema(schema)) {
    accepts = async (input) => (await schema['~standard'].validate(input)).issues === undefined;
  } else {
    const validate: unknown = typeof schema === 'object' && schema !== null ? Reflect.get(schema, 'validate') : undefined;
    if (typeof validate !== 'function') return undefined;
    accepts = async (input) => {
      const result: unknown = await Reflect.apply(validate, schema, [input]);
      return typeof result === 'object' && result !== null && Reflect.get(result, 'success') === true;
    };
  }
  return async (input) => {
    try {
      return await accepts(structuredClone(input));
    } catch {
      return false;
    }
  };
}

export function replayCheck(defined: AgentTool): InputCheck | undefined {
  const tool = defined.tool as Tool;
  const replays = !defined.annotations.mutates && (tool.needsApproval === undefined || tool.needsApproval === false) && tool.toModelOutput === undefined;
  return replays ? inputCheck(tool.inputSchema) : undefined;
}

export function executeProjectTool(
  defined: AgentTool,
  input: unknown,
  options: ToolExecutionOptions<unknown>,
  context: ToolContext,
): unknown {
  const { mutates } = defined.annotations;
  const tool = defined.tool as Tool;
  return tool.execute!(input, withToolContext(options, {
    observe: (observeOptions) => {
      if (mutates) {
        throw new AgentError('POLICY_DENIED', 'only read-only tools may request observations; observe in a separate tool call');
      }
      return context.observe(observeOptions);
    },
    attachScreenshot: (pixels, label) => context.attachScreenshot(pixels, label),
  }));
}
