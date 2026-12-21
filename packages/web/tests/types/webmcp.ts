import type { WebContext, WebMcp, WebMcpTool, WebOptions, WebScreen } from '../../src/index.ts';
import type { JsonValue } from '@e2e-dev/core';

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
function assertTrue<T extends true>(): T | undefined {
  return undefined;
}

assertTrue<Equal<WebScreen['webMcp'], WebMcp>>();

assertTrue<Equal<WebMcpTool, {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: JsonValue;
  readonly annotations?: {
    readonly readOnly?: boolean;
    readonly untrustedContent?: boolean;
    readonly consequential?: boolean;
  };
}>>();
assertTrue<Equal<Parameters<WebMcp['listTools']>, []>>();
assertTrue<Equal<ReturnType<WebMcp['listTools']>, Promise<readonly WebMcpTool[]>>>();
assertTrue<Equal<Parameters<WebMcp['callTool']>, [name: string, input?: { readonly [key: string]: JsonValue } | null | undefined]>>();
assertTrue<Equal<ReturnType<WebMcp['callTool']>, Promise<JsonValue>>>();

declare const context: WebContext;
declare const screen: WebScreen;
declare const tools: Awaited<ReturnType<WebMcp['listTools']>>;
declare const tool: WebMcpTool;

void screen.webMcp.callTool('add', { a: 2, b: 40 });
void screen.webMcp.callTool('refresh');
void screen.webMcp.callTool('refresh', null);
// @ts-expect-error webMcp moved from context to screen
context.webmcp satisfies unknown;
// @ts-expect-error webMcp moved from context to screen
context.webMcp satisfies unknown;
// @ts-expect-error a tool name is a string
void screen.webMcp.callTool(42);
// @ts-expect-error input is an object
void screen.webMcp.callTool('add', 42);
// @ts-expect-error input is an object, not a list
void screen.webMcp.callTool('add', [2, 40]);
// @ts-expect-error input is JSON, so it holds no function
void screen.webMcp.callTool('add', { a: () => 2 });
// @ts-expect-error input is JSON, so it holds no Date
void screen.webMcp.callTool('add', { at: new Date() });
// @ts-expect-error the list is read-only
tools.push(tool);
// @ts-expect-error a tool is read-only
tool.name = 'renamed';
// @ts-expect-error the hint is `readOnly`, not the spec's `readOnlyHint`
tool.annotations?.readOnlyHint satisfies unknown;
declare const other: WebScreen;
// @ts-expect-error the member cannot be replaced
screen.webMcp = other.webMcp;

assertTrue<Equal<WebOptions['webMcp'], boolean | undefined>>();
({ webMcp: true } satisfies WebOptions);
// @ts-expect-error webMcp was renamed from webmcp
({ webmcp: true } satisfies WebOptions);
// @ts-expect-error webMcp is a boolean
({ webMcp: 'on' } satisfies WebOptions);
