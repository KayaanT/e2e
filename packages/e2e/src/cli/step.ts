import type { Keypress } from './keyboard.ts';
import type { PausedKey } from '../run/events.ts';
import type { BeforeStep, HeldStep, NumberedStep, StepHoldContext, StepPrompt } from '../run/step-hold.ts';
import { pairKey } from '../run/units.ts';

export type StepView = 'screen' | 'logs';

export type StepKey = 'continue' | 'test' | 'rest' | 'help' | 'stop' | 'interrupt' | 'suspend' | StepView;

export function stepKeyOf(press: Keypress): StepKey | undefined {
  if (press.ctrl) {
    if (press.name === 'c' || press.name === 'd') return 'interrupt';
    return press.name === 'z' ? 'suspend' : undefined;
  }
  switch (press.name) {
    case 'return':
    case 'enter':
      return 'continue';
    case 'n':
      return 'test';
    case 'a':
      return 'rest';
    case 'h':
      return 'help';
    case 's':
      return 'screen';
    case 'l':
      return 'logs';
    case 'q':
    case 'escape':
      return 'stop';
    default:
      return undefined;
  }
}

const STEP_KEYS: readonly (PausedKey & { readonly needs: 'viewer' | 'steps' | undefined })[] = [
  { key: 's', does: 'show the screen', needs: 'viewer' },
  { key: 'l', does: 'show the app log', needs: 'viewer' },
  { key: 'n', does: 'run this test without holding steps', needs: 'steps' },
  { key: 'a', does: 'run all without holding steps', needs: 'steps' },
  { key: 'q', does: 'quit', needs: undefined },
];

const KEY_GUARD_MS = 150;

type PressOptions = { readonly guard: boolean };

type StepGateOptions = {
  readonly now?: () => number;
  readonly holdSteps?: boolean;
  readonly viewer?: () => boolean;
  readonly keyboard?: boolean;
};

export type HeldPromptStep = NumberedStep & { readonly context: StepHoldContext };

type Waiting = HeldPromptStep & {
  readonly resolve: () => void;
  readonly onAbort: () => void;
};

function testKey(step: HeldStep): string {
  return `${step.target}\u0000${pairKey(step.testId, step.agent, step.repeat)}`;
}

function samePrompt(waiting: HeldStep, step: HeldStep): boolean {
  return waiting.kind === step.kind && testKey(waiting) === testKey(step);
}

export class StepGate {
  private readonly queue: Waiting[] = [];
  private shownAt = 0;
  private started = false;
  private runRest = false;
  private help = false;
  private released: string | undefined;
  private current: string | undefined;
  private show: StepHoldContext['show'] | undefined;

  private readonly now: () => number;
  private readonly holdSteps: boolean;
  private readonly viewer: () => boolean;
  private readonly keyboard: boolean;

  constructor(
    private readonly stop: () => void,
    options: StepGateOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.holdSteps = options.holdSteps ?? true;
    this.viewer = options.viewer ?? (() => false);
    this.keyboard = options.keyboard ?? true;
  }

  readonly beforeStep: BeforeStep = (step, context) => {
    if (context.signal.aborted) return Promise.resolve();
    const key = testKey(step);

    if (step.kind === 'step' && this.current !== key) {
      this.current = key;
      if (this.released !== key) this.released = undefined;
    }

    if (step.kind === 'pause') {
      this.started = true;
    } else if (!this.started) {
      this.started = true;
      return Promise.resolve();
    }
    if (step.kind === 'step' && (this.runRest || this.released === key)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiting: Waiting = {
        step,
        number: context.number,
        context,
        resolve,
        onAbort: () => {
          const index = this.queue.indexOf(waiting);
          if (index === -1) return;
          this.queue.splice(index, 1);
          resolve();
          if (index === 0 || this.onPrompt(step)) this.showNext();
        },
      };
      context.signal.addEventListener('abort', waiting.onAbort, { once: true });
      this.queue.push(waiting);
      if (this.onPrompt(step)) this.showNext();
    });
  };

  inspect(): HeldPromptStep | undefined {
    return this.now() - this.shownAt < KEY_GUARD_MS ? undefined : this.queue[0];
  }

  guardKeys(): void {
    this.shownAt = this.now();
  }

  press(key: Exclude<StepKey, 'interrupt' | 'suspend' | StepView>, options: PressOptions = { guard: true }): void {
    const shown = options.guard ? this.inspect() : this.queue[0];
    if (shown === undefined) return;
    const test = testKey(shown.step);
    switch (key) {
      case 'continue':
        this.release((waiting) => samePrompt(waiting.step, shown.step));
        return;
      case 'test':
        this.released = test;
        this.release((waiting) => samePrompt(waiting.step, shown.step) || (waiting.step.kind === 'step' && testKey(waiting.step) === test));
        return;
      case 'rest':
        this.runRest = true;
        this.release((waiting) => samePrompt(waiting.step, shown.step) || waiting.step.kind === 'step');
        return;
      case 'help':
        this.help = !this.help;
        this.show?.(this.prompt());
        return;
      case 'stop':
        this.stop();
    }
  }

  private onPrompt(step: HeldStep): boolean {
    const shown = this.queue[0];
    return shown !== undefined && samePrompt(shown.step, step);
  }

  private release(which: (waiting: Waiting) => boolean): void {
    for (const waiting of this.queue.filter(which)) {
      this.queue.splice(this.queue.indexOf(waiting), 1);
      waiting.context.signal.removeEventListener('abort', waiting.onAbort);
      waiting.resolve();
    }
    this.showNext();
  }

  private showNext(): void {
    this.guardKeys();
    const show = this.queue[0]?.context.show;
    const draw = show ?? this.show;
    this.show = show;
    draw?.(this.prompt());
  }

  private prompt(): StepPrompt | undefined {
    const [first, ...rest] = this.queue;
    if (first === undefined) return undefined;
    const numbered = ({ step, number }: Waiting): NumberedStep => ({ step, number });
    const steps: [NumberedStep, ...NumberedStep[]] = [numbered(first), ...rest.filter((waiting) => samePrompt(waiting.step, first.step)).map(numbered)];
    const keys = this.keyboard
      ? stepPromptKeys({ pause: first.step.kind === 'pause', steps: steps.length, help: this.help, holdSteps: this.holdSteps, viewer: this.viewer() })
      : [];
    return { steps, holdSteps: this.holdSteps, keys };
  }
}

export function stepPromptKeys(prompt: { pause: boolean; steps: number; help: boolean; holdSteps: boolean; viewer: boolean }): PausedKey[] {
  const run = prompt.steps === 1 ? 'run this step' : `run these ${prompt.steps} steps`;
  const enter = { key: 'enter', does: prompt.pause ? 'resume' : run };
  if (!prompt.help) return [enter, { key: 'h', does: 'show help' }, { key: 'q', does: 'quit' }];
  const offered = STEP_KEYS.filter(({ needs }) => needs === undefined || (needs === 'viewer' ? prompt.viewer : prompt.holdSteps));
  return [enter, ...offered.map(({ key, does }) => ({ key, does }))];
}
