/**
 * A locator's text, which `toHaveText`, `toContainText`, and `textContent()`
 * read, includes what an open shadow root renders, as Playwright's text
 * matching and `filter({ hasText })` do: light children first, then the root.
 * A closed root stays out of both, and so do a root's style sheet, a light
 * child no slot takes, and an element the root does not display.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineCall, LocatorExpression } from '@e2e-dev/core/engine';
import { web } from '../../src/index.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { testPage, appAt, call, openHandle, startWorker, type OpenedHandle, type AnySurface, type AnyWorker } from '../helpers/harness.ts';

const PAGE = `
  <cart-total data-testid="total"></cart-total>
  <ul><li data-testid="row">Shipping <shipping-cost></shipping-cost></li></ul>
  <card-frame data-testid="card"><span>Slotted</span></card-frame>
  <plain-host data-testid="unslotted"><span>Never shown</span></plain-host>
  <closed-total data-testid="closed"></closed-total>
  <button data-testid="save" style="text-transform: uppercase">Save<br>all <x-icon></x-icon></button>
  <drop-down data-testid="menu"><div>Delete item</div></drop-down>
  <details data-testid="folded"><summary>More</summary><p data-testid="inside">Folded <x-icon></x-icon></p></details>
  <div contenteditable data-testid="editor"><div>A   B</div><x-icon></x-icon></div>
  <details data-testid="bare">Bare <x-icon></x-icon></details>
  <div data-testid="skipped" style="content-visibility: hidden">Skipped <x-icon></x-icon></div>
  <fwd-outer data-testid="forwarded">Forwarded</fwd-outer>
  <up-case data-testid="cased">shout</up-case>
  <veil-box data-testid="veiled">Veiled</veil-box>
  <p data-testid="plain" style="text-transform: capitalize">ab<x-empty></x-empty>cd  ef<br>gh <svg><text>Label</text></svg></p>
  <p data-testid="chart"><svg><text>Shown<tspan style="display: none">Hidden</tspan></text></svg> <shipping-cost></shipping-cost></p>
  <script>
    const attach = (tag, html, mode = 'open') => document.querySelectorAll(tag).forEach((host) => { host.attachShadow({ mode }).innerHTML = html; });
    attach('cart-total', '<style>p { margin: 0 }</style><p>Total: <b>$5.00</b></p><p style="display:none">Hidden</p>');
    attach('shipping-cost', '<b>$4.00</b>');
    attach('card-frame', '<i>Before </i><slot>Fallback</slot><i> after</i>');
    attach('plain-host', '<i>Only shadow</i>');
    attach('closed-total', '<p>Closed total</p>', 'closed');
    attach('x-icon', '<svg width="8" height="8"></svg><b>*</b>');
    attach('x-empty', '<svg width="8" height="8"></svg>');
    attach('drop-down', '<b>Menu</b><div style="display:none"><slot></slot></div>');
    attach('fwd-outer', '<div style="display:none"><fwd-inner><slot></slot></fwd-inner></div>');
    document.querySelector('fwd-outer').shadowRoot.querySelector('fwd-inner').attachShadow({ mode: 'open' }).innerHTML = '<slot></slot>';
    attach('up-case', '<b style="text-transform: uppercase"><slot></slot></b>');
    attach('veil-box', '<span style="visibility: hidden"><slot></slot></span>');
  </script>
`;

function operation(): EngineCall {
  return call({ timeoutMs: 30_000 });
}

function byTestId(value: string, hasText?: string): LocatorExpression {
  const source: LocatorExpression = { kind: 'query', query: { kind: 'testId', value: { kind: 'string', value, exact: true } } };
  return hasText === undefined ? source : { kind: 'filter', source, hasText: { kind: 'string', value: hasText, exact: false } };
}

describe('text an open shadow root renders', () => {
  let app: FixtureApp;
  const engine = web();
  let worker: AnyWorker | undefined;
  let opened: OpenedHandle | undefined;
  let handle: AnySurface;
  const op = operation();
  const texts = (expression: LocatorExpression) =>
    handle.locate(expression, op).then((nodes) => nodes.map((node) => (node.text ?? '').replace(/\s+/g, ' ').trim()));

  beforeAll(async () => {
    app = await startFixtureApp();
    ({ worker } = await startWorker(engine, { app: appAt(undefined, { site: new URL(app.url).hostname }) }));
    opened = await openHandle(worker);
    handle = opened.handle;
    await handle.navigate({ url: `${app.url}/login` }, op);
    await (await testPage(handle)).setContent(PAGE);
  });

  afterAll(async () => {
    await opened?.close();
    await worker?.dispose({ signal: AbortSignal.timeout(30_000) });
    await app.close();
  });

  it('reads a host and an element around one with the root in place, and only what the root renders', async () => {
    expect(await texts(byTestId('total'))).toEqual(['Total: $5.00']);
    expect(await texts(byTestId('row'))).toEqual(['Shipping $4.00']);
    expect(await texts(byTestId('card'))).toEqual(['SlottedBefore after']);
    expect(await texts(byTestId('unslotted'))).toEqual(['Only shadow']);
  });

  it('keeps reading an element around a host as innerText does: its case, its line breaks, and no slot the root hides', async () => {
    expect(await texts(byTestId('save'))).toEqual(['SAVE ALL *']);
    expect(await texts(byTestId('menu'))).toEqual(['Menu']);
  });

  it('leaves out what innerText leaves out around a host: a folded details body, skipped content, and text a slot hides or restyles', async () => {
    expect(await texts(byTestId('folded'))).toEqual(['More']);
    expect(await texts(byTestId('inside'))).toEqual(['']);
    expect(await texts(byTestId('bare'))).toEqual(['']);
    expect(await texts(byTestId('skipped'))).toEqual(['']);
    expect(await texts(byTestId('forwarded'))).toEqual(['']);
    expect(await texts(byTestId('cased'))).toEqual(['SHOUT']);
    expect(await texts(byTestId('veiled'))).toEqual(['']);
    expect(await texts(byTestId('chart'))).toEqual(['Shown $4.00']);
  });

  it('returns innerText unchanged when the open root under an element renders no text', async () => {
    const innerText = await (await testPage(handle)).evaluate(() => document.querySelector<HTMLElement>('[data-testid="plain"]')?.innerText);
    expect((await handle.locate(byTestId('plain'), op)).map((node) => node.text)).toEqual([innerText]);
  });

  it('keeps an editor\'s value as innerText reads it, spaces collapsed and no line added around a block', async () => {
    expect((await handle.locate(byTestId('editor'), op)).map((node) => node.value)).toEqual(['A B']);
  });

  it('agrees with filter({ hasText }) on an open root and on a closed one', async () => {
    expect(await texts(byTestId('total', '$5.00'))).toEqual(['Total: $5.00']);
    expect(await texts(byTestId('closed'))).toEqual(['']);
    expect(await texts(byTestId('closed', 'Closed total'))).toEqual([]);
  });
});
