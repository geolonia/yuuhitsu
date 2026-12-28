import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeFileSync, rmSync, readFileSync, mkdtempSync, existsSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { translateFile } from "../../../src/tasks/translate.js";
import { StructuredOutputError } from "../../../src/provider/interface.js";
import type {
  AIProvider,
  ChatRequest,
  ChatResponse,
  StructuredTranslateRequest,
  StructuredTranslateResponse,
} from "../../../src/provider/interface.js";

/** Marks the segment that makes every structured request holding it fail. */
const POISON = "POISON";

const USAGE = { promptTokens: 50, completionTokens: 100, totalTokens: 150 };
const CHAT_USAGE = { promptTokens: 7, completionTokens: 3, totalTokens: 10 };

function malformedError(stopReason = "tool_use"): StructuredOutputError {
  return new StructuredOutputError(
    `[yuuhitsu] ClaudeProvider.translateStructured: translations field is missing or not an array` +
      ` (stop_reason: ${stopReason}, tool_input: {translations: string(len=575, looks like a JSON array)})`,
    {
      stopReason,
      maxTokens: 16384,
      inputTokens: 100,
      outputTokens: 50,
      segments: 2,
      segmentChars: 20,
      toolInputShape: "{translations: string(len=575, looks like a JSON array)}",
    }
  );
}

function chatResponse(content: string, finishReason = "end_turn"): ChatResponse {
  return { content, model: "mock", usage: CHAT_USAGE, finishReason };
}

interface MockOptions {
  /** Structured answer for requests that hold no poisoned segment. */
  structured?: (req: StructuredTranslateRequest) => Promise<StructuredTranslateResponse>;
  /** Stop reason of the error thrown for a poisoned request. */
  poisonStopReason?: (req: StructuredTranslateRequest) => string;
  /** Plain-text answer (the last resort for a lone poisoned segment). */
  chat?: (req: ChatRequest) => Promise<ChatResponse>;
}

/**
 * A provider that is deterministic like Claude at temperature 0: a structured
 * request fails every time it contains a poisoned segment, whatever else is in
 * the batch, and succeeds otherwise.
 */
function createPoisonProvider(options: MockOptions = {}) {
  const structuredRequests: StructuredTranslateRequest[] = [];
  const chatRequests: ChatRequest[] = [];
  const provider: AIProvider = {
    chat: vi.fn().mockImplementation(async (req: ChatRequest) => {
      chatRequests.push(req);
      return options.chat ? options.chat(req) : chatResponse("毒抜きの訳");
    }),
    chatStream: vi.fn() as any,
    translateStructured: vi.fn().mockImplementation(async (req: StructuredTranslateRequest) => {
      structuredRequests.push(req);
      if (req.segments.some((s) => s.text.includes(POISON))) {
        throw malformedError(options.poisonStopReason?.(req));
      }
      if (options.structured) return options.structured(req);
      return {
        translations: req.segments.map((s) => ({ id: s.id, text: `訳${s.id}番` })),
        usage: USAGE,
      };
    }),
  };
  const idsOf = () => structuredRequests.map((r) => r.segments.map((s) => s.id));
  return { provider, structuredRequests, chatRequests, idsOf };
}

/** A heading (ID 0) and paragraphs (IDs 1..); `poisoned` IDs carry the marker. */
function documentWith(segments: number, poisoned: number[]): string {
  const text = (id: number) =>
    poisoned.includes(id) ? `Paragraph ${id} has the ${POISON} marker.` : `Paragraph ${id} is fine.`;
  const paragraphs = Array.from({ length: segments - 1 }, (_, i) => text(i + 1));
  return [`# ${poisoned.includes(0) ? `${POISON} title` : "Title"}`, ...paragraphs].join("\n\n") + "\n";
}

