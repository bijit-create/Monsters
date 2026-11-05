import type { Schema, Type as GenaiType } from '@google/genai';
import { ai } from './geminiClient';

// Mirror of the @google/genai `Type` enum values (they are plain strings) so the
// SDK itself is never bundled into the browser. Type-only import above is erased.
const Type = {
  OBJECT: 'OBJECT' as GenaiType.OBJECT,
  STRING: 'STRING' as GenaiType.STRING,
  ARRAY: 'ARRAY' as GenaiType.ARRAY,
};
const EXPORT_SIZE = 500;
const EXPORT_CONTENT_RATIO = 0.94;
const SOURCE_CROP_PADDING_RATIO = 0.04;

interface ImageBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TranslationRecord {
  languageCode: string;
  languageName: string;
  transliteratedName: string;
}

export interface MonsterConcept {
  englishName: string;
  imagePrompt: string;
  designRationale: string;
}

export interface MonsterData extends MonsterConcept {
  id: string;
  descriptionInput: string;
  loCode?: string;
  loName?: string;
  subjectCode?: string;
  gradeCode?: string;
  existingMonsterName?: string;
  imageUrl?: string;
  translations?: TranslationRecord[];
  status?: 'queued' | 'naming' | 'rendering' | 'complete' | 'error';
  error?: string;
}

export interface LanguageOption {
  code: string;
  name: string;
}

export const FORBIDDEN_MONSTER_NAMES = [
  'Count Crusher',
  'Hundred Howler',
  'Divide Dragon',
  'Geogator',
  'Scaleo',
  'Time Teaser',
  'Countzilla',
  'Map Muncher',
  'Unitron',
  'Tick Tocker',
  'Boundy Buddy',
  'Math Mammoth',
  'Fraction Fiddler',
  'Angle Annihilator',
  'Scale Scout',
  'Area Maria',
  'Number Nemesis',
  'Factor Phantom',
  'Number Nomad',
  'Fraction Fright',
  'Protractor Phantom',
  'Tri-Rex',
  'Quad Quibbler',
  'Peri Polly',
  'Master X',
  'Integer Invader',
  'Rational Reaper',
  'Interest Imposter',
  'Angle Assassin',
  'Angelo',
  'Trixie',
  'Shaparoar',
  'X-Finder',
  'Al-Facto',
  'Order Ogre',
  'Cube Crawler',
  'Ratio Rogue',
  'Poly Quad',
  'Parapromax',
  'Surfy',
  'Linear Lio',
  'MultiDivvy',
  'Algy Nut',
  'Life Lurker',
  'Species Snatcher',
  'Vital Vandal',
  'Ratatac',
  'Reacto Wrecker',
  'Mystery Mat',
  'Pheno Phantom',
  'Measure Teaser',
  'Conservor',
  'Menace Maker',
  'Bio Bandit',
  'Chaobrat',
  'Reactor Rus',
  'Psy T',
  'Equation Eater',
  'Measure Menace',
  'Terra Tempest',
  'Snitch B',
  'Taxo Terror',
  'Wreck Man',
  'Ididom',
  'MatDemon',
  'ChemPro X',
  'PhysiFiend',
  'Senso Spy',
  'Farm Friend',
  'Evap Eater',
  'Prossy Sassy',
  'World Wrath',
  'Food Freak',
  'Map Marauder',
  'Thirsty Thief',
  'Living Beast',
];

const TEXT_MODELS = ['gemini-3-flash-preview', 'gemini-2.5-flash'];
const IMAGE_MODELS = ['gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'];

const STYLE_GUIDE = [
  'Create one single 3D cartoon educational monster mascot.',
  'The character must look like a collectible monster design-sheet asset: front-facing, centered, isolated, and fully visible.',
  'Use a fully transparent background with alpha channel.',
  'Make it funny, cute, slightly bizarre, friendly, and readable at small size.',
  'Use bright saturated toy colors, glossy slime, soft clay, jelly, fur, foam, lava, goo, or squishy rubber textures.',
  'Give it oversized expressive eyes, a huge open mouth, rounded teeth, stubby limbs, and a simple silhouette.',
  'Return a PNG-style cutout asset, not a JPEG.',
  'No scene, no classroom, no background color, no shadow floor, no text, no labels, no border, no UI.',
].join(' ');

function normalizeName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}

