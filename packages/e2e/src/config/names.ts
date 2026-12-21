export const TS_CONFIG_NAMES = ['e2e.config.ts', 'e2e.config.mts'] as const;

export const JS_CONFIG_NAMES = ['e2e.config.js', 'e2e.config.mjs'] as const;

export const CONFIG_NAMES = [...TS_CONFIG_NAMES, ...JS_CONFIG_NAMES] as const;