describe("translateBatch — malformed structured output", () => {
  let tempDir: string;
  let inputPath: string;
  let outputPath: string;
  let warn: ReturnType<typeof vi.spyOn>;

  const translate = (provider: AIProvider) =>
    translateFile({ provider, inputPath, outputPath, targetLang: "ja" });

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "yuuhitsu-malformed-test-"));
    inputPath = join(tempDir, "input.md");
    outputPath = join(tempDir, "output.md");
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe("a provider that fails for any batch containing a certain segment", () => {
    it("should split the batch in halves down to the failing segment and translate that one as plain text", async () => {
      writeFileSync(inputPath, documentWith(9, [6]));
      const { provider, chatRequests, idsOf } = createPoisonProvider();

      await translate(provider);

      // Halves only: every request that holds ID 6 fails, the others succeed.
      expect(idsOf()).toEqual([
        [0, 1, 2, 3, 4, 5, 6, 7, 8],
        [0, 1, 2, 3, 4],
        [5, 6, 7, 8],
        [5, 6],
        [5],
        [6],
        [7, 8],
      ]);
      // The lone failing segment goes out once, as plain text: no JSON around it.
      expect(chatRequests).toHaveLength(1);
      expect(chatRequests[0].messages.at(-1)).toEqual({
        role: "user",
        content: `Paragraph 6 has the ${POISON} marker.`,
      });
      expect(chatRequests[0].messages[0].role).toBe("system");
      expect(chatRequests[0].messages[0].content).toContain("plain text");

      const output = readFileSync(outputPath, "utf-8");
      expect(output).toContain("# 訳0番");
      for (const id of [1, 2, 3, 4, 5, 7, 8]) expect(output).toContain(`訳${id}番`);
      expect(output).toContain("毒抜きの訳");
      expect(output).not.toContain("Paragraph");
    });

    it("should never send an identical structured request twice", async () => {
      writeFileSync(inputPath, documentWith(21, [0, 13, 20]));
      const { provider, chatRequests, structuredRequests } = createPoisonProvider();

      await translate(provider);

      const sent = structuredRequests.map((r) => JSON.stringify(r));
      expect(new Set(sent).size).toBe(sent.length);
      expect(chatRequests.map((r) => r.messages.at(-1)!.content).sort()).toEqual(
        [`${POISON} title`, `Paragraph 13 has the ${POISON} marker.`, `Paragraph 20 has the ${POISON} marker.`].sort()
      );
      const output = readFileSync(outputPath, "utf-8");
      expect(output).not.toContain("Paragraph");
      expect(output).not.toContain(POISON);
    });

    it("should go straight to plain text for a batch of one segment, without repeating the request", async () => {
      writeFileSync(inputPath, `Only the ${POISON} paragraph.\n`);
      const { provider, chatRequests, idsOf } = createPoisonProvider();

      await translate(provider);

      expect(idsOf()).toEqual([[0]]);
      expect(chatRequests).toHaveLength(1);
      expect(readFileSync(outputPath, "utf-8")).toBe("毒抜きの訳\n");
    });

    it("should count the tokens of every request, failed and plain-text ones included", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider, idsOf } = createPoisonProvider();

      const result = await translate(provider);

      expect(idsOf()).toEqual([[0, 1, 2, 3], [0, 1], [2, 3], [2], [3]]);
      // 3 failed (100 in / 50 out), 2 succeeded (50 / 100), 1 plain text (7 / 3)
      expect(result.usage).toEqual({
        promptTokens: 3 * 100 + 2 * 50 + 7,
        completionTokens: 3 * 50 + 2 * 100 + 3,
        totalTokens: 3 * 150 + 2 * 150 + 10,
      });
    });

    it("should fail, not leave the segment untranslated, when the plain-text answer is empty", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider } = createPoisonProvider({ chat: async () => chatResponse("  \n") });

      const error = await translate(provider).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toContain("plain-text fallback returned no translation");
      expect(message).toContain("segment ID: 3");
      expect(message).not.toContain(POISON);
      expect(message).not.toContain("Paragraph");
      expect(existsSync(outputPath)).toBe(false);
    });

    it("should fail when the plain-text answer was cut off at max_tokens", async () => {
      writeFileSync(inputPath, documentWith(2, [1]));
      const { provider } = createPoisonProvider({
        chat: async () => chatResponse("途中まで", "max_tokens"),
      });

      await expect(translate(provider)).rejects.toThrow(
        /plain-text fallback output was cut off at max_tokens \(segment ID: 1,/
      );
      expect(existsSync(outputPath)).toBe(false);
    });

    it("should fail when the plain-text answer cannot be applied to the paragraph", async () => {
      writeFileSync(inputPath, documentWith(2, [1]));
      const { provider } = createPoisonProvider({
        chat: async () => chatResponse("```\n訳文\n```"),
      });

      await expect(translate(provider)).rejects.toThrow(/not a single paragraph/);
      expect(existsSync(outputPath)).toBe(false);
    });

    it("should pass on an error of the plain-text request", async () => {
      writeFileSync(inputPath, documentWith(2, [1]));
      const { provider } = createPoisonProvider({
        chat: async () => {
          throw new Error("529 overloaded_error");
        },
      });

      await expect(translate(provider)).rejects.toThrow(/529 overloaded_error/);
    });

    it("should keep document content out of warnings", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider } = createPoisonProvider();

      await translate(provider);

      const all = warn.mock.calls.map((call) => String(call[0]));
      for (const warning of all) {
        expect(warning).not.toContain(POISON);
        expect(warning).not.toContain("Paragraph");
      }
      // (The short mock translations also trigger the "may be truncated" warning.)
      const warnings = all.filter((w) => w.includes("malformed structured output"));
      expect(all.length - warnings.length).toBe(1);
      expect(warnings).toHaveLength(3);
      expect(warnings[0]).toContain("malformed structured output for 4 segments, splitting into 2 + 2");
      expect(warnings[0]).toContain("stop_reason: tool_use");
      expect(warnings[1]).toContain("malformed structured output for 2 segments, splitting into 1 + 1");
      expect(warnings[2]).toContain("malformed structured output for a single segment (ID: 3)");
      expect(warnings[2]).toContain("translating it as plain text");
    });
  });

  describe("unexpected IDs after a split", () => {
    it("should retry only the half that returned them, with that half's IDs in the correction", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      let hallucinated = false;
      const { provider, structuredRequests, idsOf } = createPoisonProvider({
        structured: async (req) => {
          const translations = req.segments.map((s) => ({ id: s.id, text: `訳${s.id}番` }));
          // The first answer for the half [0, 1] invents ID 2 (a real ID of the other half).
          if (!hallucinated && req.segments.length === 2 && req.segments[0].id === 0) {
            hallucinated = true;
            translations.push({ id: 2, text: "Hallucinated" });
          }
          return { translations, usage: USAGE };
        },
      });

      await translate(provider);

      expect(idsOf()).toEqual([[0, 1, 2, 3], [0, 1], [0, 1], [2, 3], [2], [3]]);
      expect(structuredRequests[1].systemPrompt).not.toContain("RETRY CORRECTION");
      expect(structuredRequests[2].systemPrompt).toContain("unexpected IDs: [2]");
      expect(structuredRequests[2].systemPrompt).toContain("ONLY the following IDs: [0, 1]");
      // The correction stays with its half.
      expect(structuredRequests[3].systemPrompt).not.toContain("RETRY CORRECTION");
      const output = readFileSync(outputPath, "utf-8");
      expect(output).not.toContain("Hallucinated");
      expect(output).toContain("訳2番");
    });

    it("should give each half its own retry budget and fail when the IDs persist", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider, idsOf, chatRequests } = createPoisonProvider({
        structured: async (req) => ({
          translations: [
            ...req.segments.map((s) => ({ id: s.id, text: "翻訳" })),
            { id: 999, text: "Hallucinated" },
          ],
          usage: USAGE,
        }),
      });

      await expect(translate(provider)).rejects.toThrow(
        /unexpected IDs in response after 3 retries \(IDs: 999\)/
      );
      // 1 malformed, then the first half: 1 try + 3 ID retries.
      expect(idsOf()).toEqual([[0, 1, 2, 3], [0, 1], [0, 1], [0, 1], [0, 1]]);
      expect(chatRequests).toHaveLength(0);
    });
  });

  describe("errors that are not split", () => {
    it("should not split or retry when the output was cut off at max_tokens", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider, idsOf, chatRequests } = createPoisonProvider({
        poisonStopReason: () => "max_tokens",
      });

      const error = await translate(provider).catch((e: unknown) => e);

      expect(idsOf()).toEqual([[0, 1, 2, 3]]);
      expect(chatRequests).toHaveLength(0);
      expect(error).toBeInstanceOf(StructuredOutputError);
      expect((error as Error).message).toContain("stop_reason: max_tokens");
      expect(warn).not.toHaveBeenCalled();
    });

    it("should stop when a half is cut off at max_tokens", async () => {
      writeFileSync(inputPath, documentWith(4, [3]));
      const { provider, idsOf, chatRequests } = createPoisonProvider({
        poisonStopReason: (req) => (req.segments.length === 2 ? "max_tokens" : "tool_use"),
      });

      const error = await translate(provider).catch((e: unknown) => e);

      expect(idsOf()).toEqual([[0, 1, 2, 3], [0, 1], [2, 3]]);
      expect(chatRequests).toHaveLength(0);
      expect(error).toBeInstanceOf(StructuredOutputError);
      expect(existsSync(outputPath)).toBe(false);
    });

    it("should not split on errors that are not malformed structured output", async () => {
      writeFileSync(inputPath, documentWith(4, []));
      const { provider, idsOf, chatRequests } = createPoisonProvider({
        structured: async () => {
          throw new Error("401 authentication_error");
        },
      });

      await expect(translate(provider)).rejects.toThrow(/401 authentication_error/);
      expect(idsOf()).toEqual([[0, 1, 2, 3]]);
      expect(chatRequests).toHaveLength(0);
    });
  });
});