function isModelUnavailable(error: unknown): boolean {
  const message = JSON.stringify(error).toLowerCase();
  return message.includes('404') || message.includes('not_found') || message.includes('not found');
}

function parseJsonResponse<T>(text: string): T {
  let cleanText = text.trim();
  if (cleanText.startsWith('```json')) {
    cleanText = cleanText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
  } else if (cleanText.startsWith('```')) {
    cleanText = cleanText.replace(/^```\s*/, '').replace(/\s*```$/, '');
  }

  return JSON.parse(cleanText) as T;
}

function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(`${label} timed out. Try fewer rows or retry this item.`)), timeoutMs);
    }),
  ]);
}

function hasRealTransparency(data: Uint8ClampedArray, width: number, height: number): boolean {
  const checks = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
    [Math.floor(width / 2), 0],
    [Math.floor(width / 2), height - 1],
    [0, Math.floor(height / 2)],
    [width - 1, Math.floor(height / 2)],
  ];

  return checks.some(([x, y]) => data[(y * width + x) * 4 + 3] < 245);
}

function colorWithinTolerance(
  r: number,
  g: number,
  b: number,
  palette: Array<[number, number, number]>,
  tolerance: number,
): boolean {
  for (const [pr, pg, pb] of palette) {
    if (Math.abs(r - pr) <= tolerance && Math.abs(g - pg) <= tolerance && Math.abs(b - pb) <= tolerance) {
      return true;
    }
  }
  return false;
}

function buildEdgePalette(data: Uint8ClampedArray, width: number, height: number): Array<[number, number, number]> {
  const samples: Array<[number, number, number]> = [];
  const step = Math.max(2, Math.floor(Math.min(width, height) / 60));

  const push = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    samples.push([data[i], data[i + 1], data[i + 2]]);
  };

  for (let x = 0; x < width; x += step) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += step) {
    push(0, y);
    push(width - 1, y);
  }

  const palette: Array<[number, number, number]> = [];
  for (const sample of samples) {
    if (!colorWithinTolerance(sample[0], sample[1], sample[2], palette, 12)) {
      palette.push(sample);
    }
  }
  return palette;
}

function dropSyntheticBackground(canvas: HTMLCanvasElement): void {
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }

  const width = canvas.width;
  const height = canvas.height;
  const imageData = context.getImageData(0, 0, width, height);
  const data = imageData.data;

  if (hasRealTransparency(data, width, height)) {
    return;
  }

  const palette = buildEdgePalette(data, width, height);
  if (!palette.length) {
    return;
  }

  const tolerance = 40;
  const total = width * height;
  const visited = new Uint8Array(total);
  const stack: number[] = [];

  for (let x = 0; x < width; x += 1) {
    stack.push(x);
    stack.push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    stack.push(y * width);
    stack.push(y * width + (width - 1));
  }

  while (stack.length) {
    const idx = stack.pop()!;
    if (idx < 0 || idx >= total || visited[idx]) {
      continue;
    }
    visited[idx] = 1;

    const pi = idx * 4;
    if (!colorWithinTolerance(data[pi], data[pi + 1], data[pi + 2], palette, tolerance)) {
      continue;
    }

    data[pi + 3] = 0;

    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) stack.push(idx - 1);
    if (x < width - 1) stack.push(idx + 1);
    if (y > 0) stack.push(idx - width);
    if (y < height - 1) stack.push(idx + width);
  }

  // Soften alpha on pixels adjacent to transparent ones for cleaner edges.
  const alphaCopy = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i += 1) {
    alphaCopy[i] = data[i * 4 + 3];
  }
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const idx = y * width + x;
      if (alphaCopy[idx] === 0) {
        continue;
      }
      let transparentNeighbors = 0;
      if (alphaCopy[idx - 1] === 0) transparentNeighbors += 1;
      if (alphaCopy[idx + 1] === 0) transparentNeighbors += 1;
      if (alphaCopy[idx - width] === 0) transparentNeighbors += 1;
      if (alphaCopy[idx + width] === 0) transparentNeighbors += 1;
      if (transparentNeighbors >= 2) {
        data[idx * 4 + 3] = Math.min(alphaCopy[idx], 180);
      } else if (transparentNeighbors === 1) {
        data[idx * 4 + 3] = Math.min(alphaCopy[idx], 220);
      }
    }
  }

  context.putImageData(imageData, 0, 0);
}

