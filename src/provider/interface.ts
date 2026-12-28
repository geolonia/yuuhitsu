export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
}

export interface ChatResponse {
  content: string;
  model: string;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  finishReason: string;
}

export interface StreamChunk {
  content: string;
  done: boolean;
}

/** Request for structured output translation (tool_use path). */
export interface StructuredTranslateRequest {
  segments: Array<{ id: number; text: string }>;
  systemPrompt: string;
  model?: string;
  maxTokens?: number;
}

/** Response from structured output translation. */
export interface StructuredTranslateResponse {
  translations: Array<{ id: number; text: string }>;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/** Diagnostics attached to a malformed structured output response. */
export interface StructuredOutputDiagnostics {
  /** Provider stop reason (e.g. "tool_use", "max_tokens"), or null if unknown. */
  stopReason: string | null;
  /** max_tokens sent with the request. */
  maxTokens: number;
  inputTokens: number;
  outputTokens: number;
  /** Number of segments in the request. */
  segments: number;
  /** Total characters of segment text in the request. */
  segmentChars: number;
  /** Shape of the tool input (keys, types, sizes) — never the full content. */
  toolInputShape: string;
}

/**
 * The provider answered, but not in the shape the structured output schema
 * requires (no tool call, or a tool input without a usable `translations`
 * array). At temperature 0 the same request gives the same answer again, so
 * callers recover with a different request (e.g. fewer segments), not a retry.
 */
export class StructuredOutputError extends Error {
  public readonly diagnostics: StructuredOutputDiagnostics;

  constructor(message: string, diagnostics: StructuredOutputDiagnostics) {
    super(message);
    this.name = "StructuredOutputError";
    this.diagnostics = diagnostics;
  }
}

export interface AIProvider {
  chat(request: ChatRequest): Promise<ChatResponse>;
  chatStream(request: ChatRequest): AsyncIterable<StreamChunk>;
  /**
   * Structured output translation via provider-native JSON schema enforcement.
   * Optional: implemented by Claude. Gemini and Ollama fall back to text mode.
   */
  translateStructured?(
    request: StructuredTranslateRequest
  ): Promise<StructuredTranslateResponse>;
}
