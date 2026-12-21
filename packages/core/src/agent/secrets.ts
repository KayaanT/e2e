import type { SemanticNode } from '../engine/surface.ts';
import { isSecretReference, lookupSecret, missingSecretMessage, unavailableCode } from '../secrets.ts';
import type { Secret } from '../types.ts';
import { AgentError, toAgentError } from './error.ts';
import type { AgentContext } from './invocation.ts';
import { takesText } from '../internal/roles.ts';

interface SecretFillHost {
  recordPolicy(name: string, decision: 'allowed' | 'denied', code?: string): void;
}

export async function authorizeSecretFill(
  host: SecretFillHost,
  runtime: AgentContext,
  secret: Secret,
  node: SemanticNode,
): Promise<string> {
  const registered = lookupSecret(secret, runtime.config);
  if (registered === undefined) {
    const code = unavailableCode(secret);
    host.recordPolicy('secret.registered', 'denied', code);
    const message = isSecretReference(secret) && runtime.config.credentials !== undefined
      ? missingSecretMessage(secret.name, runtime.config.credentials)
      : `secret "${secret.name}" is not configured`;
    throw new AgentError(code, message);
  }

  if (node.states?.disabled === true) {
    host.recordPolicy('secret.sink', 'denied', 'POLICY_DENIED');
    throw new AgentError('POLICY_DENIED', 'the target field is disabled');
  }
  if (!takesText(node)) {
    host.recordPolicy('secret.sink', 'denied', 'POLICY_DENIED');
    throw new AgentError(
      'POLICY_DENIED',
      `the target is not an editable input (role ${node.role ?? 'none'})`,
    );
  }
  if (registered.purpose === 'password' && node.inputPurpose !== 'password') {
    host.recordPolicy('secret.purpose', 'denied', 'POLICY_DENIED');
    throw new AgentError(
      'POLICY_DENIED',
      `field purpose ${node.inputPurpose ?? 'none'} is incompatible with secret purpose ${registered.purpose}`,
    );
  }

  host.recordPolicy('secret.fill', 'allowed');
  try {
    return await runtime.secrets.resolve(secret);
  } catch (cause) {
    throw toAgentError(cause);
  }
}

