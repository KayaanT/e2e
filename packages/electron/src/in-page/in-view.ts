type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export function inView(node: Node, chromiumMajor?: number, contentsBox = false): { readonly box: Rect; readonly shown: Rect | null } {
  const owner = node instanceof Element ? node : node.parentElement;
  if (owner?.isConnected !== true) throw new Error('Node is detached: it is no longer in the document');

  const contents = contentsBox && getComputedStyle(owner).display === 'contents';
  const drawnRect = (): DOMRect => {
    if (!contents) return owner.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(owner);
    return range.getBoundingClientRect();
  };
  const drawnBox = drawnRect();

  const box = { x: drawnBox.x, y: drawnBox.y, width: drawnBox.width, height: drawnBox.height };
  if (box.width <= 0 || box.height <= 0) return { box, shown: null };
  if (!contents && !Element.prototype.checkVisibility.call(owner)) return { box, shown: null };

  let { left, top, right, bottom } = drawnBox;
  const same = (one: number, other: number): boolean => Math.abs(one - other) <= 4 * 2 ** -24 * Math.max(1, Math.abs(one), Math.abs(other));
  let [clippedX, clippedY] = [false, false];
  const clip = (by: { left: number; top: number; right: number; bottom: number }, x: boolean, y: boolean): void => {
    const [fromLeft, fromTop, fromRight, fromBottom] = [left, top, right, bottom];
    if (x) [left, right] = [same(by.left, left) ? left : Math.max(left, by.left), same(by.right, right) ? right : Math.min(right, by.right)];
    if (y) [top, bottom] = [same(by.top, top) ? top : Math.max(top, by.top), same(by.bottom, bottom) ? bottom : Math.min(bottom, by.bottom)];
    clippedX ||= left !== fromLeft || right !== fromRight;
    clippedY ||= top !== fromTop || bottom !== fromBottom;
  };
  const set = (value: unknown): value is string => typeof value === 'string' && value !== '' && value !== 'none';
  const hasSizeContainer = (style: CSSStyleDeclaration): boolean =>
    (style.containerType ?? 'normal').split(' ').some((type) => type === 'size' || type === 'inline-size');
  const hasContentVisibility = (style: CSSStyleDeclaration): boolean =>
    style.contentVisibility === 'auto' || style.contentVisibility === 'hidden';
  const hasPaintContainment = (style: CSSStyleDeclaration): boolean =>
    style.contain.split(' ').some((token) => token === 'paint' || token === 'strict' || token === 'content') || hasContentVisibility(style);
  const contained = (style: CSSStyleDeclaration): boolean =>
    style.contain !== 'none' || hasSizeContainer(style) || hasContentVisibility(style);
  const TABLE_PARTS = new Set(['table-row', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-column', 'table-column-group']);
  const transformable = (element: Element, style: CSSStyleDeclaration): boolean =>
    style.display !== 'contents' && (style.display !== 'inline' || element instanceof SVGElement);
  const containable = (element: Element, style: CSSStyleDeclaration): boolean =>
    transformable(element, style) && !TABLE_PARTS.has(style.display);

  const sizeHoldsFixed = (chromiumMajor ?? Number.parseInt(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? '', 10)) < 130;
  const willChangeTokens = (style: CSSStyleDeclaration): string[] =>
    style.willChange.split(',').map((token) => token.trim().toLowerCase().replace(/^-webkit-/, ''));
  const holdsFixed = (element: Element, style: CSSStyleDeclaration): boolean => {
    const changing = willChangeTokens(style);
    if ([style.filter, style.backdropFilter].some(set) || changing.some((token) => token === 'filter' || token === 'backdrop-filter')) return true;
    if (!transformable(element, style)) return false;
    if (
      [style.transform, style.translate, style.rotate, style.scale, style.perspective, style.offsetPath].some(set) ||
      style.transformStyle === 'preserve-3d' ||
      changing.some((token) => ['transform', 'translate', 'rotate', 'scale', 'perspective', 'offset-path'].includes(token))
    ) {
      return true;
    }
    if (!containable(element, style)) return false;
    return (
      changing.includes('contain') ||
      style.contain.split(' ').some((token) => ['paint', 'layout', 'strict', 'content'].includes(token)) ||
      (sizeHoldsFixed && hasSizeContainer(style)) ||
      hasContentVisibility(style)
    );
  };
  const inTopLayer = (element: Element): boolean =>
    [':modal', ':popover-open', ':fullscreen'].some((selector) => {
      try {
        return element.matches(selector);
      } catch {
        return false;
      }
    });

  const chain: { readonly parent: Element; readonly style: CSSStyleDeclaration }[] = [];
  for (let at = owner; !inTopLayer(at); ) {
    const root = at.getRootNode();
    const parent = at.assignedSlot ?? at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    if (parent === null) break;
    chain.push({ parent, style: getComputedStyle(parent) });
    at = parent;
  }

  const AXES: Readonly<Record<string, string>> = { x: '1,0,0', y: '0,1,0', z: '0,0,1' };
  const ownTransform = (style: CSSStyleDeclaration): DOMMatrix | null => {
    const parts: string[] = [];
    if (set(style.rotate)) {
      const rotation = style.rotate.split(' ');
      const angle = rotation.pop() ?? '0deg';
      const axis = rotation.length === 3 ? rotation.join(',') : AXES[rotation[0] ?? 'z'];
      parts.push(`rotate3d(${axis ?? '0,0,1'},${angle})`);
    }
    if (set(style.scale)) {
      const [x = '1', y = x, z = '1'] = style.scale.split(' ');
      parts.push(`scale3d(${x},${y},${z})`);
    }
    if (set(style.transform)) parts.push(style.transform);
    return parts.length === 0 ? null : new DOMMatrix(parts.join(' '));
  };
  const near = (value: number): boolean => Math.abs(value) < 1e-9;
  const drawnAt = new Map<Element, DOMMatrix>();
  const tilted = new Set<Element>();
  let flat = true;
  chain.reduceRight<DOMMatrix | null>((outside, { parent, style }) => {
    const own = transformable(parent, style) ? ownTransform(style) : null;
    const drawn = own === null ? outside : (outside ?? new DOMMatrix()).multiply(own);
    if (drawn !== null) drawnAt.set(parent, drawn);
    flat &&= own === null || ([own.m13, own.m14, own.m23, own.m24, own.m31, own.m32, own.m34].every(near) && near(own.m33 - 1) && near(own.m44 - 1));
    if (!flat) tilted.add(parent);
    return drawn;
  }, null);

  const rootStyle = getComputedStyle(document.documentElement);
  const bodyStyle = document.body !== null ? getComputedStyle(document.body) : null;
  const bodyPropagates =
    bodyStyle !== null &&
    rootStyle.overflowX === 'visible' &&
    rootStyle.overflowY === 'visible' &&
    !contained(rootStyle) &&
    !contained(bodyStyle);

  const svgViewport = (parent: SVGSVGElement) => {
    const placed = parent.getScreenCTM();
    const [width, height] = [parent.width.animVal.value, parent.height.animVal.value];
    if (placed === null || width <= 0 || height <= 0) return undefined;

    const viewBox = parent.viewBox.animVal;
    const fitted = new DOMMatrix();
    if (viewBox.width > 0 && viewBox.height > 0) {
      const { align, meetOrSlice } = parent.preserveAspectRatio.animVal;
      const stretched = align === SVGPreserveAspectRatio.SVG_PRESERVEASPECTRATIO_NONE;
      const fit = (meetOrSlice === SVGPreserveAspectRatio.SVG_MEETORSLICE_SLICE ? Math.max : Math.min)(width / viewBox.width, height / viewBox.height);
      const [scaleX, scaleY] = stretched ? [width / viewBox.width, height / viewBox.height] : [fit, fit];
      const [column, row] = stretched ? [0, 0] : [(align - 2) % 3, Math.floor((align - 2) / 3)];
      fitted.translateSelf((column / 2) * (width - viewBox.width * scaleX) - viewBox.x * scaleX, (row / 2) * (height - viewBox.height * scaleY) - viewBox.y * scaleY).scaleSelf(scaleX, scaleY);
    }

    const viewport = DOMMatrix.fromMatrix(placed).multiply(fitted.inverse());
    const corners = [new DOMPoint(0, 0), new DOMPoint(width, 0), new DOMPoint(0, height), new DOMPoint(width, height)].map((corner) => corner.matrixTransform(viewport));
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  };

  const containsBox = (parent: Element, style: CSSStyleDeclaration, position: string): boolean => {
    if (parent instanceof SVGForeignObjectElement) return true;
    if (position === 'fixed') return holdsFixed(parent, style);
    if (position !== 'absolute' || style.position !== 'static') return true;
    return willChangeTokens(style).includes('position') || holdsFixed(parent, style);
  };

  let position = getComputedStyle(owner).position;
  for (const { parent, style } of chain) {
    if (style.display === 'contents' || (parent instanceof SVGElement && !(parent instanceof SVGSVGElement) && !(parent instanceof SVGForeignObjectElement))) continue;
    if (!containsBox(parent, style, position)) continue;
    position = style.position;
    if (TABLE_PARTS.has(style.display)) continue;
    if (parent === document.body && bodyPropagates) continue;

    if (parent instanceof SVGSVGElement && parent.ownerSVGElement !== null) {
      if (!['hidden', 'scroll', 'clip'].includes(style.overflowX)) continue;

      const viewport = svgViewport(parent);
      if (viewport === undefined) return { box, shown: null };
      clip(viewport, true, true);
      continue;
    }

    const painted = hasPaintContainment(style);
    const [clipsX, clipsY] =
      parent === document.documentElement ? [painted, painted] : [painted || style.overflowX !== 'visible', painted || style.overflowY !== 'visible'];
    if (!clipsX && !clipsY) continue;
    const clipsAlong = (across: number, down: number): boolean => (!near(across) || !near(down)) && (near(across) || clipsX) && (near(down) || clipsY);
    const inner = parent.getBoundingClientRect();
    if (parent instanceof SVGForeignObjectElement) {
      const { m11, m12, m21, m22 } = DOMMatrix.fromMatrix(parent.getScreenCTM() ?? undefined);
      clip(inner, clipsAlong(m11, m21), clipsAlong(m12, m22));
      continue;
    }

    const outermost = parent instanceof SVGSVGElement;
    if (style.display === 'inline' && !outermost) continue;
    const width = parent instanceof HTMLElement ? parent.offsetWidth : parent.clientLeft + parent.clientWidth + Number.parseFloat(style.borderRightWidth);
    const height = parent instanceof HTMLElement ? parent.offsetHeight : parent.clientTop + parent.clientHeight + Number.parseFloat(style.borderBottomWidth);
    const matrix = drawnAt.get(parent) ?? { m11: 1, m12: 0, m21: 0, m22: 1 };
    const margin = style.overflowClipMargin.split(' ');
    const marginBox = margin.find((part) => part.endsWith('-box')) ?? 'padding-box';
    const marginWidth = Number.parseFloat(margin.find((part) => !part.endsWith('-box')) ?? '') || 0;
    const margined =
      parent !== document.documentElement &&
      [style.overflowX, style.overflowY].every((value) => value === 'clip' || (painted && value === 'visible'));
    const inset = (border: number, padding: number): number => {
      if (outermost) return border + padding;
      if (!margined) return border;
      if (marginBox === 'border-box') return -marginWidth;
      return border + (marginBox === 'content-box' ? padding : 0) - marginWidth;
    };
    const viewportClient = parent === document.documentElement || (parent === document.body && document.compatMode === 'BackCompat');
    const borders = {
      left: inset(parent.clientLeft, Number.parseFloat(style.paddingLeft)),
      top: inset(parent.clientTop, Number.parseFloat(style.paddingTop)),
      right: inset(viewportClient ? Number.parseFloat(style.borderRightWidth) : width - parent.clientLeft - parent.clientWidth, Number.parseFloat(style.paddingRight)),
      bottom: inset(viewportClient ? Number.parseFloat(style.borderBottomWidth) : height - parent.clientTop - parent.clientHeight, Number.parseFloat(style.paddingBottom)),
    };
    const insets = (across: number, down: number, size: number): readonly [number, number] => {
      const span = Math.abs(across) * width + Math.abs(down) * height;
      const scale = span > 0 && Math.abs(size - span) > Math.abs(across) + Math.abs(down) ? size / span : 1;
      return [
        scale * ((across >= 0 ? across * borders.left : -across * borders.right) + (down >= 0 ? down * borders.top : -down * borders.bottom)),
        scale * ((across >= 0 ? across * borders.right : -across * borders.left) + (down >= 0 ? down * borders.bottom : -down * borders.top)),
      ];
    };
    const { m11, m12, m21, m22 } = matrix;
    const [clipX, clipY] = [clipsAlong(m11, m21), clipsAlong(m12, m22)];
    if (!clipX && !clipY) continue;
    if (tilted.has(parent)) {
      clip(inner, clipX, clipY);
      continue;
    }
    const [startX, endX] = insets(m11, m21, inner.width);
    const [startY, endY] = insets(m12, m22, inner.height);
    clip({ left: inner.left + startX, top: inner.top + startY, right: inner.right - endX, bottom: inner.bottom - endY }, clipX, clipY);
  }
  clip({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }, true, true);
  const [wide, tall] = [right > left && !(clippedX && same(left, right)), bottom > top && !(clippedY && same(top, bottom))];
  return { box, shown: wide && tall ? { x: left, y: top, width: right - left, height: bottom - top } : null };
}
