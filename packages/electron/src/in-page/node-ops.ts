export type Readiness = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export interface WantedOption {
  readonly label?: string;
  readonly value?: string;
  readonly index?: number;
}

export interface NodeOps {
  checkConnected(): Readiness;
  checkEnabled(enabled: boolean): Readiness;
  hitTest(x: number, y: number): Readiness;
  checkStable(): Promise<Readiness>;
  scrollIntoView(): void;
  labelPoint(scroll: boolean): { readonly x: number; readonly y: number } | null;
  focus(): 'held' | 'moved' | 'none' | 'closed';
  blur(): void;
  checkEditable(): Readiness;
  setValue(value: string): Readiness | null;
  selectContents(): 'selected' | 'empty' | 'moved';
  followLabel(): Element | null;
  checkControlEnabled(): Readiness;
  readChecked(): boolean | null;
  readCheckedAsLeft(): boolean | null;
  watchChecked(binding: string, watches: string, id: string, want: boolean, ms: number): boolean;
  checkSelect(wanted: WantedOption): Readiness;
  selectOption(wanted: WantedOption): Readiness;
  checkFileInput(): Readiness;
  takesFiles(count: number): Readiness;
  takesDirectory(): boolean;
  clearFiles(inDocument: boolean): void;
  setFiles(files: readonly { readonly name: string; readonly mimeType: string; readonly base64: string }[], inDocument: boolean): void;
  isNativeRadio(): boolean;
  isFileInput(): boolean;
  takesText(): boolean;
}

