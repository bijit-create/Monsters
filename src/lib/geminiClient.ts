// Browser-side stand-in for the @google/genai SDK. It never holds an API key;
// every call is forwarded to the Vercel serverless function at /api/gemini,
// which holds GEMINI_API_KEY and talks to Google.
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';

// Plain-object shape of the SDK's GenerateContentResponse after JSON transport.
// `text` and `functionCalls` are copied from the SDK getters by the server.
export type GenerateContentResult = Omit<GenerateContentResponse, 'text' | 'functionCalls'> & {
  text: string | null;
  functionCalls: GenerateContentResponse['functionCalls'] | null;
};

const ENDPOINT = '/api/gemini';

async function callGemini<T>(method: string, params: unknown): Promise<T> {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `Gemini request failed (HTTP ${response.status}).`;
    throw new Error(message);
  }

  return payload as T;
}

export const ai = {
  models: {
    generateContent(params: GenerateContentParameters): Promise<GenerateContentResult> {
      return callGemini<GenerateContentResult>('generateContent', params);
    },
  },
};
