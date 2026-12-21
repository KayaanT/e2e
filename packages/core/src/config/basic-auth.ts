import { ConfigurationError } from '../internal/errors.ts';
import { isRecord } from '../internal/objects.ts';
import { didYouMean } from '../internal/suggest.ts';
import type { ResolvedSecret } from './resolve.ts';
import { credentialNamed, isSecretValue, secretValueProblem } from './secrets.ts';
import { targetName, type ResolvedTarget } from './targets.ts';

export interface BasicAuthPassword {
  readonly target: string;
  readonly password: string;
}

function basicAuthSecretName(target: string): string {
  return `${target}.basicAuth.password`;
}

export function basicAuthPasswords(targets: readonly ResolvedTarget[]): readonly BasicAuthPassword[] {
  return targets.flatMap(({ name, app }) => (typeof app.basicAuth?.password === 'string' ? [{ target: name, password: app.basicAuth.password }] : []));
}

export function declaredBasicAuthPasswords(targets: unknown): readonly BasicAuthPassword[] {
  if (!Array.isArray(targets)) return [];
  return targets.flatMap((target: unknown) => {
    if (!isRecord(target) || !isRecord(target['app'])) return [];
    const basicAuth = target['app']['basicAuth'];
    const password = isRecord(basicAuth) ? basicAuth['password'] : undefined;
    const engine = target['engine'];
    const platform = isRecord(engine) && typeof engine['platform'] === 'string' ? engine['platform'] : undefined;
    const name = platform === undefined ? target['name'] : targetName(target, platform);
    return typeof name === 'string' && typeof password === 'string' ? [{ target: name, password }] : [];
  });
}

export function registerBasicAuthPasswords(
  allSecrets: Map<string, ResolvedSecret>,
  passwords: readonly BasicAuthPassword[],
): void {
  for (const { target, password } of passwords) {
    const name = basicAuthSecretName(target);
    if (!isSecretValue(password)) {
      throw new ConfigurationError('INVALID_CONFIG', `target "${target}" app.basicAuth.password ${secretValueProblem(password)}; or use secrets.get(name)`);
    }
    if (allSecrets.has(name)) {
      throw new ConfigurationError('INVALID_CONFIG', `target "${target}" app.basicAuth.password is redacted as ${JSON.stringify(name)}, which another secret is named; rename that secret`);
    }
    allSecrets.set(name, { name, purpose: 'password', value: password });
  }
}

export function checkBasicAuthSecrets(
  targets: readonly ResolvedTarget[],
  secrets: ReadonlyMap<string, unknown>,
  credentials: ReadonlyMap<string, { readonly name: string; readonly password: { readonly name: string } }>,
): void {
  for (const { name: target, app } of targets) {
    const password = app.basicAuth?.password;
    if (password === undefined || typeof password === 'string' || secrets.has(password.name)) continue;
    const credential = credentialNamed(password.name, credentials);
    const hint = credential === undefined
      ? didYouMean(password.name, [...secrets.keys()])
      : `; credential "${credential.name}" is not a secrets entry, and basicAuth takes one: declare the value under config.secrets`;
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `target "${target}" app.basicAuth.password uses secrets.get(${JSON.stringify(password.name)}), which is not configured; add it to config.secrets${hint}`,
    );
  }
}