function findVisibleBounds(canvas: HTMLCanvasElement): ImageBounds | null {
  const context = canvas.getContext('2d');
  if (!context) {
    return null;
  }

  const { width, height } = canvas;
  const data = context.getImageData(0, 0, width, height).data;
  const alphaThreshold = 16;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha <= alphaThreshold) {
        continue;
      }

      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return {
    left: minX,
    top: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

function padBounds(bounds: ImageBounds, sourceWidth: number, sourceHeight: number): ImageBounds {
  const padding = Math.ceil(Math.max(bounds.width, bounds.height) * SOURCE_CROP_PADDING_RATIO);
  const left = Math.max(0, bounds.left - padding);
  const top = Math.max(0, bounds.top - padding);
  const right = Math.min(sourceWidth, bounds.left + bounds.width + padding);
  const bottom = Math.min(sourceHeight, bounds.top + bounds.height + padding);

  return {
    left,
    top,
    width: right - left,
    height: bottom - top,
  };
}

function normalizeImageToPng(dataUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = image.width;
      sourceCanvas.height = image.height;
      const sourceContext = sourceCanvas.getContext('2d');
      if (!sourceContext) {
        reject(new Error('Could not prepare the source canvas.'));
        return;
      }

      sourceContext.drawImage(image, 0, 0);
      dropSyntheticBackground(sourceCanvas);

      const canvas = document.createElement('canvas');
      canvas.width = EXPORT_SIZE;
      canvas.height = EXPORT_SIZE;

      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error(`Could not prepare the ${EXPORT_SIZE}x${EXPORT_SIZE} PNG canvas.`));
        return;
      }

      context.clearRect(0, 0, EXPORT_SIZE, EXPORT_SIZE);

      const visibleBounds =
        findVisibleBounds(sourceCanvas) || { left: 0, top: 0, width: sourceCanvas.width, height: sourceCanvas.height };
      const crop = padBounds(visibleBounds, sourceCanvas.width, sourceCanvas.height);
      const contentSize = EXPORT_SIZE * EXPORT_CONTENT_RATIO;
      const scale = Math.min(contentSize / crop.width, contentSize / crop.height);
      const width = crop.width * scale;
      const height = crop.height * scale;
      const x = (EXPORT_SIZE - width) / 2;
      const y = (EXPORT_SIZE - height) / 2;

      context.imageSmoothingQuality = 'high';
      context.drawImage(sourceCanvas, crop.left, crop.top, crop.width, crop.height, x, y, width, height);
      resolve(canvas.toDataURL('image/png'));
    };
    image.onerror = () => reject(new Error('Could not load generated image for PNG normalization.'));
    image.src = dataUrl;
  });
}

