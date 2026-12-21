import { describe, expect, it, vi } from 'vitest';
import {
  EngineError,
  LOCATOR_ACTION_KINDS,
  resolveExpression,
  type LocatorAction,
  type LocatorActionKind,
  type LocatorExpression,
  type NodeRef,
  type EngineCall,
} from '@e2e-dev/core/lib/engine/index';
import { createScopedScreen, screenInternals } from '@e2e-dev/core/lib/locator/screen';
import type { StepEvent } from '@e2e-dev/core/lib/run/steps';
import type { ScrollEdge } from '@e2e-dev/core/lib/types';
import { invalid } from '../helpers/invalid.ts';
import { screenOver } from '../helpers/screen-over.ts';
import { snapshot } from '../helpers/snapshot.ts';

const FEED = { ref: { id: 'feed', revision: '' }, role: 'list' as const, name: 'Feed', testId: 'feed' };
const TITLE = { ref: { id: 'title', revision: '' }, role: 'heading' as const, name: 'Inbox' };
const NODES = [TITLE, FEED];

async function feedScreen(options: {
  actions?: readonly LocatorActionKind[];
  perform?: (action: LocatorAction, operation: EngineCall) => Promise<void>;
  relocate?: () => Promise<never>;
  onObserve?: (count: number) => void;
  observeMs?: number;
  timeoutMs?: number;
} = {}) {
  const received: { ref: string; action: LocatorAction }[] = [];
  const revisions: string[] = [];
  const observed = { count: 0 };
  let locates = 0;
  const locate = vi.fn(async (expression: LocatorExpression) => {
    locates += 1;
    if (locates > 1 && options.relocate !== undefined) return options.relocate();
    return resolveExpression(expression, NODES);
  });
  const { screen, steps, engine } = await screenOver({
    locate,
    observe: async () => {
      observed.count += 1;
      options.onObserve?.(observed.count);
      if (options.observeMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.observeMs));
      return snapshot(NODES);
    },
    perform: async (ref: NodeRef, action, operation) => {
      received.push({ ref: ref.id, action });
      revisions.push(ref.revision);
      await options.perform?.(action, operation);
    },
    ...(options.actions === undefined ? {} : { actions: options.actions }),
    timeoutMs: options.timeoutMs ?? 1_000,
  });
  return { screen, steps, received, revisions, locate, observed, engine };
}

