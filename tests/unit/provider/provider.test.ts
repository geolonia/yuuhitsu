import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createProvider } from "../../../src/provider/index.js";
import { StructuredOutputError } from "../../../src/provider/interface.js";
import type { AIProvider } from "../../../src/provider/interface.js";

describe("Provider Factory", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("should create a Claude provider when provider is 'claude'", () => {
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
    const provider = createProvider("claude", "claude-sonnet-4-5-20250929");
    expect(provider).toBeDefined();
    expect(provider.chat).toBeTypeOf("function");
    expect(provider.chatStream).toBeTypeOf("function");
  });

  it("should create a Gemini provider when provider is 'gemini'", () => {
    process.env.GOOGLE_API_KEY = "test-google-key";
    const provider = createProvider("gemini", "gemini-2.0-flash");
    expect(provider).toBeDefined();
    expect(provider.chat).toBeTypeOf("function");
    expect(provider.chatStream).toBeTypeOf("function");
  });

  it("should create an Ollama provider when provider is 'ollama'", () => {
    const provider = createProvider("ollama", "llama3.2");
    expect(provider).toBeDefined();
    expect(provider.chat).toBeTypeOf("function");
    expect(provider.chatStream).toBeTypeOf("function");
  });

  it("should throw error for unsupported provider", () => {
    expect(() => createProvider("openrouter" as any, "model")).toThrow(
      /unsupported provider/i
    );
  });

  it("should throw error when ANTHROPIC_API_KEY is missing for claude", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(() => createProvider("claude", "claude-sonnet-4-5-20250929")).toThrow(
      /ANTHROPIC_API_KEY/i
    );
  });

  it("should throw error when GOOGLE_API_KEY is missing for gemini", () => {
    delete process.env.GOOGLE_API_KEY;
    expect(() => createProvider("gemini", "gemini-2.0-flash")).toThrow(
      /GOOGLE_API_KEY/i
    );
  });

  it("should NOT require API key for ollama", () => {
    // Ollama is local — no API key needed
    expect(() => createProvider("ollama", "llama3.2")).not.toThrow();
  });
});

describe("Claude Adapter", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("should implement AIProvider interface", () => {
    const provider = createProvider("claude", "claude-sonnet-4-5-20250929");
    expect(provider).toHaveProperty("chat");
    expect(provider).toHaveProperty("chatStream");
  });

  it("should expose translateStructured method (structured output support)", () => {
    const provider = createProvider("claude", "claude-sonnet-4-5-20250929");
    expect(provider).toHaveProperty("translateStructured");
    expect(provider.translateStructured).toBeTypeOf("function");
  });
});