async function generateTextContentWithFallback(
  contents: string,
  config: Record<string, unknown>,
  label: string,
) {
  let lastError: unknown;

  for (const model of TEXT_MODELS) {
    try {
      return await withTimeout(
        ai.models.generateContent({
          model,
          contents,
          config,
        }),
        label,
        45000,
      );
    } catch (error) {
      lastError = error;
      if (!isModelUnavailable(error)) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} failed.`);
}

export async function generateMonsterConcept(
  description: string,
  options: {
    loCode?: string;
    loName?: string;
    subjectCode?: string;
    gradeCode?: string;
    usedNames?: string[];
  } = {},
): Promise<MonsterConcept> {
  const schema: Schema = {
    type: Type.OBJECT,
    properties: {
      englishName: {
        type: Type.STRING,
        description: 'A fresh, catchy English monster name. Two words maximum.',
      },
      imagePrompt: {
        type: Type.STRING,
        description:
          'A specific 1-2 sentence visual description of the monster anatomy, colors, materials, expression, and learning metaphor.',
      },
      designRationale: {
        type: Type.STRING,
        description: 'One short sentence explaining how the monster visually represents the learning objective.',
      },
    },
    required: ['englishName', 'imagePrompt', 'designRationale'],
  };

  const forbiddenNames = [...FORBIDDEN_MONSTER_NAMES, ...(options.usedNames || [])]
    .filter(Boolean)
    .map((name) => name.trim());
  const forbiddenSet = new Set(forbiddenNames.map(normalizeName));
  const context = [
    options.loCode ? `LO Code: ${options.loCode}` : '',
    options.loName ? `LO Name: ${options.loName}` : '',
    options.subjectCode ? `Subject Code: ${options.subjectCode}` : '',
    options.gradeCode ? `Grade Code: ${options.gradeCode}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const prompt = [
    context,
    `Learning objective description: ${description}`,
    'Design a unique monster concept for this LO.',
    'Do not generate translations yet. Only return the English name and visual design details.',
  ]
    .filter(Boolean)
    .join('\n\n');

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await generateTextContentWithFallback(
      prompt,
      {
        responseMimeType: 'application/json',
        responseSchema: schema,
        systemInstruction: `You are an expert educational mascot designer. Invent one monster in the uploaded reference style: squishy 3D toy, dark grey background, bright colors, big eyes, big mouth, rounded teeth, and a simple collectible silhouette. Avoid horror. The English name must be new and must not match or closely resemble these used names: ${forbiddenNames.join(', ')}.`,
      },
      'Monster concept generation',
    );

    if (!response.text) {
      throw new Error('Failed to generate monster concept.');
    }

    const concept = parseJsonResponse<MonsterConcept>(response.text);
    const normalizedName = normalizeName(concept.englishName || '');

    if (normalizedName && !forbiddenSet.has(normalizedName)) {
      return {
        englishName: concept.englishName.trim(),
        imagePrompt: concept.imagePrompt.trim(),
        designRationale: concept.designRationale.trim(),
      };
    }

    forbiddenNames.push(concept.englishName || `duplicate attempt ${attempt}`);
    forbiddenSet.add(normalizedName);
  }

  throw new Error('The model returned a duplicate monster name twice. Retry this row.');
}

export async function generateMonsterImage(promptContent: string): Promise<string> {
  const finalPrompt = `${STYLE_GUIDE} Final output requirement: transparent-background PNG asset, exactly one centered monster with minimal transparent padding, suitable for a ${EXPORT_SIZE}x${EXPORT_SIZE} pixel export. Monster design brief: ${promptContent}`;
  let lastError: unknown;

  for (const model of IMAGE_MODELS) {
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents: finalPrompt,
          config: {
            imageConfig: {
              aspectRatio: '1:1',
            },
          },
        }),
        'Monster image generation',
        90000,
      );

      const parts = response.candidates?.[0]?.content?.parts;
      if (!parts) {
        throw new Error('Failed to generate image.');
      }

      for (const part of parts) {
        if (part.inlineData?.data) {
          const mimeType = part.inlineData.mimeType || 'image/png';
          return normalizeImageToPng(`data:${mimeType};base64,${part.inlineData.data}`);
        }
      }

      throw new Error('Failed to generate image: No image data returned.');
    } catch (error) {
      lastError = error;
      if (!isModelUnavailable(error)) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Monster image generation failed.');
}

export async function translateMonsterNames(
  monsters: Array<{ id: string; englishName: string }>,
  languages: LanguageOption[],
): Promise<Record<string, TranslationRecord[]>> {
  if (!monsters.length || !languages.length) {
    return {};
  }

  const schema: Schema = {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.STRING },
        translations: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              languageCode: { type: Type.STRING },
              languageName: { type: Type.STRING },
              transliteratedName: { type: Type.STRING },
            },
            required: ['languageCode', 'languageName', 'transliteratedName'],
          },
        },
      },
      required: ['id', 'translations'],
    },
  };

  const response = await generateTextContentWithFallback(
    JSON.stringify({ monsters, languages }),
    {
      responseMimeType: 'application/json',
      responseSchema: schema,
      systemInstruction:
        'Phonetically transliterate each English monster mascot name into the requested Indian language scripts. Do not translate the meaning of any word. Preserve the English name sounds and word breaks as closely as the target script allows. For example, "Element Gulper" should become Hindi "एलिमेंट गल्पर" and Marathi "एलिमेंट गल्पर", not a meaning-based translation. Return only valid JSON.',
    },
    'Monster name transliteration',
  );

  if (!response.text) {
    throw new Error('Failed to transliterate monster names.');
  }

  const rows = parseJsonResponse<Array<{ id: string; translations: TranslationRecord[] }>>(response.text);

  return rows.reduce<Record<string, TranslationRecord[]>>((acc, row) => {
    acc[row.id] = row.translations || [];
    return acc;
  }, {});
}
