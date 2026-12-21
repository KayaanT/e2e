import { describe, expect, it } from 'vitest';
import { DialogRouter } from '../../src/dialogs.ts';

const dialog = (message: string, answers: boolean[]) => ({ type: 'confirm' as const, message, answer: (accept: boolean) => Promise.resolve(void answers.push(accept)) });

describe('DialogRouter', () => {
  it('reports an automatic answer the page refused and dismisses the dialog, but not one whose window closed', async () => {
    const errors: Error[] = [];
    const router = new DialogRouter((error) => errors.push(error));
    const answers: boolean[] = [];
    const refusing = (reason: string) => ({
      type: 'alert' as const,
      message: 'Heads up',
      async answer(accept: boolean) {
        if (accept) throw new Error(reason);
        answers.push(accept);
      },
    });
    router.add('accept');
    router.dispatch(refusing('Not attached to an active page'));
    router.dispatch(refusing('Session with given id not found'));
    await router.settled();

    expect(errors).toMatchObject([{ code: 'ENGINE_FAILURE', message: expect.stringContaining('accept the alert dialog: Not attached') }]);
    expect(answers).toEqual([false, false]);
  });

  it('reports a handler that failed, answering the dialog all the same, and survives a listener that throws', async () => {
    const answers: boolean[] = [];
    const router = new DialogRouter(() => {
      throw new Error('listener broke');
    });
    router.add(() => {
      throw new Error('handler broke');
    });
    expect(() => router.dispatch(dialog('Delete?', answers))).not.toThrow();
    await expect(router.settled()).resolves.toBeUndefined();
    expect(answers).toEqual([false]);
  });
});
