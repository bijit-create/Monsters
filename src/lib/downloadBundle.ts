import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { LanguageOption, MonsterData } from './gemini';

function safeFileName(value: string): string {
  return value.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'monster';
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timestampStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function uniqueImageName(
  englishName: string,
  fallbackId: string,
  used: Set<string>,
): string {
  const base = safeFileName(englishName) || safeFileName(fallbackId);
  let candidate = `${base}.png`;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${counter}.png`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

export interface BundleResult {
  folderName: string;
  fileName: string;
  monsterCount: number;
}

export async function buildAndDownloadBundle(
  monsters: MonsterData[],
  languages: LanguageOption[],
): Promise<BundleResult> {
  const completed = monsters.filter((monster) => monster.status === 'complete' && monster.imageUrl);
  if (!completed.length) {
    throw new Error('No completed monsters to download yet.');
  }

  const folderName = `edumonster-${timestampStamp()}`;
  const zip = new JSZip();
  const folder = zip.folder(folderName);
  if (!folder) {
    throw new Error('Could not initialize the download folder.');
  }

  const imagesFolder = folder.folder('images');
  if (!imagesFolder) {
    throw new Error('Could not initialize the images folder inside the bundle.');
  }

  const usedFileNames = new Set<string>();
  const sheetRows: Record<string, string>[] = [];

  for (const monster of completed) {
    const imageFile = uniqueImageName(monster.englishName, monster.id, usedFileNames);
    if (monster.imageUrl?.startsWith('data:')) {
      imagesFolder.file(imageFile, dataUrlToUint8Array(monster.imageUrl), { binary: true });
    }

    const row: Record<string, string> = {
      'File Path': `${folderName}/images/${imageFile}`,
      'File Name': imageFile,
      'Monster Name (English)': monster.englishName,
      'LO Code': monster.loCode || '',
      'LO Name': monster.loName || '',
      'LO Description': monster.descriptionInput || '',
      'Design Rationale': monster.designRationale || '',
    };

    for (const language of languages) {
      const translation = monster.translations?.find((entry) => entry.languageCode === language.code);
      row[`${language.name} (${language.code})`] = translation?.transliteratedName || '';
    }

    sheetRows.push(row);
  }

  const baseColumns = [
    'File Path',
    'File Name',
    'Monster Name (English)',
    'LO Code',
    'LO Name',
    'LO Description',
    'Design Rationale',
  ];
  const languageColumns = languages.map((language) => `${language.name} (${language.code})`);
  const header = [...baseColumns, ...languageColumns];

  const worksheet = XLSX.utils.json_to_sheet(sheetRows, { header });
  worksheet['!cols'] = header.map((column) => {
    const maxLength = sheetRows.reduce(
      (longest, row) => Math.max(longest, String(row[column] ?? '').length),
      column.length,
    );
    return { wch: Math.min(Math.max(maxLength + 2, 14), 60) };
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'EduMonsters');
  const xlsxBuffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  folder.file('edumonsters.xlsx', xlsxBuffer);

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const fileName = `${folderName}.zip`;
  const url = URL.createObjectURL(zipBlob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return { folderName, fileName, monsterCount: completed.length };
}
