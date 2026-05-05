import * as XLSX from 'xlsx';

export interface LearningObjectiveRow {
  id: string;
  sourceSheet?: string;
  loCode?: string;
  loName?: string;
  description: string;
  subjectCode?: string;
  gradeCode?: string;
  existingMonsterName?: string;
  existingMonsterImage?: string;
}

const DESCRIPTION_HEADERS = [
  'lo description',
  'learning objective description',
  'description',
  'yellow description',
  'lo descriton',
  'lo descritonis',
  'lo descriptinis',
  'lo desc',
  'learning outcome',
  'learning objective',
];

const LO_CODE_HEADERS = ['lo code', 'lo id', 'learning objective code'];
const LO_NAME_HEADERS = ['lo name', 'learning objective name', 'objective name', 'name'];
const SUBJECT_HEADERS = ['subject code', 'subject'];
const GRADE_HEADERS = ['grade code', 'grade'];
const MONSTER_NAME_HEADERS = ['monster name', 'existing monster name'];
const MONSTER_IMAGE_HEADERS = ['monster image', 'monster image link', 'monster url'];

type StyledCell = XLSX.CellObject & {
  s?: {
    fgColor?: { rgb?: string };
    bgColor?: { rgb?: string };
  };
};

type HeaderMap = Record<string, number[]>;

interface CandidateSource {
  sheetName: string;
  descriptionColumn: number;
  headerRow: number | null;
  score: number;
  reason: string;
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[_\s-]+/g, ' ');
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeDescription(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.,;:!?]+$/g, '');
}

function getValue(row: Record<string, unknown>, candidates: string[]): string {
  const entries = Object.entries(row);
  for (const candidate of candidates) {
    const normalizedCandidate = normalizeHeader(candidate);
    const match = entries.find(([key]) => normalizeHeader(key) === normalizedCandidate);
    if (match && match[1] !== undefined && match[1] !== null) {
      return String(match[1]).trim();
    }
  }
  return '';
}

function findDescriptionHeader(headers: string[]): string | null {
  const normalizedHeaders = headers.map((header) => ({
    original: header,
    normalized: normalizeHeader(header),
  }));

  const exact = normalizedHeaders.find((header) => DESCRIPTION_HEADERS.includes(header.normalized));
  if (exact) {
    return exact.original;
  }

  const loose = normalizedHeaders.find(
    (header) => header.normalized.includes('description') && header.normalized.includes('lo'),
  );
  return loose?.original || null;
}

function sheetHasDescriptionColumn(sheet: XLSX.WorkSheet): boolean {
  const headerRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
    raw: false,
    header: 1,
    blankrows: false,
  });
  const firstRow = (headerRows[0] || []) as unknown[];
  return Boolean(findDescriptionHeader(firstRow.map((value) => String(value))));
}

function cellToText(sheet: XLSX.WorkSheet, row: number, column: number): string {
  const address = XLSX.utils.encode_cell({ r: row, c: column });
  return normalizeText(sheet[address]?.w || sheet[address]?.v);
}

function getCell(sheet: XLSX.WorkSheet, row: number, column: number): StyledCell | undefined {
  const address = XLSX.utils.encode_cell({ r: row, c: column });
  return sheet[address] as StyledCell | undefined;
}

function isYellowCell(cell?: StyledCell): boolean {
  const rgb = cell?.s?.fgColor?.rgb || cell?.s?.bgColor?.rgb || '';
  const cleanRgb = rgb.replace(/^FF/i, '');
  if (!/^[0-9a-f]{6}$/i.test(cleanRgb)) {
    return false;
  }

  const red = Number.parseInt(cleanRgb.slice(0, 2), 16);
  const green = Number.parseInt(cleanRgb.slice(2, 4), 16);
  const blue = Number.parseInt(cleanRgb.slice(4, 6), 16);

  return red >= 220 && green >= 180 && blue <= 215 && red >= green;
}

