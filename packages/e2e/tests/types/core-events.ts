import { launch, type LaunchOptions, type SessionEvent } from '@e2e-dev/core';
import type { Engine, EngineEvent } from '@e2e-dev/core/engine';

declare const engine: Engine;

const heard: SessionEvent[] = [];
await launch(engine, { onEvent: (event) => heard.push(event) });

const listener: NonNullable<LaunchOptions['onEvent']> = (event: SessionEvent) => {
  switch (event.type) {
    case 'notice':
      event.message satisfies string;
      return;
    case 'error':
      event.error satisfies unknown;
      return;
    case 'console':
      event.level satisfies 'error' | 'warning' | 'info' | 'debug';
      event.location?.url satisfies string | undefined;
      return;
    case 'system':
      event.level satisfies 'error' | 'warning' | 'info';
      return;
    case 'pageError':
      event.text satisfies string;
      event.error?.stack satisfies string | undefined;
      return;
    case 'network':
      event.url satisfies string;
      return;
    case 'navigation':
      event.line satisfies string;
      return;
    default:
      event satisfies never;
  }
};
listener;

// @ts-expect-error launch() never hands a download to onEvent
const download: SessionEvent = { type: 'download', data: new Blob() };
download;

// @ts-expect-error launch() takes one onEvent, no onNotice of its own
await launch(engine, { onNotice: () => undefined });
// @ts-expect-error launch() takes one onEvent, no onError of its own
await launch(engine, { onError: () => undefined });

const everything = (event: EngineEvent): void => { event; };
await launch(engine, { onEvent: everything });
