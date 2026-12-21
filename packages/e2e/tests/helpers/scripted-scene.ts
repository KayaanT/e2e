import type { LocatorAction, LocatorExpression, SemanticNode } from '@e2e-dev/core/lib/engine/index';
import { obj } from '@e2e-dev/core/lib/internal/objects';
import { engineFailure, parseKey, resolveExpression } from './engine-runtime.ts';

const SCENE_ROOT_ID = 'root';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type StateKey = keyof NonNullable<SemanticNode['states']>;

export interface ScriptedOption {
  readonly label: string;
  readonly value: string;
}

export interface ScriptedNode extends Mutable<Omit<SemanticNode, 'ref' | 'children' | 'states'>> {
  id: string;
  states?: Partial<Record<StateKey, boolean>>;
  children?: ScriptedNode[];
  options?: readonly ScriptedOption[];
  appearsAfterSwipes?: number;
  on?: (action: LocatorAction, node: ScriptedNode) => void;
}

export interface Stage {
  after(ms: number, mutate: () => void): void;
}

export interface Scene {
  readonly location: string;
  dispose(): void;
  open(url: string): void;
  close(): void;
  root(): SemanticNode;
  locate(expression: LocatorExpression): SemanticNode[];
  perform(id: string, action: LocatorAction): void;
  type(text: string, replace: boolean): void;
  press(key: string): void;
}

const TYPABLE_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

export function createScene(build: (stage: Stage) => ScriptedNode[], initialLocation: string): Scene {
  const timers: NodeJS.Timeout[] = [];
  const nodes = build({
    after(ms, mutate) {
      timers.push(setTimeout(mutate, ms));
    },
  });
  let swipes = 0;
  let opened = false;
  let location = initialLocation;

  const present = (node: ScriptedNode): boolean => (node.appearsAfterSwipes ?? 0) <= swipes;

  const allNodes = (): ScriptedNode[] => {
    const out: ScriptedNode[] = [];
    const walk = (level: readonly ScriptedNode[]): void => {
      for (const node of level) {
        if (!present(node)) continue;
        out.push(node);
        walk(node.children ?? []);
      }
    };
    walk(nodes);
    return out;
  };

  const withEmpty = (node: SemanticNode): SemanticNode['states'] =>
    node.states?.secure === true
      ? node.states
      : { ...node.states, empty: node.value === undefined ? (node.text ?? '').trim() === '' : node.value === '' };

  const findById = (id: string): ScriptedNode | undefined => allNodes().find((node) => node.id === id);

  const toSemantic = (node: ScriptedNode, deep: boolean): SemanticNode =>
    obj({
      ref: { id: node.id, revision: '' },
      role: node.role,
      name: node.name,
      text: node.text,
      value: node.states?.secure === true ? undefined : node.value,
      testId: node.testId,
      inputPurpose: node.inputPurpose,
      states: node.states === undefined ? undefined : { ...node.states },
      level: node.level,
      attributes: node.attributes === undefined ? undefined : { ...node.attributes },
      rect: node.rect === undefined ? undefined : { ...node.rect },
      children:
        deep && node.children !== undefined
          ? node.children.filter(present).map((child) => toSemantic(child, true))
          : undefined,
    });

  const root = (): SemanticNode => ({
    ref: { id: SCENE_ROOT_ID, revision: '' },
    role: 'group',
    children: nodes.filter(present).map((node) => toSemantic(node, true)),
  });

  const focus = (target: ScriptedNode): void => {
    for (const node of allNodes()) {
      if (node.states?.focused === true) node.states.focused = false;
    }
    target.states = { ...target.states, focused: true };
  };

  const focused = (): ScriptedNode => {
    const node = allNodes().find((entry) => entry.states?.focused === true);
    if (node === undefined || !TYPABLE_ROLES.has(node.role ?? '')) {
      throw engineFailure('NOT_ACTIONABLE', 'nothing that accepts text has focus');
    }
    return node;
  };

  const applyKey = (node: ScriptedNode, key: string): void => {
    const parsed = parseKey(key);
    if (parsed === undefined || !TYPABLE_ROLES.has(node.role ?? '')) return;
    const value = node.value ?? '';
    if (parsed.key.kind === 'named') {
      if (parsed.key.name === 'Backspace') node.value = value.slice(0, -1);
      return;
    }
    if (parsed.modifiers.length === 0) node.value = value + parsed.key.char;
  };

  const selectOption = (node: ScriptedNode, value: Extract<LocatorAction, { kind: 'selectOption' }>['value']): void => {
    const picked = pickOption(node.options ?? [], value);
    if (picked === undefined) {
      throw engineFailure('NOT_ACTIONABLE', `no option matches ${JSON.stringify(value)} on ${node.id}`);
    }
    node.value = picked.value;
  };

  const apply = (node: ScriptedNode, action: LocatorAction): void => {
    switch (action.kind) {
      case 'fill':
        node.value = action.value;
        return;
      case 'clear':
        node.value = '';
        return;
      case 'check':
        node.states = { ...node.states, checked: true };
        return;
      case 'uncheck':
        node.states = { ...node.states, checked: false };
        return;
      case 'focus':
        focus(node);
        return;
      case 'press':
        applyKey(node, action.key);
        return;
      case 'selectOption':
        selectOption(node, action.value);
        return;
      case 'tap':
      case 'doubleTap':
      case 'secondaryTap':
      case 'longPress':
      case 'hover':
      case 'scrollIntoView':
      case 'scrollTo':
      case 'setInputFiles':
      case 'setInputFilePayloads':
      case 'blur':
      case 'multiTap':
      case 'dragTo':
      case 'swipe':
        return;
    }
  };

  return {
    get location() {
      return location;
    },
    dispose() {
      for (const timer of timers) clearTimeout(timer);
    },
    open(url) {
      opened = true;
      location = url;
    },
    close() {
      opened = false;
    },
    root,
    locate(expression) {
      if (!opened) throw engineFailure('INVALID_STATE', 'no app is open; call app.open() first');
      return resolveExpression(expression, root().children ?? []).map((match) => obj({ ...match, children: undefined, states: withEmpty(match) }));
    },
    perform(id, action) {
      if (id === SCENE_ROOT_ID) {
        if (action.kind === 'swipe') swipes += 1;
        return;
      }
      const node = findById(id);
      if (node === undefined) throw engineFailure('NODE_STALE', `node ${id} is no longer in the tree`, true);
      apply(node, action);
      node.on?.(action, node);
    },
    type(text, replace) {
      const node = focused();
      node.value = replace ? text : `${node.value ?? ''}${text}`;
    },
    press(key) {
      applyKey(focused(), key);
    },
  };
}

function pickOption(
  options: readonly ScriptedOption[],
  value: Extract<LocatorAction, { kind: 'selectOption' }>['value'],
): ScriptedOption | undefined {
  if (typeof value === 'string') {
    return options.find((option) => option.label === value) ?? options.find((option) => option.value === value);
  }
  if (typeof value.label === 'string') return options.find((option) => option.label === value.label);
  if (typeof value.value === 'string') return options.find((option) => option.value === value.value);
  if (typeof value.index === 'number') return options[value.index];
  return undefined;
}
