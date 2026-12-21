import type { Browser, Page } from 'playwright-core';
import type { SemanticNode } from '@e2e-dev/core/engine';
import { installReaderScripts } from '../../src/document-scripts.ts';
import { captureDocument } from '../../src/observation.ts';
import { Published } from '../helpers/published.ts';

export interface Disagreement {
  readonly oracle: 'chrome' | 'playwright' | 'axe';
  readonly field: string;
  readonly ours: string;
  readonly theirs: string;
  readonly node: string;
}

export interface CrossCheckResult {
  readonly compared: number;
  readonly disagreements: readonly Disagreement[];
}

const STRUCTURAL_ROLES = new Set(['document', 'text', 'generic', 'none', 'presentation']);

const ARIA_ROLE: Readonly<Record<string, string>> = { image: 'img' };

const ENGINE_NAMED_ROLES = new Set(['listitem', 'status', 'alert']);

const CHROME_UNNAMED_ROLES = new Set(['row', 'figure']);

const CHROME_ROLES: Readonly<Record<string, readonly string[]>> = {
  image: ['image'],
  iframe: ['Iframe'],
  textbox: ['textbox', 'Date', 'DateTime', 'InputTime', 'ColorWell'],
};

const CHROME_IGNORES = new Set(['rowgroup']);

const ENGINE_ONLY_ROLES = new Set(['box']);

function isUnnamedSvg(node: SemanticNode, facts: ElementFacts): boolean {
  return facts.svgRoot && node.role === 'image' && (node.name ?? '') === '';
}

const NON_ARIA_ROLES = new Set(['box', 'iframe']);

const INTERACTIVE_CHROME_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'option',
  'slider', 'spinbutton', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem',
]);

const ICON_GLYPHS = /\p{Co}/gu;

function glyphTolerant(name: string): RegExp {
  const words = normalize(name).split(' ').map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  return new RegExp(`^[\\s\\p{Co}]*${words.join('[\\s\\p{Co}]+')}[\\s\\p{Co}]*$`, 'u');
}

const STATES = ['checked', 'disabled', 'expanded', 'selected', 'pressed'] as const;

export const MARKER = 'data-e2e-crosscheck';

function flatten(node: SemanticNode, out: SemanticNode[] = []): SemanticNode[] {
  out.push(node);
  for (const child of node.children ?? []) flatten(child, out);
  return out;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function describe(role: string, name: string): string {
  return `${role} ${JSON.stringify(name)}`;
}

export async function openCheckPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await installReaderScripts(context);
  const start = Date.now();
  await context.clock.install({ time: start });
  await context.clock.pauseAt(start);
  return context.newPage();
}

export async function captureTagged(page: Page): Promise<{
  nodes: SemanticNode[];
  published: Published;
  facts: Map<string, ElementFacts>;
}> {
  let nextId = 1;
  const published = new Published();
  const { tree } = await captureDocument(
    {
      testIdAttribute: 'data-testid', base64Transfer: true,
      site: undefined,
      reserveIds: (count) => {
        const first = nextId;
        nextId += count;
        return first;
      },
      commit: published.commit,
    },
    page,
    { framePath: [], budget: 5000, deadline: Date.now() + 30_000, signal: new AbortController().signal },
  );
  const facts = new Map<string, ElementFacts>();
  for (const id of published.ids()) {
    facts.set(id, await (await published.element(id)).evaluate((el, [attribute, value]) => {
      el.setAttribute(attribute!, value!);
      const root = el.getRootNode();
      const view = el.ownerDocument.defaultView;
      return {
        inChildFrame: view !== null && view !== view.top,
        inClosedShadow: root instanceof ShadowRoot && root.mode === 'closed',
        editingHost: el instanceof HTMLElement && el.isContentEditable,
        svgRoot: el instanceof SVGSVGElement,
      };
    }, [MARKER, id]));
  }
  return { nodes: flatten(tree), published, facts };
}

interface ElementFacts {
  readonly inChildFrame: boolean;
  readonly inClosedShadow: boolean;
  readonly editingHost: boolean;
  readonly svgRoot: boolean;
}

interface AXNode {
  readonly ignored: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly properties?: readonly { readonly name: string; readonly value: { readonly value?: unknown } }[];
  readonly backendDOMNodeId?: number;
}

