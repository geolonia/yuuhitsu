import { GoogleGenAI } from "@google/genai";
import type {
  GenerateContentConfig,
  GenerateContentParameters,
} from "@google/genai";
import type {
  AIProvider,
  ChatRequest,
  ChatResponse,
  StreamChunk,
} from "./interface.js";

export class GeminiProvider implements AIProvider {
  private client: GoogleGenAI;
  private model: string;

  constructor(model: string) {
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      throw new Error(
        "GOOGLE_API_KEY environment variable is not set. " +
          "Get your API key at https://aistudio.google.com/apikey"
      );
    }
    this.client = new GoogleGenAI({ apiKey });
    this.model = model;
  }

  /**
   * Build the generateContent parameters shared by chat and chatStream.
   * All generation options go into a single `config` object: spreading
   * several `{ config: ... }` objects would keep only the last one.
   */
  private buildParams(request: ChatRequest): GenerateContentParameters {
    const systemMessage = request.messages.find((m) => m.role === "system");
    const userMessages = request.messages.filter((m) => m.role !== "system");

    const contents = userMessages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

    const config: GenerateContentConfig = {};
    if (systemMessage) {
      config.systemInstruction = systemMessage.content;
    }
    if (request.temperature !== undefined) {
      config.temperature = request.temperature;
    }
    if (request.maxTokens) {
      config.maxOutputTokens = request.maxTokens;
    }

    return {
      model: request.model || this.model,
      contents,
      ...(Object.keys(config).length > 0 ? { config } : {}),
    };
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const response = await this.client.models.generateContent(
      this.buildParams(request)
    );

    const text = response.text ?? "";
    const usage = response.usageMetadata;

    return {
      content: text,
      model: request.model || this.model,
      usage: {
        promptTokens: usage?.promptTokenCount ?? 0,
        completionTokens: usage?.candidatesTokenCount ?? 0,
        totalTokens: usage?.totalTokenCount ?? 0,
      },
      finishReason: response.candidates?.[0]?.finishReason ?? "unknown",
    };
  }

  async *chatStream(request: ChatRequest): AsyncIterable<StreamChunk> {
    const response = await this.client.models.generateContentStream(
      this.buildParams(request)
    );

    for await (const chunk of response) {
      const text = chunk.text ?? "";
      if (text) {
        yield { content: text, done: false };
      }
    }
    yield { content: "", done: true };
  }
}
