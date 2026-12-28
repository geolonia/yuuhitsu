import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeFileSync, rmSync, readFileSync, mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { translateFile } from "../../../src/tasks/translate.js";
import { StructuredOutputError } from "../../../src/provider/interface.js";
import type {
  AIProvider,
  StructuredTranslateRequest,
  StructuredTranslateResponse,
} from "../../../src/provider/interface.js";

function createStructuredMockProvider(
  handler: (req: StructuredTranslateRequest) => Promise<StructuredTranslateResponse>
): AIProvider {
  return {
    chat: vi.fn(),
    chatStream: vi.fn() as any,
    translateStructured: vi.fn().mockImplementation(handler),
  };
}

function malformedError(stopReason = "tool_use"): StructuredOutputError {
  return new StructuredOutputError(
    `[yuuhitsu] ClaudeProvider.translateStructured: translations field is missing or not an array (stop_reason: ${stopReason})`,
    {
      stopReason,
      maxTokens: 16384,
      inputTokens: 100,
      outputTokens: 50,
      segments: 2,
      segmentChars: 20,
      toolInputShape: "{}",
    }
  );
}

const USAGE = { promptTokens: 50, completionTokens: 100, totalTokens: 150 };

describe("translateBatch — retry on malformed structured output", () => {
  let tempDir: string;
  let inputPath: string;
  let outputPath: string;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "yuuhitsu-malformed-test-"));
    inputPath = join(tempDir, "input.md");
    outputPath = join(tempDir, "output.md");
    writeFileSync(inputPath, "# Hello\n\nFirst paragraph.\n");
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("should retry the batch and succeed when a later attempt is well-formed", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async (req) => {
      calls++;
      if (calls <= 2) throw malformedError();
      return {
        translations: req.segments.map((s) => ({
          id: s.id,
          text: s.text === "First paragraph." ? "最初の段落。" : "こんにちは",
        })),
        usage: USAGE,
      };
    });

    await translateFile({ provider, inputPath, outputPath, targetLang: "ja" });

    expect(calls).toBe(3);
    const output = readFileSync(outputPath, "utf-8");
    expect(output).toContain("# こんにちは");
    expect(output).toContain("最初の段落。");
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain("malformed structured output, retrying (attempt 1/2)");
    expect(warn.mock.calls[0][0]).toContain("stop_reason: tool_use");
  });

  it("should give up after 2 retries and throw the provider error with its diagnostics", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async () => {
      calls++;
      throw malformedError();
    });

    const error = await translateFile({
      provider,
      inputPath,
      outputPath,
      targetLang: "ja",
    }).catch((e: unknown) => e);

    expect(calls).toBe(3);
    expect(error).toBeInstanceOf(StructuredOutputError);
    expect((error as Error).message).toContain("translations field is missing or not an array");
    expect((error as Error).message).toContain("stop_reason: tool_use");
  });

  it("should not retry when the output was cut off at max_tokens", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async () => {
      calls++;
      throw malformedError("max_tokens");
    });

    const error = await translateFile({
      provider,
      inputPath,
      outputPath,
      targetLang: "ja",
    }).catch((e: unknown) => e);

    expect(calls).toBe(1);
    expect(error).toBeInstanceOf(StructuredOutputError);
    expect((error as Error).message).toContain("stop_reason: max_tokens");
    expect(warn).not.toHaveBeenCalled();
  });

  it("should count the tokens of failed malformed attempts in the usage", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async (req) => {
      calls++;
      if (calls <= 2) throw malformedError(); // 100 in / 50 out each
      return {
        translations: req.segments.map((s) => ({ id: s.id, text: "翻訳" })),
        usage: USAGE,
      };
    });

    const result = await translateFile({ provider, inputPath, outputPath, targetLang: "ja" });

    expect(calls).toBe(3);
    expect(result.usage).toEqual({
      promptTokens: 100 + 100 + 50,
      completionTokens: 50 + 50 + 100,
      totalTokens: 150 + 150 + 150,
    });
  });

  it("should not retry errors that are not malformed structured output", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async () => {
      calls++;
      throw new Error("401 authentication_error");
    });

    await expect(
      translateFile({ provider, inputPath, outputPath, targetLang: "ja" })
    ).rejects.toThrow(/401 authentication_error/);
    expect(calls).toBe(1);
  });

  it("should keep the unexpected-ID retry budget separate from malformed retries", async () => {
    let calls = 0;
    const provider = createStructuredMockProvider(async (req) => {
      calls++;
      if (calls === 1) throw malformedError();
      // After the malformed attempt, unexpected IDs persist: 1 try + 3 ID retries.
      return {
        translations: [
          ...req.segments.map((s) => ({ id: s.id, text: "翻訳" })),
          { id: 999, text: "Hallucinated" },
        ],
        usage: USAGE,
      };
    });

    await expect(
      translateFile({ provider, inputPath, outputPath, targetLang: "ja" })
    ).rejects.toThrow(/unexpected IDs in response after 3 retries/);
    expect(calls).toBe(5);
  });
});