async function chromeTree(page: Page): Promise<{ byId: Map<string, AXNode>; untagged: AXNode[] }> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('Accessibility.enable');
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const byId = new Map<string, AXNode>();
    const untagged: AXNode[] = [];
    for (const node of nodes as readonly AXNode[]) {
      if (node.backendDOMNodeId === undefined) continue;
      const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
      if (object.objectId === undefined) continue;
      const { result } = await cdp.send('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function () {
          let node = this;
          while (node !== null && !(node instanceof ShadowRoot)) node = node.parentNode;
          if (node !== null && node.host.matches('input, select, textarea, video, audio')) return '';
          return this.nodeType === 1 ? this.getAttribute(${JSON.stringify(MARKER)}) : null;
        }`,
        returnByValue: true,
      });
      if (typeof result.value !== 'string') untagged.push(node);
      else if (result.value !== '') byId.set(result.value, node);
    }
    return { byId, untagged };
  } finally {
    await cdp.detach();
  }
}

function property(node: AXNode, name: string): unknown {
  return node.properties?.find((entry) => entry.name === name)?.value.value;
}

function chromeState(node: AXNode, state: (typeof STATES)[number]): string {
  const value = property(node, state);
  return value === undefined ? 'false' : String(value);
}

function compareWithChrome(node: SemanticNode, ax: AXNode, facts: ElementFacts, into: Disagreement[]): void {
  const role = node.role!;
  const ours = node.name ?? '';
  const label = describe(role, ours);
  const chromeRole = String(ax.role?.value ?? '');
  if (ENGINE_ONLY_ROLES.has(role) || (role === 'textbox' && facts.editingHost)) return;
  if (ax.ignored) {
    if (!CHROME_IGNORES.has(role)) into.push({ oracle: 'chrome', field: 'role', ours: role, theirs: `ignored (${chromeRole})`, node: label });
    return;
  }
  const accepted = CHROME_ROLES[role] ?? [role];
  if (!accepted.includes(chromeRole)) into.push({ oracle: 'chrome', field: 'role', ours: role, theirs: chromeRole, node: label });
  const theirs = normalize(String(ax.name?.value ?? '').replace(ICON_GLYPHS, ' '));
  const cut = ours.length >= 250 && theirs.startsWith(ours.slice(0, 200));
  const unnamedByChrome = theirs === '' && (ENGINE_NAMED_ROLES.has(role) || CHROME_UNNAMED_ROLES.has(role));
  if (normalize(ours) !== theirs && !cut && !unnamedByChrome) into.push({ oracle: 'chrome', field: 'name', ours, theirs, node: label });
  for (const state of STATES) {
    const chrome = chromeState(ax, state);
    const engine = String(node.states?.[state] === true);
    if ((chrome === 'mixed' ? 'false' : chrome) !== engine) into.push({ oracle: 'chrome', field: state, ours: engine, theirs: chrome, node: label });
  }
  const level = property(ax, 'level');
  if (role === 'heading' && level !== undefined && Number(level) !== node.level) {
    into.push({ oracle: 'chrome', field: 'level', ours: String(node.level), theirs: String(level), node: label });
  }
}

async function compareWithPlaywright(page: Page, node: SemanticNode, into: Disagreement[]): Promise<void> {
  const name = node.name ?? '';
  const role = ARIA_ROLE[node.role!] ?? node.role!;
  const label = describe(node.role!, name);
  try {
    const found = await page
      .getByRole(role as Parameters<Page['getByRole']>[0], { name: glyphTolerant(name), includeHidden: node.states?.hidden === true })
      .evaluateAll((elements, [attribute, id]) => elements.some((element) => element.getAttribute(attribute!) === id), [MARKER, node.ref.id]);
    if (!found) into.push({ oracle: 'playwright', field: 'getByRole', ours: 'match', theirs: 'no match', node: label });
  } catch (error) {
    into.push({ oracle: 'playwright', field: 'getByRole', ours: 'match', theirs: `error: ${(error as Error).message.split('\n')[0]}`, node: label });
  }
}

export async function crossCheck(page: Page): Promise<CrossCheckResult> {
  const { nodes, published, facts } = await captureTagged(page);
  try {
    const chrome = await chromeTree(page);
    const disagreements: Disagreement[] = [];
    let compared = 0;
    for (const node of nodes) {
      const fact = facts.get(node.ref.id);
      if (node.role === undefined || STRUCTURAL_ROLES.has(node.role) || fact === undefined || fact.inChildFrame) continue;
      if (isUnnamedSvg(node, fact)) continue;
      compared += 1;
      const ax = chrome.byId.get(node.ref.id);
      if (ax === undefined) disagreements.push({ oracle: 'chrome', field: 'unknown', ours: node.role, theirs: 'no AX node', node: describe(node.role, node.name ?? '') });
      else compareWithChrome(node, ax, fact, disagreements);
      const playwrightReads = !fact.inClosedShadow && !ENGINE_NAMED_ROLES.has(node.role) && !NON_ARIA_ROLES.has(node.role) &&
        !(node.role === 'textbox' && fact.editingHost);
      if (node.name !== undefined && node.name !== '' && playwrightReads) await compareWithPlaywright(page, node, disagreements);
    }
    for (const ax of chrome.untagged) {
      const role = String(ax.role?.value ?? '');
      if (ax.ignored || !INTERACTIVE_CHROME_ROLES.has(role)) continue;
      disagreements.push({ oracle: 'chrome', field: 'missing', ours: 'no node', theirs: role, node: describe(role, normalize(String(ax.name?.value ?? ''))) });
    }
    return { compared, disagreements };
  } finally {
    published.dispose();
  }
}
