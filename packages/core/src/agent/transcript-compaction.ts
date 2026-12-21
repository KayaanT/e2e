import type { FilePart, ModelMessage, TextPart, ToolResultPart, UserContent } from 'ai';
import { FULL_SCREEN_PATTERN, toolResultTexts } from './screen-update.ts';

type UserPart = Exclude<UserContent, string>[number];
type ToolPart = Extract<ModelMessage, { role: 'tool' }>['content'][number];
type ContentItem = Extract<ToolResultPart['output'], { type: 'content' }>['value'][number];

interface PartRewrite {
  readonly user: (part: UserPart) => UserPart | undefined;
  readonly tool: (part: ToolPart) => ToolPart | undefined;
}

function transcriptParts(messages: readonly ModelMessage[]): (UserPart | ToolPart)[] {
  const parts: (UserPart | ToolPart)[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      parts.push(...(typeof message.content === 'string' ? [asTextPart(message.content)] : message.content));
    } else if (message.role === 'tool') {
      parts.push(...message.content);
    }
  }
  return parts;
}

function asTextPart(text: string): TextPart {
  return { type: 'text', text };
}

function rewriteOldestParts(messages: ModelMessage[], count: number, rewrite: PartRewrite): ModelMessage[] {
  let remaining = count;
  const rewriteAll = <P>(parts: readonly P[], one: (part: P) => P | undefined): P[] | undefined => {
    let changed = false;
    const next = parts.map((part) => {
      if (remaining <= 0) return part;
      const replaced = one(part);
      if (replaced === undefined) return part;
      remaining -= 1;
      changed = true;
      return replaced;
    });
    return changed ? next : undefined;
  };
  return messages.map((message) => {
    if (remaining <= 0) return message;
    if (message.role === 'user') {
      if (typeof message.content === 'string') {
        const [part] = rewriteAll([asTextPart(message.content)], rewrite.user) ?? [];
        return part?.type === 'text' ? { ...message, content: part.text } : message;
      }
      const content = rewriteAll(message.content, rewrite.user);
      return content === undefined ? message : { ...message, content };
    }
    if (message.role !== 'tool') return message;
    const content = rewriteAll(message.content, rewrite.tool);
    return content === undefined ? message : { ...message, content };
  });
}

const FULL_SCREEN_PRESERVE_COUNT = 1;

const KEEP_STALE_SCREEN_BYTES = 32 * 1024;

export interface CompactScreenHistoryOptions {
  readonly keepStaleBytes?: number;
}

export function compactScreenHistory(
  messages: ModelMessage[],
  options: CompactScreenHistoryOptions = {},
): ModelMessage[] {
  const screens = transcriptParts(messages).map(fullScreenText).filter((text) => text !== undefined);
  const stale = screens.length - FULL_SCREEN_PRESERVE_COUNT;
  if (stale <= 0) return messages;
  const staleBytes = screens.slice(0, stale).reduce((bytes, text) => bytes + Buffer.byteLength(text, 'utf8'), 0);
  if (staleBytes <= (options.keepStaleBytes ?? KEEP_STALE_SCREEN_BYTES)) return messages;
  return rewriteOldestParts(messages, stale, {
    user: (part) => (part.type === 'text' && isFullScreen(part.text) ? { ...part, text: elideScreen(part.text) } : undefined),
    tool: elideResultScreen,
  });
}

function fullScreenText(part: UserPart | ToolPart): string | undefined {
  if (part.type === 'text') return isFullScreen(part.text) ? part.text : undefined;
  return part.type === 'tool-result' ? toolResultTexts(part.output).find(isFullScreen) : undefined;
}

function elideResultScreen(part: ToolPart): ToolPart | undefined {
  if (part.type !== 'tool-result') return undefined;
  const { output } = part;
  if (output.type === 'text') {
    return isFullScreen(output.value) ? { ...part, output: { ...output, value: elideScreen(output.value) } } : undefined;
  }
  if (output.type !== 'content' || !output.value.some(isScreenItem)) return undefined;
  return {
    ...part,
    output: { ...output, value: output.value.map((item) => (isScreenItem(item) ? { ...item, text: elideScreen(item.text) } : item)) },
  };
}

function isFullScreen(text: string): boolean {
  return FULL_SCREEN_PATTERN.test(text);
}

function isScreenItem(item: ContentItem): item is Extract<ContentItem, { type: 'text' }> {
  return item.type === 'text' && isFullScreen(item.text);
}

function elideScreen(text: string): string {
  const at = text.search(FULL_SCREEN_PATTERN);
  const head = at <= 0 ? (text.split('\n', 1)[0] ?? '') : text.slice(0, at).trimEnd();
  return `${head}\n[earlier screen elided; the newest "Current screen" plus the changes after it describe the screen]`;
}

const SCREENSHOT_PRESERVE_COUNT = 2;

const SCREENSHOT_ELIDE_BATCH = 3;

const SCREENSHOT_ELIDED_NOTICE: TextPart = {
  type: 'text',
  text: '[earlier screenshot elided; the newest screenshots show the current screen]',
};

export interface CompactScreenshotHistoryOptions {
  readonly preserve?: number;
  readonly batch?: number;
}

export function compactScreenshotHistory(
  messages: ModelMessage[],
  options: CompactScreenshotHistoryOptions = {},
): ModelMessage[] {
  const stale = transcriptParts(messages).filter(carriesImage).length - (options.preserve ?? SCREENSHOT_PRESERVE_COUNT);
  if (stale < (options.batch ?? SCREENSHOT_ELIDE_BATCH)) return messages;
  return rewriteOldestParts(messages, stale, {
    user: (part) => (isImage(part) ? SCREENSHOT_ELIDED_NOTICE : undefined),
    tool: (part) => {
      if (!carriesImage(part) || part.type !== 'tool-result' || part.output.type !== 'content') return undefined;
      return { ...part, output: { type: 'content', value: part.output.value.map((item) => (isImage(item) ? SCREENSHOT_ELIDED_NOTICE : item)) } };
    },
  });
}

function carriesImage(part: UserPart | ToolPart): boolean {
  if (part.type === 'tool-result') return part.output.type === 'content' && part.output.value.some(isImage);
  return isImage(part);
}

function isImage(item: { readonly type: string; readonly mediaType?: string }): item is FilePart {
  return item.type === 'file' && (item.mediaType ?? '').startsWith('image/');
}
