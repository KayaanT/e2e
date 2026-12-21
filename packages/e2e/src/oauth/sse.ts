export function parseSse(text: string): string[] {
  const events: string[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length > 0) events.push(data.join('\n'));
  }
  return events;
}

export async function foldResponsesStream(response: Response): Promise<Response> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || contentType.includes('application/json')) return response;
  const text = await response.clone().text();
  const events = parseSse(text);
  if (events.length === 0) return response;
  await response.body?.cancel();
  let failure: unknown;
  const items = new Map<number, unknown>();
  for (const data of events) {
    if (data === '[DONE]') continue;
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      continue;
    }
    if (typeof payload !== 'object' || payload === null) continue;
    const record = payload as Record<string, unknown>;
    if (record['type'] === 'response.output_item.done' && typeof record['output_index'] === 'number') {
      items.set(record['output_index'], record['item']);
    }
    if (record['type'] === 'response.completed' || record['type'] === 'response.incomplete') {
      return json(200, withOutput(record['response'], items));
    }
    if (record['type'] === 'response.failed') {
      const inner = record['response'] as Record<string, unknown> | undefined;
      failure = inner?.['error'] ?? { message: 'the response failed' };
    } else if (record['type'] === 'error') {
      failure = { message: record['message'] ?? 'the response failed', code: record['code'] };
    }
  }
  if (failure !== undefined) return json(400, { error: failure });
  return json(502, { error: { message: 'the stream ended without a completed response' } });
}

function withOutput(response: unknown, items: ReadonlyMap<number, unknown>): unknown {
  if (typeof response !== 'object' || response === null || items.size === 0) return response;
  const record = response as Record<string, unknown>;
  if (Array.isArray(record['output']) && record['output'].length > 0) return response;
  const output = [...items.entries()].toSorted(([a], [b]) => a - b).map(([, item]) => item);
  return { ...record, output };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
