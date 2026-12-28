import Anthropic from "@anthropic-ai/sdk";
import { StructuredOutputError } from "./interface.js";
import type {
  AIProvider,
  ChatRequest,
  ChatResponse,
  StreamChunk,
  StructuredOutputDiagnostics,
  StructuredTranslateRequest,
  StructuredTranslateResponse,
} from "./interface.js";

const TRANSLATION_TOOL_NAME = "record_translations";

const DEBUG_RAW_STRUCTURED_LOG =
  process.env.YUUHITSU_DEBUG_RAW_STRUCTURED === "1";
const MAX_DEBUG_LOG_CHARS = 4000;

function safeDebugPayload(value: unknown): string {
  const raw = JSON.stringify(value);
  return raw.length > MAX_DEBUG_LOG_CHARS
    ? raw.slice(0, MAX_DEBUG_LOG_CHARS) + "...[truncated]"
    : raw;
}

const SHAPE_PREVIEW_CHARS = 40;
const SHAPE_MAX_KEYS = 8;

/**
 * Describe the shape of a value (keys, types, sizes) without its content, so
 * the description is safe to put in an error message. A string gets a short
 * preview of its start: it tells "JSON-encoded array" apart from prose.
 */
export function describeShape(value: unknown, depth = 0): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `array(len=${value.length})`;
  if (typeof value === "string") {
    const preview = JSON.stringify(value.slice(0, SHAPE_PREVIEW_CHARS));
    return `string(len=${value.length}, starts=${preview})`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (depth > 0) return `object(keys=${entries.length})`;
    const shown = entries
      .slice(0, SHAPE_MAX_KEYS)
      .map(([key, v]) => `${key}: ${describeShape(v, depth + 1)}`);
    if (entries.length > SHAPE_MAX_KEYS) shown.push("...");
    return `{${shown.join(", ")}}`;
  }
  return typeof value;
}

function formatDiagnostics(d: StructuredOutputDiagnostics): string {
  const truncated =
    d.stopReason === "max_tokens"
      ? " — output was cut off at max_tokens, so the tool input is incomplete"
      : "";
  return (
    `(stop_reason: ${d.stopReason}, max_tokens: ${d.maxTokens},` +
    ` output_tokens: ${d.outputTokens}, input_tokens: ${d.inputTokens},` +
    ` segments: ${d.segments}, segment_chars: ${d.segmentChars},` +
    ` tool_input: ${d.toolInputShape})${truncated}`
  );
}

type TranslationList = Array<{ id: number; text: string }>;

/**
 * Read the `translations` array from a tool input.
 *
 * Besides the shape the schema asks for, accept `translations` given as a
 * JSON-encoded string of that array (or of an object that holds it): the
 * content is complete and only the encoding differs. Anything else is
 * rejected (null). Entry types are checked by the caller.
 */
export function normalizeTranslations(
  input: unknown
): { translations: TranslationList; recoveredFrom?: string } | null {
  if (typeof input !== "object" || input === null) return null;
  const value = (input as { translations?: unknown }).translations;
  if (Array.isArray(value)) return { translations: value as TranslationList };
  if (typeof value !== "string") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (Array.isArray(parsed)) {
    return { translations: parsed as TranslationList, recoveredFrom: "a JSON-encoded string" };
  }
  const nested =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { translations?: unknown }).translations
      : undefined;
  if (Array.isArray(nested)) {
    return {
      translations: nested as TranslationList,
      recoveredFrom: "a JSON-encoded string of an object",
    };
  }
  return null;
}

const TRANSLATION_TOOL: Anthropic.Tool = {
  name: TRANSLATION_TOOL_NAME,
  description: "Record the translated text segments in structured JSON format",
  input_schema: {
    type: "object",
    properties: {
      translations: {
        type: "array",
        items: {
          type: "object",
          properties: {
            id: { type: "integer", description: "Segment ID (must match input ID exactly)" },
            text: { type: "string", description: "Translated text for this segment" },
          },
          required: ["id", "text"],
        },
        description: "Translated segments — one entry per input segment, ID must match",
      },
    },
    required: ["translations"],
  },
};

export class ClaudeProvider implements AIProvider {
  private client: Anthropic;
  private model: string;

