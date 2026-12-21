import { useSyncExternalStore } from 'react';

const ROUTE_CHANGE = 'e2e-route-change';

let memoryHash: string | undefined;

function notify(): void {
  window.dispatchEvent(new Event(ROUTE_CHANGE));
}

function hashResolvesOutsideDocument(): boolean {
  try {
    const stripHash = (url: string): string => {
      const idx = url.indexOf('#');
      return idx === -1 ? url : url.slice(0, idx);
    };
    const resolved = new URL('#', document.baseURI).href;
    return stripHash(resolved) !== stripHash(window.location.href);
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  window.addEventListener(ROUTE_CHANGE, onChange);
  return () => {
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener(ROUTE_CHANGE, onChange);
  };
}

export function bindRouteListeners(): () => void {
  const onHashChange = (): void => {
    if (memoryHash !== undefined) {
      memoryHash = undefined;
      notify();
    }
  };
  const intercept = hashResolvesOutsideDocument();
  const onClick = (event: MouseEvent): void => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    const href = anchor?.getAttribute('href');
    if (href == null || anchor?.hasAttribute('target')) return;
    if (intercept) {
      event.preventDefault();
      memoryHash = undefined;
      window.location.hash = href;
      notify();
    } else if (memoryHash !== undefined) {
      memoryHash = undefined;
      notify();
    }
  };
  window.addEventListener('hashchange', onHashChange);
  document.addEventListener('click', onClick);
  return () => {
    window.removeEventListener('hashchange', onHashChange);
    document.removeEventListener('click', onClick);
  };
}

const readHash = (): string => memoryHash ?? window.location.hash;

export function useRoute(): URLSearchParams {
  return new URLSearchParams(useSyncExternalStore(subscribe, readHash, readHash).replace(/^#\??/u, ''));
}

export function routeHref(params: Readonly<Record<string, string | undefined>>): string {
  const query = new URLSearchParams(Object.entries(params).flatMap(([key, value]) => (value === undefined || value === '' ? [] : [[key, value]])));
  return `#?${query.toString()}`;
}

export function replaceRoute(params: Readonly<Record<string, string | undefined>>): void {
  const hash = routeHref(params);
  try {
    window.history.replaceState(null, '', hash);
    memoryHash = undefined;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } catch {
    memoryHash = hash;
    notify();
  }
}