describe("Claude translateStructured — unit (mocked Anthropic SDK)", () => {
  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    vi.restoreAllMocks();
  });

  it("should call messages.create with tools and tool_choice forced to record_translations", async () => {
    const { ClaudeProvider } = await import("../../../src/provider/claude.js");
    const provider = new ClaudeProvider("claude-sonnet-4-6");

    const mockCreate = vi.fn().mockResolvedValue({
      content: [
        {
          type: "tool_use",
          name: "record_translations",
          input: {
            translations: [
              { id: 0, text: "こんにちは" },
              { id: 1, text: "世界" },
            ],
          },
        },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    // Spy on the internal client
    (provider as any).client = { messages: { create: mockCreate } };

    const result = await provider.translateStructured({
      segments: [
        { id: 0, text: "Hello" },
        { id: 1, text: "World" },
      ],
      systemPrompt: "Translate to Japanese.",
    });

    expect(mockCreate).toHaveBeenCalledOnce();
    const callArgs = mockCreate.mock.calls[0][0];
    expect(callArgs.tools).toBeDefined();
    expect(callArgs.tools[0].name).toBe("record_translations");
    expect(callArgs.tool_choice).toEqual({ type: "tool", name: "record_translations" });
    expect(result.translations).toHaveLength(2);
    expect(result.translations[0]).toEqual({ id: 0, text: "こんにちは" });
    expect(result.translations[1]).toEqual({ id: 1, text: "世界" });
    expect(result.usage.promptTokens).toBe(100);
    expect(result.usage.completionTokens).toBe(50);
  });

  it("should throw if no tool_use block is returned", async () => {
    const { ClaudeProvider } = await import("../../../src/provider/claude.js");
    const provider = new ClaudeProvider("claude-sonnet-4-6");

    (provider as any).client = {
      messages: {
        create: vi.fn().mockResolvedValue({
          content: [{ type: "text", text: "oops" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      },
    };

    await expect(
      provider.translateStructured({
        segments: [{ id: 0, text: "Hello" }],
        systemPrompt: "Translate.",
      })
    ).rejects.toThrow(/no tool_use block/);
  });

  it("should throw if translations field is missing from tool input", async () => {
    const { ClaudeProvider } = await import("../../../src/provider/claude.js");
    const provider = new ClaudeProvider("claude-sonnet-4-6");

    (provider as any).client = {
      messages: {
        create: vi.fn().mockResolvedValue({
          content: [{ type: "tool_use", name: "record_translations", input: {} }],
          stop_reason: "tool_use",
          usage: { input_tokens: 10, output_tokens: 5 },
        }),
      },
    };

    await expect(
      provider.translateStructured({
        segments: [{ id: 0, text: "Hello" }],
        systemPrompt: "Translate.",
      })
    ).rejects.toThrow(/translations field is missing/);
  });
});

describe("Claude translateStructured — malformed tool input (mocked Anthropic SDK)", () => {
  const usage = { input_tokens: 900, output_tokens: 16384 };

  beforeEach(() => {
    process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  });

  afterEach(() => {
    delete process.env.ANTHROPIC_API_KEY;
    vi.restoreAllMocks();
  });

  async function providerReturning(response: unknown) {
    const { ClaudeProvider } = await import("../../../src/provider/claude.js");
    const provider = new ClaudeProvider("claude-sonnet-4-6");
    (provider as any).client = {
      messages: { create: vi.fn().mockResolvedValue(response) },
    };
    return provider;
  }

  function toolUse(input: unknown, stopReason = "tool_use", u = { input_tokens: 10, output_tokens: 5 }) {
    return {
      content: [{ type: "tool_use", name: "record_translations", input }],
      stop_reason: stopReason,
      usage: u,
    };
  }

  const request = {
    segments: [
      { id: 0, text: "Hello" },
      { id: 1, text: "World!" },
    ],
    systemPrompt: "Translate.",
  };

  it("should report stop_reason, token counts, request size and input shape when translations is missing", async () => {
    const provider = await providerReturning(toolUse({}, "max_tokens", usage));

    const error = await provider.translateStructured(request).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StructuredOutputError);
    const { message, diagnostics } = error as StructuredOutputError;
    expect(message).toMatch(/translations field is missing or not an array/);
    expect(message).toContain("stop_reason: max_tokens");
    expect(message).toContain("max_tokens: 16384");
    expect(message).toContain("output_tokens: 16384");
    expect(message).toContain("input_tokens: 900");
    expect(message).toContain("segments: 2");
    expect(message).toContain("segment_chars: 11");
    expect(message).toContain("tool_input: {}");
    expect(message).toContain("cut off at max_tokens");
    expect(diagnostics).toEqual({
      stopReason: "max_tokens",
      maxTokens: 16384,
      inputTokens: 900,
      outputTokens: 16384,
      segments: 2,
      segmentChars: 11,
      toolInputShape: "{}",
    });
  });

  it("should describe the shape of an unexpected tool input without its full content", async () => {
    const longText = "x".repeat(500);
    const provider = await providerReturning(
      toolUse({ segments: [{ id: 0, text: longText }], note: longText, count: 1 })
    );

    const error = (await provider
      .translateStructured(request)
      .catch((e: unknown) => e)) as StructuredOutputError;

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error.message).toContain("stop_reason: tool_use");
    expect(error.message).toContain("tool_input: {segments: array(len=1), other_keys: 2}");
    expect(error.message).not.toContain("cut off at max_tokens");
    expect(error.message).not.toContain("xxx");
    expect(error.message).not.toContain("note");
  });

  it("should put no document content in the error: no string preview, no unknown key names", async () => {
    const secret = "CONFIDENTIAL quarterly figures";
    const provider = await providerReturning(
      toolUse({
        translations: secret,
        [secret]: 1,
        "Internal heading": { [secret]: secret },
      })
    );

    const error = (await provider
      .translateStructured(request)
      .catch((e: unknown) => e)) as StructuredOutputError;

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error.diagnostics.toolInputShape).toBe(
      `{translations: string(len=${secret.length}), other_keys: 2}`
    );
    for (const leaked of ["CONFIDENTIAL", "quarterly", "Internal", "heading"]) {
      expect(error.message).not.toContain(leaked);
    }
  });

  it("should class a string by its first character only", async () => {
    const { describeShape } = await import("../../../src/provider/claude.js");

    expect(describeShape('  [{"id":0,"text":"secret"')).toBe("string(len=26, looks like a JSON array)");
    expect(describeShape('{"translations":"secret"')).toBe("string(len=24, looks like a JSON object)");
    expect(describeShape("secret prose")).toBe("string(len=12)");
    expect(describeShape({ id: "secret", text: 5, secret: true })).toBe(
      "{id: string(len=6), text: number, other_keys: 1}"
    );
  });

  it("should throw StructuredOutputError when an entry has a string id", async () => {
    const provider = await providerReturning(
      toolUse({
        translations: [
          { id: 0, text: "こんにちは" },
          { id: "1", text: "世界！" },
        ],
      })
    );

    const error = (await provider
      .translateStructured(request)
      .catch((e: unknown) => e)) as StructuredOutputError;

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error.message).toContain(
      "translations entry 1 is not {id: integer, text: string} (got {id: string(len=1), text: string(len=3)})"
    );
    expect(error.message).not.toContain("世界");
    expect(error.diagnostics.inputTokens).toBe(10);
    expect(error.diagnostics.outputTokens).toBe(5);
  });

  it.each([
    ["a non-string text", [{ id: 0, text: 42 }]],
    ["a missing text", [{ id: 0 }]],
    ["a non-integer id", [{ id: 0.5, text: "a" }]],
    ["an entry that is not an object", ["こんにちは"]],
    ["a null entry", [null]],
  ])("should throw StructuredOutputError for %s", async (_name, translations) => {
    const provider = await providerReturning(toolUse({ translations }));

    await expect(provider.translateStructured(request)).rejects.toBeInstanceOf(
      StructuredOutputError
    );
  });

  it("should validate entries recovered from a JSON-encoded string too", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const provider = await providerReturning(
      toolUse({ translations: JSON.stringify([{ id: "0", text: "こんにちは" }]) })
    );

    await expect(provider.translateStructured(request)).rejects.toBeInstanceOf(
      StructuredOutputError
    );
  });

  it("should throw StructuredOutputError with diagnostics when there is no tool_use block", async () => {
    const provider = await providerReturning({
      content: [{ type: "text", text: "oops" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const error = (await provider
      .translateStructured(request)
      .catch((e: unknown) => e)) as StructuredOutputError;

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error.message).toMatch(/no tool_use block/);
    expect(error.message).toContain("stop_reason: end_turn");
    expect(error.message).toContain("tool_input: (no tool_use block)");
  });

  it("should recover translations given as a JSON-encoded string, and warn", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const translations = [
      { id: 0, text: "こんにちは" },
      { id: 1, text: "世界！" },
    ];
    const provider = await providerReturning(
      toolUse({ translations: JSON.stringify(translations) })
    );

    const result = await provider.translateStructured(request);

    expect(result.translations).toEqual(translations);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toContain("recovered translations from a JSON-encoded string");
    expect(warn.mock.calls[0][0]).toContain("stop_reason: tool_use");
  });

  it("should recover a JSON-encoded string that wraps the array in an object", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const translations = [{ id: 0, text: "こんにちは" }];
    const provider = await providerReturning(
      toolUse({ translations: JSON.stringify({ translations }) })
    );

    const result = await provider.translateStructured(request);

    expect(result.translations).toEqual(translations);
  });

  it("should not warn when translations is already an array", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const provider = await providerReturning(
      toolUse({ translations: [{ id: 0, text: "こんにちは" }] })
    );

    await provider.translateStructured(request);

    expect(warn).not.toHaveBeenCalled();
  });

  it("should reject a translations string that is not valid JSON (e.g. cut off)", async () => {
    const cutOff = JSON.stringify([{ id: 0, text: "こんにちは" }]).slice(0, 20);
    const provider = await providerReturning(
      toolUse({ translations: cutOff }, "max_tokens", usage)
    );

    const error = (await provider
      .translateStructured(request)
      .catch((e: unknown) => e)) as StructuredOutputError;

    expect(error).toBeInstanceOf(StructuredOutputError);
    expect(error.message).toContain("tool_input: {translations: string(len=20, looks like a JSON array)}");
    expect(error.message).not.toContain("こん");
    expect(error.message).toContain("stop_reason: max_tokens");
  });

  it("should reject a translations string whose JSON is not an array", async () => {
    const provider = await providerReturning(
      toolUse({ translations: JSON.stringify("just text") })
    );

    await expect(provider.translateStructured(request)).rejects.toBeInstanceOf(
      StructuredOutputError
    );
  });
});

describe("Gemini Adapter", () => {
  beforeEach(() => {
    process.env.GOOGLE_API_KEY = "test-google-key";
  });

  afterEach(() => {
    delete process.env.GOOGLE_API_KEY;
  });

  it("should implement AIProvider interface", () => {
    const provider = createProvider("gemini", "gemini-2.0-flash");
    expect(provider).toHaveProperty("chat");
    expect(provider).toHaveProperty("chatStream");
  });

  it("should NOT expose translateStructured (text mode fallback)", () => {
    const provider = createProvider("gemini", "gemini-2.0-flash");
    // Gemini uses text-mode JSON fallback — structured output not implemented
    expect(provider.translateStructured).toBeUndefined();
  });
});

describe("Ollama Adapter", () => {
  it("should implement AIProvider interface", () => {
    const provider = createProvider("ollama", "llama3.2");
    expect(provider).toHaveProperty("chat");
    expect(provider).toHaveProperty("chatStream");
  });

  it("should NOT expose translateStructured (text mode fallback)", () => {
    const provider = createProvider("ollama", "llama3.2");
    // Ollama uses text-mode JSON fallback — structured output not implemented
    expect(provider.translateStructured).toBeUndefined();
  });
});
