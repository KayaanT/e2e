import { redactNode, type NodeRedaction, type RedactedNode } from '@e2e-dev/core/lib/agent/observation';
import type { SemanticNode } from '@e2e-dev/core/lib/engine/surface';

const NO_SECRETS: NodeRedaction = { redact: (text) => text, redactCut: (text) => text };

export function redacted(node: SemanticNode, redaction: NodeRedaction = NO_SECRETS): RedactedNode {
  return redactNode(node, redaction);
}

export function redactedNodes(list: readonly SemanticNode[], redaction: NodeRedaction = NO_SECRETS): Map<string, RedactedNode> {
  return new Map(list.map((node) => [node.ref.id, redacted(node, redaction)]));
}
