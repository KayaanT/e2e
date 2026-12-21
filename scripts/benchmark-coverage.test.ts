import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mobileNames, mobileProblems, unreadableMobileNames, unreadableWebSlugs, webProblems, webSlugs } from './benchmark-coverage.ts';

void describe('webSlugs', () => {
  void it('reads every slug a catalog declares, in file order and either quote style', () => {
    const source = `
      { component: LoginForm, slug: 'login-form', name: "Login Form" },
      { component: FileRoundTrip, slug: "file-round-trip", name: "File Round Trip" },
    `;
    assert.deepEqual(webSlugs(source), ['login-form', 'file-round-trip']);
  });
});

void describe('mobileNames', () => {
  void it('reads the name of each component entry, in file order', () => {
    const source = `
  {
    component: LoginForm,
    name: "Login Form",
    description: "Fill credentials.",
  },
  {
    component: ModalFlow,
    name: "Modal Flow",
    platform: "ios",
  },
`;
    assert.deepEqual(mobileNames(source), ['Login Form', 'Modal Flow']);
  });

  void it('reads a name whatever else the entry orders around it, and skips the unquoted type', () => {
    const source = `
export type Example = { component: ComponentType; name: string; };
  {
    name: "Name First",
    component: NameFirst,
  },
  {
    component: Quoted,
    name: 'Single Quoted',
  },
`;
    assert.deepEqual(mobileNames(source), ['Name First', 'Single Quoted']);
  });
});

void describe('webProblems', () => {
  const slugs = ['login-form', 'canvas-only'];
  const testFiles = new Set(['login-form.e2e.ts', 'canvas-only.e2e.ts']);

  void it('is empty when every slug has its twin', () => {
    assert.deepEqual(webProblems({ slugs, testFiles }), []);
  });

  void it('reports a slug with no deterministic twin, naming the file the README promises', () => {
    assert.deepEqual(webProblems({ slugs: ['login-form'], testFiles: new Set() }), [
      'web: login-form has no tests/login-form.e2e.ts; the README promises every scenario a deterministic twin',
    ]);
  });
});

void describe('unreadableWebSlugs', () => {
  void it('is empty when every slug is a quoted string, in either quote style, and for the type declaration', () => {
    const source = `
      interface Example {
        component: ComponentType;
        slug: string;
      }
      { component: LoginForm, slug: "login-form" },
      { component: FileRoundTrip, slug: 'file-round-trip' },
    `;
    assert.deepEqual(unreadableWebSlugs(source), []);
  });

  void it('reports a slug the parser cannot read, so a reformatted entry never hides a scenario', () => {
    const declaration = 'web: the catalog declares a slug this check cannot read: `file-round-trip`; write it as a quoted slug, such as slug: "name"';
    assert.deepEqual(unreadableWebSlugs('{ component: FileRoundTrip, slug: `file-round-trip` },'), [declaration]);
    assert.deepEqual(unreadableWebSlugs('{ component: FileRoundTrip, slug: FILE_ROUND_TRIP },'), [
      'web: the catalog declares a slug this check cannot read: FILE_ROUND_TRIP; write it as a quoted slug, such as slug: "name"',
    ]);
    assert.deepEqual(unreadableWebSlugs('slug: "login-form",\nslug: `file-round-trip`,'), [declaration]);
  });
});

void describe('unreadableMobileNames', () => {
  void it('reports a name the parser cannot read, so the mobile side cannot pass on a partial parse', () => {
    assert.deepEqual(unreadableMobileNames('name: `Modal Flow`,'), [
      'mobile: the catalog declares a name this check cannot read: `Modal Flow`; write it as a quoted name, such as name: "name"',
    ]);
    assert.deepEqual(unreadableMobileNames('interface Example {\n  name: string;\n}\nname: "Login Form",'), []);
  });
});

void describe('mobileProblems', () => {
  const scenarios = "name: 'Login Form',\nname: 'Modal Flow',";

  void it('is empty when every name has an entry or is on the allowed list', () => {
    const problems = mobileProblems({ names: ['Login Form', 'Control Inventory'], scenariosSource: scenarios, withoutAgent: ['Control Inventory'] });
    assert.deepEqual(problems, []);
  });

  void it('reports a catalog name the agentic suite never declares', () => {
    const problems = mobileProblems({ names: ['Login Form', 'Huge Virtualized List'], scenariosSource: scenarios, withoutAgent: [] });
    assert.deepEqual(problems, ['mobile: Huge Virtualized List has no entry in tests-agent/scenarios.e2e.ts; the README promises one agent.act per scenario']);
  });

  void it('accepts an entry in either quote style, so formatting alone never hides one', () => {
    const doubleQuoted = 'name: "Modal Flow",';
    assert.deepEqual(mobileProblems({ names: ['Modal Flow'], scenariosSource: doubleQuoted, withoutAgent: [] }), []);
    assert.deepEqual(mobileProblems({ names: ['Modal Flow'], scenariosSource: scenarios, withoutAgent: [] }), []);
  });

  void it('does not count a commented-out entry, so a disabled scenario is still a gap', () => {
    const commented = "// name: 'Apple Pay Billing Address',\n/* name: 'Modal Flow', */\nname: 'Login Form',";
    assert.deepEqual(mobileProblems({ names: ['Modal Flow'], scenariosSource: commented, withoutAgent: [] }), [
      'mobile: Modal Flow has no entry in tests-agent/scenarios.e2e.ts; the README promises one agent.act per scenario',
    ]);
    assert.deepEqual(mobileProblems({ names: ['Login Form'], scenariosSource: commented, withoutAgent: [] }), []);
  });
});
