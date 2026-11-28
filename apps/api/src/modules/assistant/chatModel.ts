import { GoogleGenAI, type Content, type FunctionDeclaration } from '@google/genai';
import { AppError } from '../../lib/errors.js';
import { classifyFailure, toAppError } from '../voice/extractor.js';

/**
 * One reply from the chat model: text, and/or function calls it wants made. The model never
 * writes to the books: function calls are requests the server validates and runs (or refuses).
 */
export type ChatTurn = {
  text: string;
  functionCalls: { id?: string; name: string; args: Record<string, unknown> }[];
  /** The model's message as Gemini returns it, kept in the history. */
  content: Content;
};

export type ChatModel = {
  generate(input: {
    systemInstruction: string;
    contents: Content[];
    tools: FunctionDeclaration[];
  }): Promise<ChatTurn>;
};

/**
 * Regular (non-live) Gemini chat with function calling, on the same model and fallbacks as
 * voice commands. Quota, overload and network failures become safe RATE_LIMITED /
 * AI_UNAVAILABLE errors: the conversation is kept and the user can try again.
 */
export function createGeminiChatModel({
  apiKey,
  model,
  fallbackModels = [],
  timeoutMs = 20_000,
}: {
  apiKey: string;
  model: string;
  fallbackModels?: readonly string[];
  timeoutMs?: number;
}): ChatModel {
  const ai = new GoogleGenAI({ apiKey });
  const models = [model, ...fallbackModels.filter((m) => m && m !== model)];
  return {
    async generate({ systemInstruction, contents, tools }) {
      let last: unknown = null;
      for (const m of models) {
        try {
          const response = await ai.models.generateContent({
            model: m,
            contents,
            config: {
              systemInstruction,
              tools: [{ functionDeclarations: tools }],
              temperature: 0.3,
              abortSignal: AbortSignal.timeout(timeoutMs),
            },
          });
          const content = response.candidates?.[0]?.content ?? { role: 'model', parts: [] };
          return {
            text: response.text ?? '',
            functionCalls: (response.functionCalls ?? []).map((c) => ({
              ...(c.id && { id: c.id }),
              name: c.name ?? '',
              args: c.args ?? {},
            })),
            content: { role: 'model', parts: content.parts ?? [] },
          };
        } catch (error) {
          last = error;
          // Wrong key or configuration: another model will not help.
          if (classifyFailure(error) === 'auth') break;
        }
      }
      throw last instanceof AppError ? last : toAppError(last);
    },
  };
}
