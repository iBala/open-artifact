/**
 * The one place that talks to the model provider. Tests replace it with a fake,
 * so no test ever calls out.
 */

import Anthropic from '@anthropic-ai/sdk';

export interface ModelRequest {
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
}

export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ModelClient {
  complete(request: ModelRequest): Promise<ModelResponse>;
}

/** How long one model call may take, retries included per attempt. */
export const MODEL_TIMEOUT_MS = 60_000;

/** Builds a client for a key. Called per request, so a changed key applies at once. */
export type ModelClientFactory = (apiKey: string) => ModelClient;

export const anthropicClient: ModelClientFactory = (apiKey) => {
  // A stuck call would hold a comment thread at "thinking" and a request open
  // indefinitely; a minute is far longer than any answer here needs.
  const client = new Anthropic({ apiKey, timeout: MODEL_TIMEOUT_MS, maxRetries: 1 });
  return {
    async complete(request) {
      const message = await client.messages.create({
        model: request.model,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: [{ role: 'user', content: request.prompt }],
      });
      const text = message.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
        .trim();
      return {
        text,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      };
    },
  };
};