describe('scrollTo', () => {
  it('scrolls the screen through the observation root, one step named by the edge', async () => {
    const { screen, steps, received } = await feedScreen();
    await screen.scrollTo('bottom');
    expect(received).toEqual([{ ref: 'root', action: { kind: 'scrollTo', edge: 'bottom' } }]);
    expect(steps.all()).toEqual([expect.objectContaining({ api: 'screen.scrollTo', label: 'bottom', status: 'passed' })]);
  });

  it('observes again and scrolls the new root when the one an earlier observation named went stale', async () => {
    let performs = 0;
    const { screen, steps, received, revisions, observed } = await feedScreen({
      perform: async () => {
        performs += 1;
        if (performs === 2) throw new EngineError('NODE_STALE', 'the page navigated', { retryable: true });
      },
    });
    await screen.scrollTo('bottom');
    await screen.scrollTo('bottom');
    expect(observed.count).toBe(2);
    expect(received.map(({ ref }) => ref)).toEqual(['root', 'root', 'root']);
    expect(revisions[1]).toBe(revisions[0]);
    expect(revisions[2]).not.toBe(revisions[1]);
    expect(steps.all().map(({ status }) => status)).toEqual(['passed', 'passed']);
  });

  it('keeps the remembered root without observing again while it still binds', async () => {
    const { screen, observed } = await feedScreen();
    await screen.scrollTo('bottom');
    await screen.scrollTo('top');
    expect(observed.count).toBe(1);
  });

  it.each([
    ['a stale root the engine says not to retry', new EngineError('NODE_STALE', 'gone for good', { retryable: false })],
    ['a retryable failure that is not a stale root', new EngineError('FRAME_NOT_FOUND', 'the frame went away', { retryable: true })],
  ])('fails %s without observing again', async (_name, failure) => {
    const { screen, observed } = await feedScreen({
      perform: async () => {
        throw failure;
      },
    });
    await expect(screen.scrollTo('bottom')).rejects.toMatchObject({ code: 'LOCATOR_NOT_FOUND' });
    expect(observed.count).toBe(1);
  });

  it('fails as the observation failed when observing again after a stale root fails', async () => {
    const { screen, received, engine } = await feedScreen({
      onObserve: (count) => {
        if (count === 2) throw new EngineError('OPERATION_TIMEOUT', 'reading the page timed out', { retryable: false });
      },
      perform: async () => {
        throw new EngineError('NODE_STALE', 'the page navigated', { retryable: true });
      },
    });
    const events: StepEvent[] = [];
    engine.recordEvent = (event) => events.push(event);
    await expect(screen.scrollTo('bottom')).rejects.toMatchObject({ code: 'ACTION_FAILED', message: 'operation timed out' });
    expect(received.length).toBe(1);
    expect(events).toEqual([expect.objectContaining({ kind: 'engine', name: 'scrollTo', status: 'failed', code: 'ACTION_FAILED' })]);
  });

  it('fails as stale without observing again when the stale root comes back after the timeout', async () => {
    const { screen, received, observed } = await feedScreen({
      timeoutMs: 100,
      perform: async (_action, operation) => {
        await new Promise((resolve) => setTimeout(resolve, operation.timeoutMs + 20));
        throw new EngineError('NODE_STALE', 'the page navigated', { retryable: true });
      },
    });
    await expect(screen.scrollTo('bottom')).rejects.toMatchObject({ code: 'LOCATOR_NOT_FOUND' });
    expect(received.length).toBe(1);
    expect(observed.count).toBe(1);
  });

  it('gives the scroll only what the first observation left of the timeout', async () => {
    let budget = 0;
    const { screen } = await feedScreen({ observeMs: 300, perform: async (_action, operation) => { budget = operation.timeoutMs; } });
    await screen.scrollTo('bottom', { timeout: 1_000 });
    expect(budget).toBeLessThanOrEqual(720);
  });

  it('keeps a first observation that outlasts the timeout as what it is, and scrolls nothing', async () => {
    const { screen, received } = await feedScreen({ observeMs: 300 });
    const failure = await screen.scrollTo('bottom', { timeout: 100 }).catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: 'ACTION_FAILED', message: 'operation timed out before the scrollTo was sent: the screen' });
    expect(received).toEqual([]);
  });

  it('keeps a locate that times out after a stale retry as the locate failure, not the edge not reached', async () => {
    let performs = 0;
    const { screen } = await feedScreen({
      perform: async () => {
        performs += 1;
        if (performs === 1) throw new EngineError('NODE_STALE', 'replaced', { retryable: true });
      },
      relocate: async () => {
        throw new EngineError('OPERATION_TIMEOUT', 'locate timed out', { retryable: false });
      },
    });
    const failure = await screen.getByTestId('feed').scrollTo('bottom').catch((cause: unknown) => cause);
    expect(performs).toBe(1);
    expect((failure as Error).message).not.toMatch(/did not reach the edge/);
  });

  it('gives a first screen swipe only what the observation left of the timeout', async () => {
    let budget = 0;
    const { screen } = await feedScreen({ observeMs: 300, perform: async (_action, operation) => { budget = operation.timeoutMs; } });
    await screen.swipe({ direction: 'down' });
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThanOrEqual(720);
  });

  it('sends no screen swipe once the first observation spent the timeout', async () => {
    const { screen, received } = await feedScreen({ observeMs: 300, timeoutMs: 100 });
    await expect(screen.swipe({ direction: 'down' })).rejects.toBeDefined();
    expect(received).toEqual([]);
  });

  it('scrolls a located node, its step naming the node and the edge', async () => {
    let budget = Infinity;
    const { screen, steps, received } = await feedScreen({ perform: async (_action, operation) => { budget = operation.timeoutMs; } });
    await screen.getByTestId('feed').scrollTo('left', { timeout: 500 });
    expect(budget).toBeLessThanOrEqual(500);
    expect(received).toEqual([{ ref: 'feed', action: { kind: 'scrollTo', edge: 'left' } }]);
    expect(steps.all()).toEqual([
      expect.objectContaining({ api: 'locator.scrollTo', label: 'getByTestId("feed") → left', status: 'passed' }),
    ]);
  });

  it.each(['middle', 'bottomRight', 0, undefined])('refuses the edge %j before any lookup, action, or step', async (edge) => {
    const { screen, steps, received, locate } = await feedScreen();
    for (const call of [() => screen.scrollTo(invalid<ScrollEdge>(edge)), () => screen.getByTestId('feed').scrollTo(invalid<ScrollEdge>(edge))]) {
      await expect(Promise.resolve().then(call)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringMatching(/^scrollTo takes an edge: 'top', 'bottom', 'left', 'right'; got /),
      });
    }
    expect(locate).not.toHaveBeenCalled();
    expect(received).toEqual([]);
    expect(steps.all()).toEqual([]);
  });

  it('refuses an option it does not take on the screen', async () => {
    const { screen, steps } = await feedScreen();
    await expect(Promise.resolve().then(() => screen.scrollTo('top', invalid({ behavior: 'smooth' })))).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      message: expect.stringMatching(/^scrollTo options has no key "behavior"/),
    });
    expect(steps.all()).toEqual([]);
  });

  it('is UNSUPPORTED_CAPABILITY on an engine that does not declare it, before any lookup', async () => {
    const { screen, received, locate } = await feedScreen({ actions: LOCATOR_ACTION_KINDS });
    await expect(screen.scrollTo('bottom')).rejects.toMatchObject({
      code: 'UNSUPPORTED_CAPABILITY',
      message: expect.stringContaining('the "scrollTo" action is not available on this target'),
    });
    await expect(screen.getByTestId('feed').scrollTo('bottom')).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' });
    expect(locate).not.toHaveBeenCalled();
    expect(received).toEqual([]);
  });

  it.each(['OPERATION_TIMEOUT', 'ACTION_MAY_HAVE_COMMITTED'] as const)(
    'says the edge was not reached when the engine reports its cut budget as %s',
    async (code) => {
      const perform = async (_action: LocatorAction, operation: EngineCall): Promise<void> => {
        await new Promise((resolve) => setTimeout(resolve, operation.timeoutMs + 20));
        throw new EngineError(code, 'still moving', { retryable: false });
      };
      const { screen } = await feedScreen({ perform, timeoutMs: 50 });
      await expect(screen.scrollTo('bottom')).rejects.toMatchObject({
        code: 'ACTION_FAILED',
        message: expect.stringMatching(/^scrollTo\('bottom'\) did not reach the edge within \d+ms \(still moving\)$/),
      });
      await expect(screen.getByTestId('feed').scrollTo('top')).rejects.toMatchObject({
        code: 'ACTION_FAILED',
        message: expect.stringMatching(/^scrollTo\('top'\) did not reach the edge within \d+ms \(still moving\): getByTestId\("feed"\)$/),
      });
    },
  );

  it('says the edge was not reached when the engine stops before the deadline, as engines leave themselves a margin', async () => {
    const perform = async (): Promise<void> => {
      throw new EngineError('OPERATION_TIMEOUT', 'the content was still moving after 4 drags when the budget ran out', { retryable: false });
    };
    const { screen } = await feedScreen({ perform });
    await expect(screen.getByTestId('feed').scrollTo('bottom')).rejects.toMatchObject({
      code: 'ACTION_FAILED',
      message: expect.stringMatching(/^scrollTo\('bottom'\) did not reach the edge within 1000ms \(the content was still moving after 4 drags when the budget ran out\): getByTestId\("feed"\)$/),
    });
  });

  it('keeps a locate that timed out before anything was sent as the locate failure', async () => {
    const { screen, received } = await feedScreen({ timeoutMs: 50 });
    const failure = await screen.getByTestId('missing').scrollTo('bottom').catch((cause: unknown) => cause);
    expect(failure).toMatchObject({ code: 'LOCATOR_NOT_FOUND' });
    expect(received).toEqual([]);
  });

  it('is not on a frame scope, whose root is the screen around the frame', async () => {
    const { screen } = await feedScreen();
    const frame = createScopedScreen(screenInternals(screen)!.context, (expression) => expression);
    expect('scrollTo' in frame).toBe(false);
  });

  it('keeps an engine failure that is not the deadline as the engine reported it', async () => {
    const perform = async (): Promise<void> => {
      throw new EngineError('NOT_ACTIONABLE', 'the soft keyboard covers everything there is to scroll', { retryable: false });
    };
    const { screen } = await feedScreen({ perform });
    await expect(screen.scrollTo('bottom')).rejects.toMatchObject({
      code: 'ACTION_FAILED',
      message: 'the soft keyboard covers everything there is to scroll',
    });
  });
});
