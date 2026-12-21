import type { SemanticNode } from '../engine/surface.ts';

const EDITABLE_ROLES: ReadonlySet<string> = new Set(['textbox', 'searchbox', 'combobox']);

const VALUE_ROLES: ReadonlySet<string> = new Set([...EDITABLE_ROLES, 'spinbutton', 'slider', 'listbox', 'option']);

const CHECKED_ROLES: ReadonlySet<string> = new Set([
  'checkbox',
  'menuitemcheckbox',
  'option',
  'radio',
  'switch',
  'menuitemradio',
  'treeitem',
]);

export function takesText(node: Pick<SemanticNode, 'role'>): boolean {
  return EDITABLE_ROLES.has(node.role ?? '');
}

export function isValueControl(node: Pick<SemanticNode, 'role'>): boolean {
  return VALUE_ROLES.has(node.role ?? '');
}

export function isCheckable(node: Pick<SemanticNode, 'role' | 'states'>): boolean {
  return node.states?.checked !== undefined || CHECKED_ROLES.has(node.role ?? '');
}
