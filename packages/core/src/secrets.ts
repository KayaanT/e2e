import { AsyncLocalStorage } from 'node:async_hooks';
import { credentialBrand, secretBrand, secretReferenceBrand } from './internal/brands.ts';
import { ConfigurationError } from './internal/errors.ts';
import { realmSlot } from './internal/realm-slot.ts';
import { credentialNamed, envName } from './config/secrets.ts';
import type { Credential, Credentials, Secret, SecretPurpose, Secrets } from './types.ts';

export interface RegisteredSecret {
  readonly name: string;
  readonly purpose: SecretPurpose;
}

export interface SecretStore<Entry extends RegisteredSecret = RegisteredSecret> {
  readonly credentials: ReadonlyMap<string, { readonly name: string; readonly username: string; readonly password: Entry }>;
  readonly secrets: ReadonlyMap<string, Entry>;
  readonly allSecrets: ReadonlyMap<string, Entry>;
}

// oxlint-disable-next-line typescript/no-unnecessary-type-arguments -- keeps the emitted public SecretRegistry declaration unchanged for downstream callers
export type SecretRegistry = SecretStore<RegisteredSecret>;

const registrySlot = realmSlot<SecretRegistry>('e2e.secrets.v1');

const configReferences = realmSlot<AsyncLocalStorage<true>>('e2e.secrets.config-references.v1');

export function withConfigSecretReferences<T>(load: () => T): T {
  let scope = configReferences.get(globalThis);
  if (scope === undefined) {
    scope = new AsyncLocalStorage<true>();
    configReferences.set(globalThis, scope);
  }
  return scope.run(true, load);
}

export function setSecretRegistry(registry: SecretRegistry | undefined): void {
  if (registry === undefined) registrySlot.delete(globalThis);
  else registrySlot.set(globalThis, registry);
}

const holds: { readonly registry: SecretRegistry }[] = [];

function installHeld(): void {
  const newest = holds.at(-1);
  if (newest === undefined) registrySlot.delete(globalThis);
  else registrySlot.set(globalThis, newest.registry);
}

export function holdSecretRegistry(registry: SecretRegistry): () => void {
  const hold = { registry };
  holds.push(hold);
  installHeld();
  return () => {
    const index = holds.indexOf(hold);
    if (index === -1) return;
    holds.splice(index, 1);
    if (registrySlot.get(globalThis) !== registry) return;
    installHeld();
  };
}

export function unavailableCode(secret: Pick<Secret, 'purpose'>): 'AUTH_CREDENTIAL_UNAVAILABLE' | 'SECRET_UNAVAILABLE' {
  return secret.purpose === 'password' ? 'AUTH_CREDENTIAL_UNAVAILABLE' : 'SECRET_UNAVAILABLE';
}

function currentRegistry(): SecretRegistry | undefined {
  if (configReferences.get(globalThis)?.getStore() === true) return undefined;
  return registrySlot.get(globalThis);
}

function requireRegistry(caller: string, code: 'AUTH_CREDENTIAL_UNAVAILABLE' | 'SECRET_UNAVAILABLE'): SecretRegistry {
  const registry = currentRegistry();
  if (registry === undefined) {
    throw new ConfigurationError(code, `${caller} is only available while the e2e runner is active`);
  }
  return registry;
}

export function secretHandle({ name, purpose }: RegisteredSecret): Secret {
  return Object.freeze({ name, purpose, [secretBrand]: true as const });
}

function secretReference(name: string): Secret {
  const notAValue = (): never => {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `secrets.get(${JSON.stringify(name)}) is a reference to a secret, not its value: pass it to locator.fill, agent.act params, or a target's app.basicAuth.password; where a string is needed, such as a command's env or an agent's context, read the value yourself (process.env)`,
    );
  };
  const handle = {
    name,
    purpose: 'generic-secret' as const,
    [secretBrand]: true as const,
    [secretReferenceBrand]: true as const,
  };
  Object.defineProperties(handle, {
    toString: { value: notAValue },
    toJSON: { value: notAValue },
    [Symbol.toPrimitive]: { value: notAValue },
  });
  return Object.freeze(handle);
}

/** Whether a value is a `Secret` handle, from this module instance or another realm's. */
export function isSecret(value: unknown): value is Secret {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<PropertyKey, unknown>)[secretBrand] === true
  );
}

export function isSecretReference(secret: Secret): boolean {
  return Reflect.get(secret, secretReferenceBrand) === true;
}

export function missingSecretMessage(name: string, configuredCredentials: SecretStore['credentials']): string {
  const credential = credentialNamed(name, configuredCredentials);
  const hint = credential === undefined
    ? ''
    : `; credential "${credential.name}"'s password is credentials.user(${JSON.stringify(credential.name)}).password`;
  return `secret "${name}" is not configured; add it to config.secrets (launch({ secrets }) in a program) or set ${envName('E2E_SECRET', name)}${hint}`;
}

export function lookupSecret<Entry extends RegisteredSecret>(
  secret: Secret,
  store: Pick<SecretStore<Entry>, 'allSecrets'> & Partial<Pick<SecretStore<Entry>, 'secrets'>>,
): Entry | undefined {
  if (isSecretReference(secret)) {
    return store.secrets?.get(secret.name);
  }
  return store.allSecrets.get(secret.name);
}

export function requireSecret<Entry extends RegisteredSecret>(
  secret: Secret,
  store: SecretStore<Entry>,
): Entry {
  const registered = lookupSecret(secret, store);
  if (registered !== undefined) return registered;
  if (isSecretReference(secret)) {
    throw new ConfigurationError('SECRET_UNAVAILABLE', missingSecretMessage(secret.name, store.credentials));
  }
  throw new ConfigurationError(unavailableCode(secret), `secret "${secret.name}" is not configured`);
}

export function credentialIn(registry: SecretRegistry, name: string): Credential {
  const resolved = registry.credentials.get(name);
  if (resolved === undefined) {
    throw new ConfigurationError(
      'AUTH_CREDENTIAL_UNAVAILABLE',
      `credential "${name}" is not configured; add it to config.credentials or E2E_USER_* variables`,
    );
  }
  return Object.freeze({
    name,
    username: resolved.username,
    password: secretHandle(resolved.password),
    [credentialBrand]: true as const,
  });
}

export const credentials: Credentials = Object.freeze({
  user(name: string): Credential {
    return credentialIn(requireRegistry('credentials.user()', 'AUTH_CREDENTIAL_UNAVAILABLE'), name);
  },
});

export const secrets: Secrets = Object.freeze({
  get(name: string): Secret {
    return secretReference(name);
  },
});