  constructor(model: string) {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY environment variable is not set. " +
          "Get your API key at https://console.anthropic.com/settings/keys"
      );
    }
    this.client = new Anthropic({ apiKey });
    this.model = model;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const systemMessage = request.messages.find((m) => m.role === "system");
    const userMessages = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

    const response = await this.client.messages.create({
      model: request.model || this.model,
      max_tokens: request.maxTokens ?? 16384,
      temperature: request.temperature ?? 0,
      ...(systemMessage ? { system: systemMessage.content } : {}),
      messages: userMessages,
    });

    const textBlock = response.content.find((b) => b.type === "text");
    return {
      content: textBlock?.text ?? "",
      model: response.model,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens:
          response.usage.input_tokens + response.usage.output_tokens,
      },
      finishReason: response.stop_reason ?? "unknown",
    };
  }

  async *chatStream(request: ChatRequest): AsyncIterable<StreamChunk> {
    const systemMessage = request.messages.find((m) => m.role === "system");
    const userMessages = request.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

    const stream = this.client.messages.stream({
      model: request.model || this.model,
      max_tokens: request.maxTokens ?? 16384,
      temperature: request.temperature ?? 0,
      ...(systemMessage ? { system: systemMessage.content } : {}),
      messages: userMessages,
    });

    for await (const event of stream) {
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        yield { content: event.delta.text, done: false };
      }
    }
    yield { content: "", done: true };
  }

  /**
   * Translate segments using Anthropic tool_use (structured output).
   * Forces Claude to return a JSON object matching the translation schema —
   * no prose wrapping, no schema deviations.
   */
  async translateStructured(
    request: StructuredTranslateRequest
  ): Promise<StructuredTranslateResponse> {
    const maxTokens = request.maxTokens ?? 16384;
    const response = await this.client.messages.create({
      model: request.model || this.model,
      max_tokens: maxTokens,
      temperature: 0,
      system: request.systemPrompt,
      messages: [
        {
          role: "user",
          content: JSON.stringify({ segments: request.segments }),
        },
      ],
      tools: [TRANSLATION_TOOL],
      tool_choice: { type: "tool", name: TRANSLATION_TOOL_NAME },
    });

    const toolUseBlock = response.content.find(
      (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
    );
    const diagnostics: StructuredOutputDiagnostics = {
      stopReason: response.stop_reason ?? null,
      maxTokens,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
      segments: request.segments.length,
      segmentChars: request.segments.reduce((sum, s) => sum + s.text.length, 0),
      toolInputShape: toolUseBlock ? describeShape(toolUseBlock.input) : "(no tool_use block)",
    };

    if (!toolUseBlock) {
      if (DEBUG_RAW_STRUCTURED_LOG) {
        console.error(
          `[yuuhitsu] ClaudeProvider.translateStructured: no tool_use block in response` +
            ` (stop_reason: ${response.stop_reason})` +
            ` raw response content: ${safeDebugPayload(response.content)}`
        );
      }
      throw new StructuredOutputError(
        `[yuuhitsu] ClaudeProvider.translateStructured: no tool_use block in response` +
          ` ${formatDiagnostics(diagnostics)}`,
        diagnostics
      );
    }

    const normalized = normalizeTranslations(toolUseBlock.input);
    if (!normalized) {
      if (DEBUG_RAW_STRUCTURED_LOG) {
        console.error(
          `[yuuhitsu] ClaudeProvider.translateStructured: translations field is missing or not an array.` +
            ` raw tool_use input: ${safeDebugPayload(toolUseBlock.input)}`
        );
      }
      throw new StructuredOutputError(
        `[yuuhitsu] ClaudeProvider.translateStructured: translations field is missing or not an array` +
          ` ${formatDiagnostics(diagnostics)}`,
        diagnostics
      );
    }
    if (normalized.recoveredFrom) {
      console.warn(
        `[yuuhitsu] ClaudeProvider.translateStructured: recovered translations from ${normalized.recoveredFrom}` +
          ` ${formatDiagnostics(diagnostics)}`
      );
    }

    return {
      translations: normalized.translations,
      usage: {
        promptTokens: response.usage.input_tokens,
        completionTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
    };
  }
}
