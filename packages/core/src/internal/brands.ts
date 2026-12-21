function brand<const Name extends string>(name: Name): Name {
  const key: unknown = Symbol.for(name);
  // oxlint-disable-next-line e2e/no-widen-then-assert -- runtime registered symbol typed as its string-literal phantom brand across package copies
  return key as Name;
}

export const preparedBrand = brand('e2e.prepared.v1');
export const secretBrand = brand('e2e.secret');
export const secretReferenceBrand: unique symbol = Symbol.for('e2e.secret.reference.v1');
export const credentialBrand = brand('e2e.credential');
export const uniqueBrand = brand('e2e.unique');
export const testCaseBrand = brand('e2e.testCase');
export declare const engineSurfaceTypes: 'e2e.engine.surface.v2';
export const locatorBrand = brand('e2e.locator');
export const pollScopesBrand: unique symbol = Symbol.for('e2e.pollScopes.v1');
export const sharedSecretsBrand: unique symbol = Symbol.for('e2e.sharedSecrets.v1');
export const abandonedRejectionsBrand: unique symbol = Symbol.for('e2e.abandonedRejections.v1');