function looksLikeDescription(value: string): boolean {
  const text = value.trim();
  if (text.length < 35) {
    return false;
  }

  const lower = text.toLowerCase();
  const verbs = [
    'student',
    'students',
    'understand',
    'understands',
    'identify',
    'identifies',
    'explain',
    'explains',
    'describe',
    'describes',
    'compare',
    'compares',
    'differentiate',
    'differentiates',
    'classify',
    'classifies',
    'solve',
    'solves',
    'apply',
    'applies',
    'learn',
    'learning',
  ];

  return verbs.some((verb) => lower.includes(verb)) || text.split(/\s+/).length >= 8;
}

function buildHeaderMap(sheet: XLSX.WorkSheet, headerRow: number, maxColumn: number): HeaderMap {
  const headers: HeaderMap = {};
  for (let column = 0; column <= maxColumn; column += 1) {
    const text = cellToText(sheet, headerRow, column);
    if (text) {
      const normalized = normalizeHeader(text);
      headers[normalized] = [...(headers[normalized] || []), column];
    }
  }
  return headers;
}

function findHeaderColumns(headers: HeaderMap, candidates: string[]): number[] {
  for (const candidate of candidates) {
    const normalizedCandidate = normalizeHeader(candidate);
    if (headers[normalizedCandidate] !== undefined) {
      return headers[normalizedCandidate];
    }
  }

  const looseMatch = Object.entries(headers).find(([header]) =>
    candidates.some((candidate) => {
      const normalizedCandidate = normalizeHeader(candidate);
      return header.includes(normalizedCandidate) || normalizedCandidate.includes(header);
    }),
  );

  return looseMatch?.[1] ?? [];
}

function findHeaderColumn(headers: HeaderMap, candidates: string[]): number | null {
  return findHeaderColumns(headers, candidates)[0] ?? null;
}

function findBestHeaderColumn(
  sheet: XLSX.WorkSheet,
  headers: HeaderMap,
  candidates: string[],
  startRow: number,
  maxRow: number,
): number | null {
  const columns = findHeaderColumns(headers, candidates);
  if (!columns.length) {
    return null;
  }

  return columns
    .map((column) => ({
      column,
      count: countDescriptionRows(sheet, column, startRow, maxRow),
    }))
    .sort((a, b) => b.count - a.count)[0].column;
}

function findTableHeaderRow(sheet: XLSX.WorkSheet, maxRow: number, maxColumn: number): number | null {
  const limit = Math.min(maxRow, 25);
  for (let row = 0; row <= limit; row += 1) {
    const values = Array.from({ length: maxColumn + 1 }, (_, column) => cellToText(sheet, row, column));
    if (findDescriptionHeader(values)) {
      return row;
    }
  }
  return null;
}

function countDescriptionRows(sheet: XLSX.WorkSheet, column: number, startRow: number, maxRow: number): number {
  let count = 0;
  for (let row = startRow; row <= maxRow; row += 1) {
    if (looksLikeDescription(cellToText(sheet, row, column))) {
      count += 1;
    }
  }
  return count;
}