export function nodeOp<K extends keyof NodeOps>(node: Node, name: K, args: Parameters<NodeOps[K]>): ReturnType<NodeOps[K]> {
  const owner = node instanceof Element ? node : node.parentElement;
  const TEXT_INPUT_TYPES = new Set(['', 'text', 'password', 'email', 'search', 'tel', 'url', 'number']);
  const SET_VALUE_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range']);
  const CHECKED_ROLES = new Set(['checkbox', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'switch', 'treeitem']);
  const TYPEAHEAD_ROLES = new Set(['listbox', 'option', 'tree', 'treeitem', 'menu', 'menubar', 'menuitem', 'combobox', 'grid', 'gridcell', 'radiogroup', 'tablist', 'tab']);
  const TYPED_PICKER_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week']);
  const INTERACTIVE = 'a,button,input,select,textarea,summary,[contenteditable],[role="button"],[role="link"]';
  const FOLLOW_LABEL_STOPS = 'a, input, textarea, button, select, [role=link], [role=button], [role=checkbox], [role=switch], [role=radio]';
  const live = (): Element => {
    if (owner?.isConnected !== true) throw new Error('Node is detached: it is no longer in the document');
    return owner;
  };
  const drawnBox = (element: Element): DOMRect => {
    if (getComputedStyle(element).display !== 'contents') return element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect();
  };
  const drawingLabel = (element: Element): HTMLLabelElement | null => {
    if (!(element instanceof HTMLInputElement) || (element.type !== 'checkbox' && element.type !== 'radio')) return null;
    const own = element.getBoundingClientRect();
    if (own.width > 0 && own.height > 0) return null;
    for (const label of element.labels ?? []) {
      if (!label.checkVisibility({ visibilityProperty: true })) continue;
      const box = label.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) return label;
    }
    return null;
  };
  const labelled = (): Element => {
    const element = live();
    if (element.matches(FOLLOW_LABEL_STOPS) || (element instanceof HTMLElement && element.isContentEditable)) return element;
    return element.closest('label')?.control ?? element;
  };
  const editingHost = (target: Element): Element => {
    let host = target;
    if (target instanceof HTMLElement && target.isContentEditable) while (host.parentElement?.isContentEditable === true) host = host.parentElement;
    return host;
  };
  const stillThere = (element: Element): void => {
    if (!element.isConnected) throw new Error('Node is detached: it is no longer in the document');
  };
  const fileInput = (inDocument: boolean): HTMLInputElement => {
    if (inDocument) live();
    if (owner instanceof HTMLInputElement && owner.type === 'file') return owner;
    if (owner === null) throw new Error('the input no longer takes files: it is no element');
    const description = owner instanceof HTMLInputElement ? `a ${owner.type} input` : `a <${owner.tagName.toLowerCase()}>`;
    throw new Error(`the input no longer takes files: it is ${description}`);
  };
  const typeOf = (target: Element): string => (target instanceof HTMLInputElement ? target.type : (target.getAttribute('type') ?? '').toLowerCase());
  const above = (target: Element, selector: string): Element | null => {
    for (let at: Element | null = target; at !== null; at = at.assignedSlot ?? at.parentElement ?? (at.getRootNode() as ShadowRoot).host ?? null) {
      if (at.matches(selector)) return at;
    }
    return null;
  };
  const isDisabled = (target: Element): boolean => {
    const control = target.closest('button, input, select, textarea, option, optgroup');
    if (control?.matches(':disabled') === true) return true;
    return above(target, '[aria-disabled]')?.getAttribute('aria-disabled')?.toLowerCase() === 'true';
  };
  const isInert = (target: Element): boolean => {
    for (let at: Element | null = target; at !== null; ) {
      if (at.hasAttribute('inert')) return true;
      if (at.matches('dialog:modal')) return false;
      const root = at.getRootNode();
      at = at.assignedSlot ?? at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return false;
  };
  const holdsFocus = (target: Element): boolean => {
    const root = target.getRootNode();
    return (root instanceof Document || root instanceof ShadowRoot) && root.activeElement === target;
  };
  const optionIndex = (options: readonly HTMLOptionElement[], wanted: WantedOption): number => {
    if (wanted.index !== undefined) return wanted.index >= 0 && wanted.index < options.length ? wanted.index : -1;
    if (wanted.value !== undefined) return options.findIndex((option) => option.value === wanted.value);
    const byLabel = options.findIndex((option) => option.label === wanted.label);
    if (byLabel >= 0) return byLabel;
    return options.findIndex((option) => !option.hasAttribute('label') && option.text.trim() === wanted.label);
  };

  const findOption = (select: HTMLSelectElement, wanted: WantedOption): { readonly index: number } | Readiness => {
    const options = [...select.options];
    const index = optionIndex(options, wanted);
    const option = options[index];
    if (option === undefined) {
      const byValue = wanted.label !== undefined && options.some((each) => each.value === wanted.label) ? `; an option has the value ${JSON.stringify(wanted.label)}: pass { value: ${JSON.stringify(wanted.label)} }` : '';
      return { ok: false, reason: `no option matches ${JSON.stringify(wanted)}; the options are ${options.map((each) => JSON.stringify(each.label)).join(', ')}${byValue}` };
    }
    if (option.matches(':disabled')) return { ok: false, reason: `option ${JSON.stringify(option.label)} is disabled` };
    return { index };
  };
  const fire = (target: Element): void => {
    target.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const ops: NodeOps = {
    checkConnected() {
      live();
      return { ok: true };
    },
    checkEnabled(enabled) {
      const element = live();
      if (enabled && isDisabled(element)) return { ok: false, reason: 'it is disabled' };
      if (isInert(element)) return { ok: false, reason: 'it is inert (a modal or the app blocks it)' };
      if (getComputedStyle(element).visibility !== 'visible') return { ok: false, reason: 'it is not visible' };
      return { ok: true };
    },
    hitTest(x, y) {
      const element = live();
      const root = element.getRootNode();
      const hit = (root instanceof ShadowRoot ? root : document).elementFromPoint(x, y);
      if (hit === null) return { ok: false, reason: 'its centre is outside the window' };
      let at: Node | null = hit;
      while (at !== null) {
        if (at === element) return { ok: true };
        if (at instanceof Element && at.assignedSlot !== null) at = at.assignedSlot;
        else at = at.parentNode ?? (at instanceof ShadowRoot ? at.host : null);
      }
      const label = hit.closest('label');
      if (label !== null && label.control === element && !label.contains(hit.closest(INTERACTIVE))) return { ok: true };
      return { ok: false, reason: `another element (${hit.tagName.toLowerCase()}${hit.id === '' ? '' : `#${hit.id}`}) would receive the click` };
    },
    async checkStable() {
      const target = live();
      const element = drawingLabel(target) ?? target;
      const box = (): string => {
        const { x, y, width, height } = drawnBox(element);
        return `${x} ${y} ${width} ${height}`;
      };
      const frame = (): Promise<string> =>
        new Promise((resolve) => (document.visibilityState === 'hidden' ? setTimeout(() => resolve(box()), 16) : requestAnimationFrame(() => resolve(box()))));
      const before = await frame();
      return (await frame()) === before ? { ok: true } : { ok: false, reason: 'it is not stable (it is still moving)' };
    },
    labelPoint(scroll) {
      const label = drawingLabel(live());
      if (label === null) return null;
      if (scroll) label.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = label.getBoundingClientRect();
      return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
    },
    scrollIntoView() {
      live().scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    },
    focus() {
      const target = live();
      let took = false;
      const onFocus = (): void => {
        took = true;
      };
      target.addEventListener('focus', onFocus, { once: true });
      if (target instanceof HTMLElement || target instanceof SVGElement) target.focus();
      target.removeEventListener('focus', onFocus);
      if (window.closed) return 'closed';
      if (holdsFocus(target)) return 'held';
      const root = target.getRootNode();
      const active = root instanceof Document || root instanceof ShadowRoot ? root.activeElement : null;
      if (took && active !== null && target.contains(active)) return 'held';
      return took ? 'moved' : 'none';
    },
    blur() {
      const target = live();
      if (target instanceof HTMLElement || target instanceof SVGElement) target.blur();
    },
    checkEditable() {
      const element = live();
      const type = typeOf(element);
      const field = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && (TEXT_INPUT_TYPES.has(type) || SET_VALUE_TYPES.has(type))) ? element : undefined;
      if (field === undefined && !(element instanceof HTMLElement && element.isContentEditable)) return { ok: false, reason: 'it is not a text field' };
      if (isDisabled(element)) return { ok: false, reason: 'it is disabled' };
      if (isInert(element)) return { ok: false, reason: 'it is inert (a modal or the app blocks it)' };
      const readOnly = (at: Element): boolean => at.getAttribute('aria-readonly')?.toLowerCase() === 'true';
      if (field?.readOnly === true || (field === undefined && (readOnly(element) || readOnly(editingHost(element))))) return { ok: false, reason: 'it is read-only' };
      if (!element.checkVisibility({ visibilityProperty: true })) return { ok: false, reason: 'it is not visible' };
      return { ok: true };
    },
    setValue(value) {
      const element = live();
      if (!(element instanceof HTMLInputElement)) return null;
      const type = typeOf(element);
      const refused: Readiness = { ok: false, reason: `the ${type} input does not take ${JSON.stringify(value)}` };
      if (type === 'number' && value.trim() !== '' && Number.isNaN(Number(value))) return refused;
      if (!SET_VALUE_TYPES.has(type)) return null;
      const set = type === 'color' ? value.trim().toLowerCase() : value.trim();
      if (type === 'range') {
        if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(set) || !Number.isFinite(Number(set))) return refused;
      } else {
        const probe = element.ownerDocument.createElement('input');
        probe.type = type;
        probe.value = set;
        if (probe.value !== set) return refused;
      }
      element.focus();
      stillThere(element);
      element.value = set;
      fire(element);
      return { ok: true };
    },
    selectContents() {
      const target = live();
      const host = editingHost(target);
      if (host instanceof HTMLElement) host.focus();
      stillThere(target);
      if (!holdsFocus(host)) return 'moved';
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        target.select();
        return 'selected';
      }
      const range = target.ownerDocument.createRange();
      range.selectNodeContents(target);
      const selection = target.ownerDocument.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (target.textContent === '' && target.firstElementChild === null) return 'empty';
      return selection?.isCollapsed === false ? 'selected' : 'empty';
    },
    followLabel() {
      const control = labelled();
      return control === owner ? null : control;
    },
    checkControlEnabled() {
      return isDisabled(live()) ? { ok: false, reason: 'the control its label names is disabled' } : { ok: true };
    },
    readChecked() {
      const target = live();
      if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) return target.checked;
      if (!CHECKED_ROLES.has(target.getAttribute('role')?.trim().split(/\s+/)[0]?.toLowerCase() ?? '')) return null;
      const aria = target.getAttribute('aria-checked')?.toLowerCase();
      if (aria === 'true') return true;
      return aria === 'false' || aria === 'mixed' ? false : null;
    },
    readCheckedAsLeft() {
      return owner instanceof HTMLInputElement && (owner.type === 'checkbox' || owner.type === 'radio') ? owner.checked : null;
    },
    watchChecked(binding, watches, id, want, ms) {
      const target = live();
      if (!(target instanceof HTMLInputElement) || (target.type !== 'checkbox' && target.type !== 'radio')) return false;
      const report: unknown = Reflect.get(globalThis, binding);
      if (typeof report !== 'function') throw new Error(`this world has no ${binding} binding to report through`);
      const registry = Symbol.for(watches);
      const stops = (globalThis as Record<symbol, Map<string, () => void> | undefined>)[registry] ?? new Map<string, () => void>();
      Reflect.set(globalThis, registry, stops);
      const root = target.getRootNode();
      const last = root instanceof Document ? (root.defaultView ?? root) : root;
      let landedOpen = false;
      const clicked = (event: Event): void => {
        landedOpen = event.isTrusted && !window.closed;
      };
      const changed = (event: Event): void => {
        if (!landedOpen || !event.isTrusted || event.target !== target || target.checked !== want) return;
        Reflect.apply(report, undefined, [id]);
        stop();
      };
      const arriving = (event: Event): void => {
        if (!event.isTrusted || event.target !== target) return;
        last.removeEventListener('change', changed);
        last.addEventListener('change', changed);
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = (): void => {
        clearTimeout(timer);
        stops.delete(id);
        target.removeEventListener('click', clicked, true);
        last.removeEventListener('change', arriving, true);
        last.removeEventListener('change', changed);
      };
      target.addEventListener('click', clicked, true);
      last.addEventListener('change', arriving, true);
      stops.set(id, stop);
      timer = setTimeout(stop, Math.min(Math.max(1, ms), 2 ** 31 - 1));
      return true;
    },
    checkSelect(wanted) {
      const element = live();
      if (!(element instanceof HTMLSelectElement)) return { ok: false, reason: 'it is not a <select>' };
      if (isDisabled(element)) return { ok: false, reason: 'it is disabled' };
      if (isInert(element)) return { ok: false, reason: 'it is inert (a modal or the app blocks it)' };
      if (!element.checkVisibility({ visibilityProperty: true })) return { ok: false, reason: 'it is not visible' };
      const found = findOption(element, wanted);
      return 'index' in found ? { ok: true } : found;
    },
    selectOption(wanted) {
      const element = live();
      if (!(element instanceof HTMLSelectElement)) return { ok: false, reason: 'it is not a <select>' };
      element.focus();
      live();
      const found = findOption(element, wanted);
      if (!('index' in found)) return found;
      element.selectedIndex = found.index;
      fire(element);
      return { ok: true };
    },
    checkFileInput() {
      const element = live();
      if (!(element instanceof HTMLInputElement) || element.type !== 'file') return { ok: false, reason: 'it is not a file input' };
      if (isDisabled(element)) return { ok: false, reason: 'it is disabled' };
      if (isInert(element)) return { ok: false, reason: 'it is inert (a modal or the app blocks it)' };
      return { ok: true };
    },
    takesFiles(count) {
      const input = live();
      if (count > 1 && input instanceof HTMLInputElement && !input.multiple) return { ok: false, reason: `the file input takes one file, not ${count}: it has no multiple attribute` };
      return { ok: true };
    },
    takesDirectory() {
      return owner instanceof HTMLInputElement && owner.webkitdirectory;
    },
    clearFiles(inDocument) {
      const input = fileInput(inDocument);
      if (input.files === null || input.files.length === 0) return;
      input.value = '';
      fire(input);
    },
    setFiles(files, inDocument) {
      const input = fileInput(inDocument);
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(new File([Uint8Array.from(atob(file.base64), (character) => character.charCodeAt(0))], file.name, { type: file.mimeType }));
      input.files = transfer.files;
      fire(input);
    },
    isNativeRadio() {
      const target = live();
      return target instanceof HTMLInputElement && target.type === 'radio';
    },
    isFileInput() {
      const target = live();
      return target instanceof HTMLInputElement && target.type === 'file';
    },
    takesText() {
      const active = live();
      if (active.tagName === 'IFRAME' || active.tagName === 'WEBVIEW') return true;
      if (active instanceof HTMLElement && active.isContentEditable) return true;
      if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
      if (TYPEAHEAD_ROLES.has(active.getAttribute('role') ?? '')) return true;
      if (active instanceof HTMLInputElement) return (TEXT_INPUT_TYPES.has(typeOf(active)) || TYPED_PICKER_TYPES.has(typeOf(active))) && !active.readOnly && !active.disabled;
      if (active === active.ownerDocument.body || active === active.ownerDocument.documentElement) return false;
      return !(active instanceof HTMLSelectElement || active instanceof HTMLButtonElement || active instanceof HTMLAnchorElement || active instanceof SVGAElement);
    },
  };
  const run = ops[name] as (...values: Parameters<NodeOps[K]>) => ReturnType<NodeOps[K]>;
  return run.apply(ops, args);
}

