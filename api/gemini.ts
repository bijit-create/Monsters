// Vercel serverless function that proxies Gemini calls so the API key never
// reaches the browser. The client (src/lib/geminiClient.ts) POSTs
// { method, params } and this handler forwards it to the Google GenAI SDK.
import { GoogleGenAI } from '@google/genai';

type ReqLike = {
  method?: string;
  body?: unknown;
};

type ResLike = {
  status: (code: number) => ResLike;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
};

// Only the SDK methods the client actually uses are allowed through.
const ALLOWED_METHODS = ['generateContent'] as const;
type AllowedMethod = (typeof ALLOWED_METHODS)[number];

function isAllowedMethod(value: unknown): value is AllowedMethod {
  return typeof value === 'string' && (ALLOWED_METHODS as readonly string[]).includes(value);
}

function parseBody(body: unknown): Record<string, unknown> | null {
  if (body == null) return null;
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof body === 'object' ? (body as Record<string, unknown>) : null;
}

export default async function handler(req: ReqLike, res: ResLike) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ error: 'Method not allowed. Use POST.' });
    return;
  }

  const body = parseBody(req.body);
  if (!body) {
    res.status(400).json({ error: 'Request body must be JSON: { method, params }.' });
    return;
  }

  const { method, params } = body;
  if (!isAllowedMethod(method)) {
    res.status(400).json({ error: `Unsupported method. Allowed: ${ALLOWED_METHODS.join(', ')}.` });
    return;
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    res.status(400).json({ error: 'params must be an object.' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEY_1;
  if (!apiKey) {
    res.status(500).json({ error: 'Server is missing GEMINI_API_KEY. Set it in the Vercel project environment variables.' });
    return;
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent(params as Parameters<typeof ai.models.generateContent>[0]);

    // `.text` and `.functionCalls` are getters on the SDK response class and
    // would be dropped by a plain JSON serialization, so copy them explicitly.
    res.status(200).json({
      ...response,
      text: response.text ?? null,
      functionCalls: response.functionCalls ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gemini request failed.';
    res.status(500).json({ error: message });
  }
}
