import { test as base } from '@e2e-dev/web';

export type Account = { readonly name: string; readonly setups: number };

let setups = 0;

export const test = base
  .extend<{}, { account: Account }>({
    account: [
      async ({ platform }, use) => {
        setups += 1;
        await use({ name: `${platform}-account`, setups });
      },
      { scope: 'worker' },
    ],
  })
  .extend<{ todo: string }>({
    todo: async ({ account }, use) => {
      await use(`Todo for ${account.name}`);
    },
  });

let unnamedSetups = 0;

export const unnamedSetupCount = (): number => unnamedSetups;

export const todosTest = test.extend<{ todosPage: void; unnamed: string }>({
  todosPage: [
    async ({ screen }, use) => {
      await screen.navigate('/todos');
      await use();
    },
    { auto: true },
  ],
  unnamed: async ({}, use) => {
    unnamedSetups += 1;
    await use('unnamed');
  },
});

export const onTodos = base.extend({
  app: async ({ app, screen }, use) => {
    await screen.navigate('/todos');
    await use(app);
  },
});
