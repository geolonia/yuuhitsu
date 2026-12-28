import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GeminiProvider } from "../../../src/provider/gemini.js";
import type { ChatRequest } from "../../../src/provider/interface.js";

/**
 * These tests do NOT mock @google/genai. They stub global fetch, so the real
 * SDK builds the HTTP request and parses the HTTP response. A breaking change
 * in the SDK (endpoint, wire field names, response accessors, SSE parsing)
 * therefore fails here.
 */

const API_KEY = "test-google-key";
const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

interface CapturedCall {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: any;
}

type FetchHandler = (call: CapturedCall) => Response | Promise<Response>;

let calls: CapturedCall[];

function stubFetch(handler: FetchHandler): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const call: CapturedCall = {
        url: String(input),
        method: init?.method,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      };
      calls.push(call);
      return handler(call);
    })
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Build an SSE response whose body is delivered in the given raw pieces. */
function sseResponse(pieces: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) {
        controller.enqueue(encoder.encode(piece));
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function sseEvent(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\r\n\r\n`;
}

function textCandidate(text: string, finishReason?: string) {
  return {
    content: { role: "model", parts: [{ text }] },
    ...(finishReason ? { finishReason } : {}),
  };
}

const apiError = {
  error: { code: 400, message: "API key not valid", status: "INVALID_ARGUMENT" },
};

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) {
    out.push(item);
  }
  return out;
}

describe("GeminiProvider (HTTP level, real @google/genai SDK)", () => {
  beforeEach(() => {
    calls = [];
    vi.stubEnv("GOOGLE_API_KEY", API_KEY);
    // Keep the SDK on the Gemini Developer API whatever the developer's shell has set.
    vi.stubEnv("GEMINI_API_KEY", undefined);
    vi.stubEnv("GOOGLE_GENAI_USE_VERTEXAI", undefined);
    vi.stubEnv("GOOGLE_GENAI_USE_ENTERPRISE", undefined);
    vi.stubEnv("GOOGLE_GEMINI_BASE_URL", undefined);
    vi.stubEnv("GOOGLE_VERTEX_BASE_URL", undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const fullRequest: ChatRequest = {
    model: "",
    messages: [
      { role: "system", content: "You are a translator." },
      { role: "user", content: "Hello" },
      { role: "assistant", content: "こんにちは" },
      { role: "user", content: "Thanks" },
    ],
    temperature: 0,
    maxTokens: 256,
  };

  const expectedFullBody = {
    contents: [
      { role: "user", parts: [{ text: "Hello" }] },
      { role: "model", parts: [{ text: "こんにちは" }] },
      { role: "user", parts: [{ text: "Thanks" }] },
    ],
    systemInstruction: {
      role: "user",
      parts: [{ text: "You are a translator." }],
    },
    generationConfig: { temperature: 0, maxOutputTokens: 256 },
  };

  describe("chat", () => {
    it("sends a generateContent request with the API key header", async () => {
      stubFetch(() => jsonResponse({ candidates: [textCandidate("ok", "STOP")] }));

      await new GeminiProvider("gemini-2.0-flash").chat(fullRequest);

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(`${BASE}/gemini-2.0-flash:generateContent`);
      expect(calls[0].method).toBe("POST");
      expect(calls[0].headers.get("x-goog-api-key")).toBe(API_KEY);
      expect(calls[0].headers.get("content-type")).toBe("application/json");
      // The key must travel in the header only, never in the URL.
      expect(calls[0].url).not.toContain(API_KEY);
    });

    it("sends system instruction, temperature and maxOutputTokens together", async () => {
      stubFetch(() => jsonResponse({ candidates: [textCandidate("ok", "STOP")] }));

      await new GeminiProvider("gemini-2.0-flash").chat(fullRequest);

      expect(calls[0].body).toEqual(expectedFullBody);
    });

    it("omits systemInstruction and generationConfig when not requested", async () => {
      stubFetch(() => jsonResponse({ candidates: [textCandidate("ok", "STOP")] }));

      await new GeminiProvider("gemini-2.0-flash").chat({
        model: "",
        messages: [{ role: "user", content: "Hello" }],
      });

      expect(calls[0].body).toEqual({
        contents: [{ role: "user", parts: [{ text: "Hello" }] }],
      });
    });

    it("uses request.model over the constructor model", async () => {
      stubFetch(() => jsonResponse({ candidates: [textCandidate("ok", "STOP")] }));

      const response = await new GeminiProvider("gemini-2.0-flash").chat({
        model: "gemini-2.5-pro",
        messages: [{ role: "user", content: "Hello" }],
      });

      expect(calls[0].url).toBe(`${BASE}/gemini-2.5-pro:generateContent`);
      expect(response.model).toBe("gemini-2.5-pro");
    });

    it("parses text, usage and finish reason from the response", async () => {
      stubFetch(() =>
        jsonResponse({
          candidates: [textCandidate("Bonjour", "STOP")],
          usageMetadata: {
            promptTokenCount: 5,
            candidatesTokenCount: 7,
            totalTokenCount: 12,
          },
          modelVersion: "gemini-2.0-flash-001",
        })
      );

      const response = await new GeminiProvider("gemini-2.0-flash").chat(fullRequest);

      expect(response).toEqual({
        content: "Bonjour",
        model: "gemini-2.0-flash",
        usage: { promptTokens: 5, completionTokens: 7, totalTokens: 12 },
        finishReason: "STOP",
      });
    });

    it("concatenates text parts and leaves out thought parts", async () => {
      stubFetch(() =>
        jsonResponse({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  { text: "internal reasoning", thought: true },
                  { text: "Hello, " },
                  { text: "world" },
                ],
              },
              finishReason: "MAX_TOKENS",
            },
          ],
        })
      );

      const response = await new GeminiProvider("gemini-2.0-flash").chat(fullRequest);

      expect(response.content).toBe("Hello, world");
      expect(response.finishReason).toBe("MAX_TOKENS");
    });

    it("falls back to empty content, zero usage and 'unknown' when the prompt is blocked", async () => {
      stubFetch(() => jsonResponse({ promptFeedback: { blockReason: "SAFETY" } }));

      const response = await new GeminiProvider("gemini-2.0-flash").chat(fullRequest);

      expect(response).toEqual({
        content: "",
        model: "gemini-2.0-flash",
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        finishReason: "unknown",
      });
    });

    it("rejects with the API error on a non-2xx response, without retrying", async () => {
      stubFetch(() => jsonResponse(apiError, 400));

      await expect(
        new GeminiProvider("gemini-2.0-flash").chat(fullRequest)
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("API key not valid"),
      });
      expect(calls).toHaveLength(1);
    });
  });

  describe("chatStream", () => {
    it("sends a streamGenerateContent SSE request with the same body as chat", async () => {
      stubFetch(() => sseResponse([sseEvent({ candidates: [textCandidate("ok", "STOP")] })]));

      await collect(new GeminiProvider("gemini-2.0-flash").chatStream(fullRequest));

      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(
        `${BASE}/gemini-2.0-flash:streamGenerateContent?alt=sse`
      );
      expect(calls[0].method).toBe("POST");
      expect(calls[0].headers.get("x-goog-api-key")).toBe(API_KEY);
      expect(calls[0].body).toEqual(expectedFullBody);
    });

    it("yields one chunk per SSE event and ends with a done chunk", async () => {
      stubFetch(() =>
        sseResponse([
          sseEvent({ candidates: [textCandidate("Hel")] }),
          sseEvent({ candidates: [textCandidate("lo")] }),
          sseEvent({
            candidates: [textCandidate("!", "STOP")],
            usageMetadata: {
              promptTokenCount: 1,
              candidatesTokenCount: 3,
              totalTokenCount: 4,
            },
          }),
        ])
      );

      const chunks = await collect(
        new GeminiProvider("gemini-2.0-flash").chatStream(fullRequest)
      );

      expect(chunks).toEqual([
        { content: "Hel", done: false },
        { content: "lo", done: false },
        { content: "!", done: false },
        { content: "", done: true },
      ]);
    });

    it("reassembles SSE events split across network chunks, including multi-byte text", async () => {
      const stream =
        sseEvent({ candidates: [textCandidate("こんにちは")] }) +
        sseEvent({ candidates: [textCandidate("世界", "STOP")] });
      const bytes = new TextEncoder().encode(stream);
      // Cut the byte stream at arbitrary offsets, some inside a UTF-8 sequence.
      const cuts = [0, 7, 52, 53, 54, 90, bytes.length];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < cuts.length - 1; i++) {
            controller.enqueue(bytes.slice(cuts[i], cuts[i + 1]));
          }
          controller.close();
        },
      });
      stubFetch(
        () =>
          new Response(body, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          })
      );

      const chunks = await collect(
        new GeminiProvider("gemini-2.0-flash").chatStream(fullRequest)
      );

      expect(chunks).toEqual([
        { content: "こんにちは", done: false },
        { content: "世界", done: false },
        { content: "", done: true },
      ]);
    });

    it("skips events that carry no text", async () => {
      stubFetch(() =>
        sseResponse([
          sseEvent({ candidates: [textCandidate("Hi")] }),
          sseEvent({
            candidates: [
              { content: { role: "model", parts: [{ text: "thinking", thought: true }] } },
            ],
          }),
          sseEvent({
            candidates: [{ finishReason: "STOP" }],
            usageMetadata: { totalTokenCount: 2 },
          }),
        ])
      );

      const chunks = await collect(
        new GeminiProvider("gemini-2.0-flash").chatStream(fullRequest)
      );

      expect(chunks).toEqual([
        { content: "Hi", done: false },
        { content: "", done: true },
      ]);
    });

    it("rejects with the API error on a non-2xx response", async () => {
      stubFetch(() => jsonResponse(apiError, 400));

      await expect(
        collect(new GeminiProvider("gemini-2.0-flash").chatStream(fullRequest))
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining("API key not valid"),
      });
      expect(calls).toHaveLength(1);
    });
  });
});
