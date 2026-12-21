import { Connection, type Session } from '../../../src/cdp/connection.ts';

export function answeringSession(answer: (method: string) => object = () => ({})): Session {
  let receive: (message: string) => void = () => undefined;
  const connection = new Connection({
    send: (message) => {
      const { id, method }: { readonly id: number; readonly method: string } = JSON.parse(message);
      const result = answer(method);

      queueMicrotask(() => receive(JSON.stringify({ id, result })));
    },
    onMessage: (handler) => {
      receive = handler;
    },
    onClose: () => undefined,
    close: () => undefined,
  });

  return connection.session('S1');
}
