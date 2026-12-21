/** What the masks cover: how many elements, and where each one is. */
export interface MaskState {
  readonly count: number;
  /** The masked elements' boxes in the viewport, as one comparable string. */
  readonly boxes: string;
  /** Whether the masks were in place, whole, on top, and over every element: false once their document is gone, or the page took one away. */
  readonly placed: boolean;
}

/**
 * Paints a black box over every element `selector` matches in the document
 * and in each open shadow root, hides the text caret, and stops animations:
 * a finite one jumps to its end, an endless one to its start, so a field an
 * animation moves stays under the box measured for it.
 */
export function placeMasks(selector: string): MaskState {
  const earlier = (globalThis as { e2eRemoveMasks?: () => boolean }).e2eRemoveMasks;
  if (typeof earlier === 'function') earlier();
  const elements: Element[] = [];
  const closed = (globalThis as Record<symbol, WeakMap<Element, ShadowRoot> | undefined>)[Symbol.for('e2e.closedShadowRoots')];
  const caret = new CSSStyleSheet();
  caret.replaceSync([
    '* { caret-color: transparent !important; } :is(*, #e2e#e2e#e2e) { caret-color: transparent !important; }',
    '[data-e2e-mask]::backdrop { display: none !important; } [data-e2e-mask]:is(*, #e2e#e2e#e2e)::backdrop { display: none !important; }',
  ].join(' '));
  const rawShadowRoot: ((this: Element) => ShadowRoot | null) | undefined = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot')?.get;
  const rawRect = Element.prototype.getBoundingClientRect;
  const shadowOf = (el: Element): ShadowRoot | null => (rawShadowRoot !== undefined ? rawShadowRoot.call(el) : el.shadowRoot) ?? closed?.get(el) ?? null;
  const adopted: (Document | ShadowRoot)[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    adopted.push(root);
    elements.push(...root.querySelectorAll(selector));
    for (const element of root.querySelectorAll('*')) {
      const shadow = shadowOf(element);
      if (shadow !== null) visit(shadow);
    }
  };
  visit(document);

  const resume: Animation[] = [];
  const layer = document.createElement('div');
  const undo = (): void => {
    for (const root of adopted) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((sheet) => sheet !== caret);
    layer.remove();
    for (const animation of resume) {
      try {
        animation.play();
      } catch {
      }
    }
  };
  try {
    for (const root of adopted) root.adoptedStyleSheets = [...root.adoptedStyleSheets, caret];
    const animations = new Set<Animation>();
    for (const root of adopted) {
      for (const animation of root.getAnimations()) animations.add(animation);
    }
    for (const animation of animations) {
      if (animation.effect === null || animation.playbackRate === 0 || animation.playState === 'paused') continue;
      const end = animation.effect.getComputedTiming().endTime;
      try {
        if (Number.isFinite(Number(end))) {
          animation.finish();
        } else {
          animation.cancel();
          resume.push(animation);
        }
      } catch {
      }
    }

    const important = (declarations: readonly string[]): string => declarations.map((declaration) => `${declaration} !important;`).join(' ');
    const popover = elements.length > 0 && typeof layer.showPopover === 'function';
    if (popover) {
      layer.popover = 'manual';
      layer.setAttribute('data-e2e-mask', '');
    }
    layer.style.cssText = important([
      'all: initial',
      'display: block',
      'position: fixed',
      'inset: 0',
      'width: 100%',
      'height: 100%',
      'margin: 0',
      'border: 0',
      'padding: 0',
      'background: transparent',
      'overflow: visible',
      'opacity: 1',
      'visibility: visible',
      'z-index: 2147483647',
      'pointer-events: none',
    ]);
    document.documentElement.append(layer);
    let covered = true;
    if (popover) {
      layer.showPopover();
    } else if (elements.length > 0) {
      try {
        covered = document.querySelector('dialog:modal, :fullscreen') === null;
      } catch {
        covered = false;
      }
    }
    const zoom = (layer as { readonly currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const boxes: string[] = [];
    for (const element of elements) {
      const { x, y, width, height } = rawRect.call(element);
      boxes.push([x, y, width, height].map(Math.round).join(','));
      const box = document.createElement('div');
      box.style.cssText = important(['all: initial', 'display: block', 'position: fixed', `left: ${x / zoom}px`, `top: ${y / zoom}px`, `width: ${width / zoom}px`, `height: ${height / zoom}px`, 'background: #000000', 'opacity: 1', 'visibility: visible']);
      layer.append(box);
      const drawn = box.getBoundingClientRect();
      covered &&= drawn.left <= x + 1 && drawn.top <= y + 1 && drawn.right >= x + width - 1 && drawn.bottom >= y + height - 1;
    }
    const painted = layer.outerHTML;
    Reflect.set(globalThis, 'e2eRemoveMasks', (): boolean => {
      const whole = layer.parentNode === document.documentElement && (!popover || layer.matches(':popover-open')) && layer.outerHTML === painted;
      undo();
      Reflect.deleteProperty(globalThis, 'e2eRemoveMasks');
      return whole;
    });
    return { count: elements.length, boxes: boxes.join(';'), placed: covered };
  } catch (cause) {
    undo();
    throw cause;
  }
}

/** Takes the masks away, and says what `selector` matches now: an element that appeared or moved since was not under one. */
export function removeMasks(selector: string): MaskState {
  const remove = (globalThis as { e2eRemoveMasks?: () => boolean }).e2eRemoveMasks;
  const placed = typeof remove === 'function' && remove() === true;
  const boxes: string[] = [];
  const closed = (globalThis as Record<symbol, WeakMap<Element, ShadowRoot> | undefined>)[Symbol.for('e2e.closedShadowRoots')];
  const rawShadowRoot: ((this: Element) => ShadowRoot | null) | undefined = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot')?.get;
  const rawRect = Element.prototype.getBoundingClientRect;
  const shadowOf = (el: Element): ShadowRoot | null => (rawShadowRoot !== undefined ? rawShadowRoot.call(el) : el.shadowRoot) ?? closed?.get(el) ?? null;
  const visit = (root: Document | ShadowRoot): void => {
    for (const element of root.querySelectorAll(selector)) {
      const { x, y, width, height } = rawRect.call(element);
      boxes.push([x, y, width, height].map(Math.round).join(','));
    }
    for (const element of root.querySelectorAll('*')) {
      const shadow = shadowOf(element);
      if (shadow !== null) visit(shadow);
    }
  };
  visit(document);
  return { count: boxes.length, boxes: boxes.join(';'), placed };
}