function findBestSource(workbook: XLSX.WorkBook): CandidateSource | null {
  const candidates: CandidateSource[] = [];

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    const rangeRef = sheet['!ref'];
    if (!rangeRef) {
      continue;
    }

    const range = XLSX.utils.decode_range(rangeRef);
    const headerRow = findTableHeaderRow(sheet, range.e.r, range.e.c);

    if (headerRow !== null) {
      const headers = buildHeaderMap(sheet, headerRow, range.e.c);
      const descriptionColumn = findBestHeaderColumn(
        sheet,
        headers,
        DESCRIPTION_HEADERS,
        headerRow + 1,
        range.e.r,
      );

      if (descriptionColumn !== null) {
        const descriptionCount = countDescriptionRows(sheet, descriptionColumn, headerRow + 1, range.e.r);
        candidates.push({
          sheetName,
          descriptionColumn,
          headerRow,
          score:
            1000 +
            descriptionCount * 12 +
            (normalizeHeader(sheetName) === 'lo master' ? 300 : 0) +
            (findHeaderColumn(headers, LO_CODE_HEADERS) !== null ? 80 : 0),
          reason: 'description header',
        });
      }
    }

    for (let column = range.s.c; column <= range.e.c; column += 1) {
      let yellowDescriptionCount = 0;
      let descriptionCount = 0;

      for (let row = range.s.r; row <= range.e.r; row += 1) {
        const text = cellToText(sheet, row, column);
        if (looksLikeDescription(text)) {
          descriptionCount += 1;
          if (isYellowCell(getCell(sheet, row, column))) {
            yellowDescriptionCount += 1;
          }
        }
      }

      if (yellowDescriptionCount > 0) {
        candidates.push({
          sheetName,
          descriptionColumn: column,
          headerRow,
          score: 800 + yellowDescriptionCount * 80 + descriptionCount * 5,
          reason: 'yellow description cells',
        });
      } else if (descriptionCount >= 3) {
        candidates.push({
          sheetName,
          descriptionColumn: column,
          headerRow,
          score: 200 + descriptionCount * 10 + (normalizeHeader(sheetName).includes('lo') ? 80 : 0),
          reason: 'description-like text',
        });
      }
    }
  }

  return candidates.sort((a, b) => b.score - a.score)[0] || null;
}

function valueFromHeader(
  sheet: XLSX.WorkSheet,
  row: number,
  headers: HeaderMap,
  candidates: string[],
): string {
  const column = findHeaderColumn(headers, candidates);
  return column === null ? '' : cellToText(sheet, row, column);
}

export async function extractLearningObjectives(file: File): Promise<LearningObjectiveRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellStyles: true });
  const source = findBestSource(workbook);

  if (!source) {
    throw new Error('No yellow or LO-description-like column was found in the uploaded workbook.');
  }

  const sheet = workbook.Sheets[source.sheetName];
  const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1:A1');
  const headerRow = source.headerRow;
  const headers = headerRow === null ? {} : buildHeaderMap(sheet, headerRow, range.e.c);
  const startRow = headerRow === null ? range.s.r : headerRow + 1;

  const rows: LearningObjectiveRow[] = [];
  const seenDescriptions = new Set<string>();
  for (let row = startRow; row <= range.e.r; row += 1) {
    const description = cellToText(sheet, row, source.descriptionColumn);
    if (!looksLikeDescription(description)) {
      continue;
    }

    const descriptionKey = normalizeDescription(description);
    if (seenDescriptions.has(descriptionKey)) {
      continue;
    }

    seenDescriptions.add(descriptionKey);

    const loCode = valueFromHeader(sheet, row, headers, LO_CODE_HEADERS);
    const loName = valueFromHeader(sheet, row, headers, LO_NAME_HEADERS);

    rows.push({
      id: loCode || `${source.sheetName}-row-${row + 1}`,
      sourceSheet: source.sheetName,
      loCode,
      loName,
      description,
      subjectCode: valueFromHeader(sheet, row, headers, SUBJECT_HEADERS),
      gradeCode: valueFromHeader(sheet, row, headers, GRADE_HEADERS),
      existingMonsterName: valueFromHeader(sheet, row, headers, MONSTER_NAME_HEADERS),
      existingMonsterImage: valueFromHeader(sheet, row, headers, MONSTER_IMAGE_HEADERS),
    });
  }

  if (!rows.length) {
    throw new Error(`Found a possible description source in "${source.sheetName}", but no usable LO rows were detected.`);
  }

  return rows;
}

export function learningObjectivesFromText(text: string): LearningObjectiveRow[] {
  return text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((description, index) => ({
      id: `manual-${index + 1}`,
      description,
    }));
}