export function activeUnder(root: Node): Element | null {
  let active = root instanceof Document || root instanceof ShadowRoot ? root.activeElement : null;
  while (active?.shadowRoot?.activeElement != null) active = active.shadowRoot.activeElement;
  return active;
}

export function queryAll(selector: string): Element[] {
  const closed = (globalThis as Record<symbol, WeakMap<Element, ShadowRoot> | undefined>)[Symbol.for('e2e.closedShadowRoots')];
  const found: Element[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    found.push(...root.querySelectorAll(selector));
    for (const element of root.querySelectorAll('*')) {
      const shadow = element.shadowRoot ?? closed?.get(element) ?? null;
      if (shadow !== null) visit(shadow);
    }
  };
  visit(document);
  return found;
}

export function nextFrame(): Promise<void> {
  if (document.visibilityState === 'hidden') return Promise.resolve();
  return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

export function viewportSize(): { readonly width: number; readonly height: number } {
  return { width: innerWidth, height: innerHeight };
}

export function scrollTarget(
  direction: 'up' | 'down' | 'left' | 'right',
  anchor: { readonly x: number; readonly y: number },
  start: { readonly x: number; readonly y: number } | { readonly share: number; readonly slop: number } | null,
  pageOnly = false,
  allowBlocked = false,
): { extent: number; start: { x: number; y: number } | null; hasContainer: boolean; inFrame: boolean; blocked: boolean } {
  const vertical = direction === 'up' || direction === 'down';
  const axis = vertical ? 'overflowY' : 'overflowX';
  const contained = (style: CSSStyleDeclaration): boolean => style.contain !== 'none' || style.containerType.split(' ').some((type) => type !== 'normal' && type !== 'scroll-state');
  const rootStyle = getComputedStyle(document.documentElement);
  const bodyScrollsViewport = document.body !== null && rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible' && !contained(rootStyle) && !contained(getComputedStyle(document.body));
  const parentOf = (element: Element): Element | null => {
    if (element.assignedSlot !== null) return element.assignedSlot;
    if (element.parentElement !== null) return element.parentElement;
    const parent = element.getRootNode();
    return parent instanceof ShadowRoot ? parent.host : null;
  };
  const hitAt = (x: number, y: number): Element | null => {
    let node = document.elementFromPoint(x, y);
    while (node?.shadowRoot != null) {
      const inner = node.shadowRoot.elementFromPoint(x, y);
      if (inner === null || inner === node) break;
      node = inner;
    }
    return node;
  };
  const blocksPan = (touchAction: string): boolean => {
    if (touchAction === '') return false;
    const tokens = touchAction.split(/\s+/);
    if (tokens.includes('none')) return true;
    if (tokens.includes('auto') || tokens.includes('manipulation')) return false;
    return !tokens.includes(vertical ? 'pan-y' : 'pan-x') && !tokens.includes(`pan-${direction}`);
  };
  const targetAt = (x: number, y: number): { readonly container: Element | null; readonly blocked: boolean; readonly frame: Element | null } => {
    let node = hitAt(x, y);
    const frame = node?.tagName === 'IFRAME' || node?.tagName === 'FRAME' ? node : null;
    let blocked = false;
    while (node !== null && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (blocksPan(style.touchAction)) blocked = true;
      const clientExtent = vertical ? node.clientHeight : node.clientWidth;
      const scrollSize = vertical ? node.scrollHeight : node.scrollWidth;
      const scrolls = !(node === document.body && bodyScrollsViewport) && /auto|scroll|overlay/.test(style[axis]);
      if (scrollSize > clientExtent && scrolls && clientExtent > 0) {
        const offset = Math.abs(vertical ? node.scrollTop : node.scrollLeft);
        const towardEnd = (direction === 'down' || direction === 'right') !== (!vertical && style.direction === 'rtl');
        const room = towardEnd ? scrollSize - clientExtent - offset : offset;
        if (room > 1 || style[vertical ? 'overscrollBehaviorY' : 'overscrollBehaviorX'] !== 'auto') return { container: node, blocked, frame };
      }
      node = parentOf(node);
    }
    if (blocksPan(rootStyle.touchAction)) blocked = true;
    return { container: null, blocked, frame };
  };

  const expected = pageOnly ? { container: null, blocked: allowBlocked, frame: null } : targetAt(anchor.x, anchor.y);
  const hasContainer = expected.container !== null;
  const inFrame = expected.frame !== null;
  const { blocked } = expected;
  let extent = vertical ? innerHeight : innerWidth;
  let box: { x: number; y: number; width: number; height: number } | undefined;
  if (expected.container !== null) {
    const rect = expected.container.getBoundingClientRect();
    const x = Math.max(0, rect.left);
    const y = Math.max(0, rect.top);
    extent = vertical ? expected.container.clientHeight : expected.container.clientWidth;
    box = { x, y, width: Math.min(innerWidth, rect.right) - x, height: Math.min(innerHeight, rect.bottom) - y };
  }
  if (start === null) return { extent, start: { x: anchor.x, y: anchor.y }, hasContainer, inFrame, blocked };

  let candidate: { readonly x: number; readonly y: number };
  if ('share' in start) {
    const travel = Math.max(1, Math.round(extent * start.share)) + start.slop;
    const sign = direction === 'down' || direction === 'right' ? -1 : 1;
    const [dx, dy] = vertical ? [0, sign] : [sign, 0];
    const area = box ?? { x: 0, y: 0, width: innerWidth, height: innerHeight };
    const inside = (value: number, from: number, size: number): number => Math.min(from + size - 1, Math.max(from + 1, value));
    candidate = {
      x: Math.round(inside(area.x + area.width / 2 - (dx * travel) / 2, area.x, area.width)),
      y: Math.round(inside(area.y + area.height / 2 - (dy * travel) / 2, area.y, area.height)),
    };
  } else {
    candidate = start;
  }
  const matches = (x: number, y: number): boolean => {
    const found = targetAt(x, y);
    return found.container === expected.container && found.frame === expected.frame && (!found.blocked || expected.blocked);
  };
  let best: { x: number; y: number } | null = { x: candidate.x, y: candidate.y };
  if (!matches(candidate.x, candidate.y)) {
    if (pageOnly && !matches(anchor.x, anchor.y)) return { extent, start: null, hasContainer, inFrame, blocked };
    best = { x: anchor.x, y: anchor.y };
    let low = 0;
    let high = 1;
    for (let step = 0; step < 8; step += 1) {
      const mid = (low + high) / 2;
      const x = Math.round(anchor.x + (candidate.x - anchor.x) * mid);
      const y = Math.round(anchor.y + (candidate.y - anchor.y) * mid);
      if (matches(x, y)) {
        best = { x, y };
        low = mid;
      } else {
        high = mid;
      }
    }
  }
  return { extent, start: best, hasContainer, inFrame, blocked };
}

export function pixelRatio(): number {
  return devicePixelRatio;
}
