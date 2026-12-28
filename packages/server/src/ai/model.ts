/**
 * The one place that talks to the model provider. Tests replace it with a fake,
 * so no test ever calls out.
 */

import type Anthropic from '@anthropic-ai/sdk';

/**
 * A tool the model is asked to answer through, for structured output (the
 * dashboard composer's ops). The model is steered to it by the prompt with
 * tool_choice "auto": current models refuse a forced tool_choice. When the
 * model answers in text instead, callers read JSON out of the text.
 */
export interface ModelTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelRequest {
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
  /** Answer through this tool (see ModelTool). */
  tool?: ModelTool;
  /** Mark the system prompt for prompt caching: for long, stable system prompts. */
  cacheSystem?: boolean;
  /** A longer budget than MODEL_TIMEOUT_MS, for calls with long answers. */
  timeoutMs?: number;
}

export interface ModelResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
  /** The input of the requested tool's call, when the model made one. */
  toolInput?: unknown;
  /** Why the model stopped ('end_turn', 'max_tokens', 'tool_use', 'refusal', ...), when known. */
  stopReason?: string | null;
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
  let clientPromise: Promise<Anthropic> | null = null;
  const getClient = (): Promise<Anthropic> =>
    (clientPromise ??= import('@anthropic-ai/sdk').then(
      ({ default: AnthropicCtor }) => new AnthropicCtor({ apiKey, timeout: MODEL_TIMEOUT_MS, maxRetries: 1 }),
    ));
  return {
    async complete(request) {
      const client = await getClient();
      const message = await client.messages.create(
        {
          model: request.model,
          max_tokens: request.maxTokens,
          system: request.cacheSystem
            ? [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }]
            : request.system,
          messages: [{ role: 'user', content: request.prompt }],
          ...(request.tool
            ? {
                tools: [
                  {
                    name: request.tool.name,
                    description: request.tool.description,
                    input_schema: request.tool.inputSchema as Anthropic.Tool.InputSchema,
                  },
                ],
                tool_choice: { type: 'auto' as const },
              }
            : {}),
        },
        request.timeoutMs ? { timeout: request.timeoutMs } : undefined,
      );
      const text = message.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
        .trim();
      const toolUse = request.tool
        ? message.content.find((block) => block.type === 'tool_use' && block.name === request.tool!.name)
        : undefined;
      return {
        text,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        ...(toolUse && toolUse.type === 'tool_use' ? { toolInput: toolUse.input } : {}),
        stopReason: message.stop_reason ?? null,
      };
    },
  };
};
