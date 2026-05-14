import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const envFile = resolve(process.cwd(), '.env.local');
const text = readFileSync(envFile, 'utf8');
const match = text.match(/^\s*GEMINI_API_KEY\s*=\s*"?([^"\n\r]+)"?/m);
if (!match) {
  console.error('No GEMINI_API_KEY found in .env.local');
  process.exit(1);
}
const apiKey = match[1].trim();
console.log(`Key loaded (len=${apiKey.length}, prefix=${apiKey.slice(0, 4)}…${apiKey.slice(-4)})`);

const model = process.argv[2] || 'gemini-2.5-flash';
const browserStyle = process.argv.includes('--browser');
const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const isImageModel = model.includes('image');
const body = isImageModel
  ? {
      contents: [
        {
          parts: [
            {
              text: 'A cute 3D toy cartoon monster mascot, transparent PNG, centered on transparent background.',
            },
          ],
        },
      ],
      generationConfig: { responseModalities: ['IMAGE'] },
    }
  : {
      contents: [{ parts: [{ text: 'Say hi in one word' }] }],
    };

const headers = {
  'Content-Type': 'application/json',
  'x-goog-api-key': apiKey,
};
if (browserStyle) {
  headers['Origin'] = 'http://localhost:3001';
  headers['Referer'] = 'http://localhost:3001/';
  headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';
  headers['Sec-Fetch-Site'] = 'cross-site';
  headers['Sec-Fetch-Mode'] = 'cors';
  headers['Sec-Fetch-Dest'] = 'empty';
}

console.log(`Mode: ${browserStyle ? 'BROWSER-style' : 'plain'} | Model: ${model}`);

const response = await fetch(url, {
  method: 'POST',
  headers,
  body: JSON.stringify(body),
});

console.log(`HTTP ${response.status} ${response.statusText}`);
const json = await response.json().catch(() => null);
if (!json) {
  console.log(await response.text());
} else if (json.error) {
  console.log('ERROR payload:', JSON.stringify(json.error, null, 2));
} else {
  const partText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  const inline = json?.candidates?.[0]?.content?.parts?.find?.((p) => p.inlineData);
  if (partText) console.log('Response text:', partText);
  if (inline) console.log(`Got image data: ${inline.inlineData.mimeType}, ${inline.inlineData.data.length} base64 chars`);
  if (!partText && !inline) console.log('Unrecognized response shape:', JSON.stringify(json).slice(0, 300));
}
