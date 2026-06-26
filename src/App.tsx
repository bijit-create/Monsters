import { ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Dna,
  FileSpreadsheet,
  Image as ImageIcon,
  Languages,
  Loader2,
  Minimize2,
  RefreshCw,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  FORBIDDEN_MONSTER_NAMES,
  generateMonsterConcept,
  generateMonsterImage,
  LanguageOption,
  MonsterData,
  translateMonsterNames,
} from './lib/gemini';
import { extractLearningObjectives, LearningObjectiveRow, learningObjectivesFromText } from './lib/sheetImport';
import { buildAndDownloadBundle } from './lib/downloadBundle';
import { CompressedImage, compressPngFile, MAX_PNG_BYTES } from './lib/imageCompress';
import JSZip from 'jszip';

const LANGUAGE_OPTIONS: LanguageOption[] = [
  { code: 'hi', name: 'Hindi' },
  { code: 'mr', name: 'Marathi' },
  { code: 'te', name: 'Telugu' },
  { code: 'ta', name: 'Tamil' },
  { code: 'kn', name: 'Kannada' },
  { code: 'bn', name: 'Bengali' },
  { code: 'gu', name: 'Gujarati' },
];

const DEFAULT_DESCRIPTION =
  'Explains fundamental chemical principles while classifying processes and differentiating related materials and quantities';

const BATCH_SIZE_OPTIONS = [1, 2, 3, 4];

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function createQueuedMonster(objective: LearningObjectiveRow): MonsterData {
  return {
    id: objective.id,
    loCode: objective.loCode,
    loName: objective.loName,
    subjectCode: objective.subjectCode,
    gradeCode: objective.gradeCode,
    existingMonsterName: objective.existingMonsterName,
    descriptionInput: objective.description,
    englishName: '',
    imagePrompt: '',
    designRationale: '',
    status: 'queued',
  };
}

function statusLabel(status?: MonsterData['status']): string {
  switch (status) {
    case 'naming':
      return 'Naming';
    case 'rendering':
      return 'Rendering';
    case 'complete':
      return 'Ready';
    case 'error':
      return 'Needs retry';
    default:
      return 'Queued';
  }
}

function safeFileName(value: string): string {
  return value.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'monster';
}

function normalizeDescriptionKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,;:!?]+$/g, '');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export default function App() {
  const generationLockRef = useRef(false);
  const downloadLockRef = useRef(false);
  const translateLockRef = useRef(false);
  const [description, setDescription] = useState<string>(DEFAULT_DESCRIPTION);
  const [objectives, setObjectives] = useState<LearningObjectiveRow[]>([]);
  const [sourceName, setSourceName] = useState<string>('Manual input');
  const [monsters, setMonsters] = useState<MonsterData[]>([]);
  const [selectedLanguageCodes, setSelectedLanguageCodes] = useState<string[]>(['hi', 'mr']);
  const [batchSize, setBatchSize] = useState(2);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [autoDownloaded, setAutoDownloaded] = useState(false);
  const [downloadInfo, setDownloadInfo] = useState<{ fileName: string; folderName: string; monsterCount: number } | null>(null);
  const [retryingIds, setRetryingIds] = useState<Set<string>>(new Set());
  const [statusText, setStatusText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [compressedImages, setCompressedImages] = useState<CompressedImage[]>([]);
  const [isCompressing, setIsCompressing] = useState(false);
  const [compressError, setCompressError] = useState<string | null>(null);

  const manualObjectives = useMemo(() => learningObjectivesFromText(description), [description]);
  const sourceObjectives = objectives.length ? objectives : manualObjectives;
  const activeObjectives = useMemo(() => {
    const seen = new Set<string>();

    return sourceObjectives.filter((objective) => {
      const key = normalizeDescriptionKey(objective.description);
      if (seen.has(key)) {
        return false;
      }

      seen.add(key);
      return true;
    });
  }, [sourceObjectives]);
  const completedCount = monsters.filter((monster) => monster.status === 'complete').length;
  const transliteratedCount = monsters.filter((monster) => monster.translations?.length).length;
  const selectedLanguages = LANGUAGE_OPTIONS.filter((language) => selectedLanguageCodes.includes(language.code));
  const generatedObjectiveIds = useMemo(() => new Set(monsters.map((monster) => monster.id)), [monsters]);
  const remainingObjectives = activeObjectives.filter((objective) => !generatedObjectiveIds.has(objective.id));
  const nextBatchCount = Math.min(batchSize, remainingObjectives.length);

  const isAnyRetrying = retryingIds.size > 0;
  const hasInflight = monsters.some(
    (monster) => monster.status === 'queued' || monster.status === 'naming' || monster.status === 'rendering',
  );
  const generationDone =
    monsters.length > 0 &&
    remainingObjectives.length === 0 &&
    !hasInflight &&
    !isAnyRetrying;
  const needsTransliteration =
    selectedLanguages.length > 0 &&
    monsters.some(
      (monster) =>
        monster.status === 'complete' &&
        (!monster.translations || monster.translations.length < selectedLanguages.length),
    );
  const everythingReady = generationDone && !needsTransliteration && !isTranslating && completedCount > 0;

  const objectivesSignature = useMemo(() => activeObjectives.map((o) => o.id).join('|'), [activeObjectives]);

  useEffect(() => {
    setAutoDownloaded(false);
    setDownloadInfo(null);
  }, [objectivesSignature]);

  const updateMonster = (id: string, patch: Partial<MonsterData>) => {
    setMonsters((current) => {
      const seen = new Set<string>();
      return current
        .map((monster) => (monster.id === id ? { ...monster, ...patch } : monster))
        .filter((monster) => {
          if (seen.has(monster.id)) {
            return false;
          }

          seen.add(monster.id);
          return true;
        });
    });
  };

  const handleWorkbookUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      setError(null);
      const rows = await extractLearningObjectives(file);
      setObjectives(rows);
      setSourceName(rows[0]?.sourceSheet ? `${file.name} / ${rows[0].sourceSheet}` : file.name);
      setMonsters([]);
      if (rows[0]?.description) {
        setDescription(rows[0].description);
      }
    } catch (uploadError) {
      setError(getErrorMessage(uploadError));
    } finally {
      event.target.value = '';
    }
  };

  const handleCompressUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files: File[] = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    if (!files.length) {
      return;
    }

    setCompressError(null);
    setIsCompressing(true);
    setStatusText(`Compressing ${files.length} image${files.length === 1 ? '' : 's'}...`);

    const results: CompressedImage[] = [];
    const failures: string[] = [];

    for (const file of files) {
      try {
        results.push(await compressPngFile(file));
      } catch (compressionError) {
        failures.push(`${file.name}: ${getErrorMessage(compressionError)}`);
      }
    }

    setCompressedImages((current) => [...results, ...current]);
    if (failures.length) {
      setCompressError(failures.join(' • '));
    }
    setIsCompressing(false);
    setStatusText('');
  };

  const downloadCompressedImage = (image: CompressedImage) => {
    const link = document.createElement('a');
    link.href = image.dataUrl;
    link.download = image.name.toLowerCase().endsWith('.png') ? image.name : `${image.name}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadCompressedZip = async () => {
    if (!compressedImages.length) {
      return;
    }

    const zip = new JSZip();
    const usedNames = new Set<string>();
    for (const image of compressedImages) {
      let name = image.name.toLowerCase().endsWith('.png') ? image.name : `${image.name}.png`;
      let counter = 2;
      while (usedNames.has(name)) {
        name = name.replace(/\.png$/i, `-${counter}.png`);
        counter += 1;
      }
      usedNames.add(name);
      const base64 = image.dataUrl.split(',')[1] ?? '';
      zip.file(name, base64, { base64: true });
    }

    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'compressed-images.zip';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleLanguageToggle = (code: string) => {
    setSelectedLanguageCodes((current) =>
      current.includes(code) ? current.filter((item) => item !== code) : [...current, code],
    );
  };

  const handleGenerateBatch = async () => {
    const batch = remainingObjectives.slice(0, batchSize);

    if (!batch.length || isGenerating || generationLockRef.current) {
      return;
    }

    generationLockRef.current = true;
    setIsGenerating(true);
    setError(null);
    setStatusText(`Preparing ${batch.length} monster${batch.length === 1 ? '' : 's'}...`);

    const queuedMonsters = batch.map(createQueuedMonster);
    setMonsters((current) => {
      const currentIds = new Set(current.map((monster) => monster.id));
      const nextMonsters = queuedMonsters.filter((monster) => {
        if (currentIds.has(monster.id)) {
          return false;
        }

        currentIds.add(monster.id);
        return true;
      });

      return [...current, ...nextMonsters];
    });

    const usedNames = new Set([
      ...FORBIDDEN_MONSTER_NAMES,
      ...activeObjectives.map((objective) => objective.existingMonsterName || '').filter(Boolean),
      ...monsters.map((monster) => monster.englishName).filter(Boolean),
    ]);

    for (const [index, objective] of batch.entries()) {
      const position = `${index + 1}/${batch.length}`;

      try {
        setStatusText(`Naming monster ${position}`);
        updateMonster(objective.id, { status: 'naming', error: undefined });

        const concept = await generateMonsterConcept(objective.description, {
          loCode: objective.loCode,
          loName: objective.loName,
          subjectCode: objective.subjectCode,
          gradeCode: objective.gradeCode,
          usedNames: Array.from(usedNames),
        });

        usedNames.add(concept.englishName);
        updateMonster(objective.id, {
          ...concept,
          status: 'rendering',
          translations: [],
          error: undefined,
        });

        setStatusText(`Rendering monster ${position}`);
        const imageUrl = await generateMonsterImage(concept.imagePrompt);

        updateMonster(objective.id, {
          imageUrl,
          status: 'complete',
          error: undefined,
        });
      } catch (rowError) {
        updateMonster(objective.id, {
          status: 'error',
          error: getErrorMessage(rowError),
        });
      }
    }

    generationLockRef.current = false;
    setIsGenerating(false);
    setStatusText('');
  };

  const handleRetry = async (id: string) => {
    const monster = monsters.find((entry) => entry.id === id);
    if (!monster || retryingIds.has(id)) {
      return;
    }

    setRetryingIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    setError(null);
    setAutoDownloaded(false);

    try {
      if (!monster.imagePrompt || !monster.englishName) {
        updateMonster(id, { status: 'naming', error: undefined });

        const usedNames = new Set([
          ...FORBIDDEN_MONSTER_NAMES,
          ...activeObjectives.map((objective) => objective.existingMonsterName || '').filter(Boolean),
          ...monsters
            .filter((entry) => entry.id !== id)
            .map((entry) => entry.englishName)
            .filter(Boolean),
        ]);

        const concept = await generateMonsterConcept(monster.descriptionInput, {
          loCode: monster.loCode,
          loName: monster.loName,
          subjectCode: monster.subjectCode,
          gradeCode: monster.gradeCode,
          usedNames: Array.from(usedNames),
        });

        updateMonster(id, { ...concept, status: 'rendering', error: undefined, translations: [] });

        const imageUrl = await generateMonsterImage(concept.imagePrompt);
        updateMonster(id, { imageUrl, status: 'complete', error: undefined });
      } else {
        updateMonster(id, { status: 'rendering', error: undefined });
        const imageUrl = await generateMonsterImage(monster.imagePrompt);
        updateMonster(id, { imageUrl, status: 'complete', error: undefined });
      }
    } catch (retryError) {
      updateMonster(id, { status: 'error', error: getErrorMessage(retryError) });
    } finally {
      setRetryingIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  };

  const handleTranslateNames = async () => {
    if (translateLockRef.current) {
      return;
    }

    const targets = monsters
      .filter((monster) => monster.status === 'complete' && monster.englishName)
      .map((monster) => ({ id: monster.id, englishName: monster.englishName }));

    if (!targets.length || !selectedLanguages.length || isTranslating) {
      return;
    }

    translateLockRef.current = true;
    try {
      setIsTranslating(true);
      setError(null);
      setStatusText('Transliterating monster names...');
      const translationsById = await translateMonsterNames(targets, selectedLanguages);
      setMonsters((current) =>
        current.map((monster) => ({
          ...monster,
          translations: translationsById[monster.id] || monster.translations || [],
        })),
      );
    } catch (translationError) {
      setError(getErrorMessage(translationError));
    } finally {
      setIsTranslating(false);
      setStatusText('');
      translateLockRef.current = false;
    }
  };

  const runAutoDownload = async () => {
    if (downloadLockRef.current) {
      return;
    }

    downloadLockRef.current = true;
    setIsDownloading(true);
    setStatusText('Packaging download...');
    setError(null);

    try {
      const result = await buildAndDownloadBundle(monsters, selectedLanguages);
      setDownloadInfo(result);
      setAutoDownloaded(true);
    } catch (downloadError) {
      setError(getErrorMessage(downloadError));
    } finally {
      setIsDownloading(false);
      setStatusText('');
      downloadLockRef.current = false;
    }
  };

  useEffect(() => {
    if (
      !isGenerating &&
      !isTranslating &&
      !isDownloading &&
      !generationLockRef.current &&
      nextBatchCount > 0
    ) {
      void handleGenerateBatch();
    }
  }, [isGenerating, isTranslating, isDownloading, nextBatchCount]);

  useEffect(() => {
    if (
      generationDone &&
      needsTransliteration &&
      !isTranslating &&
      !isGenerating &&
      !isDownloading &&
      !translateLockRef.current
    ) {
      void handleTranslateNames();
    }
  }, [generationDone, needsTransliteration, isTranslating, isGenerating, isDownloading]);

  useEffect(() => {
    if (
      everythingReady &&
      !autoDownloaded &&
      !isDownloading &&
      !isGenerating &&
      !isTranslating &&
      !isAnyRetrying &&
      !downloadLockRef.current
    ) {
      void runAutoDownload();
    }
  }, [
    everythingReady,
    autoDownloaded,
    isDownloading,
    isGenerating,
    isTranslating,
    isAnyRetrying,
  ]);

  const totalCount = activeObjectives.length;
  const errorCount = monsters.filter((monster) => monster.status === 'error').length;
  const inflightCount = monsters.filter(
    (monster) => monster.status === 'queued' || monster.status === 'naming' || monster.status === 'rendering',
  ).length;

  const autoStatusLabel = isDownloading
    ? `Packaging ${downloadInfo?.folderName || 'download'}...`
    : isGenerating
      ? statusText || `Generating ${completedCount + inflightCount}/${totalCount}`
      : isTranslating
        ? statusText || 'Transliterating monster names...'
        : isAnyRetrying
          ? `Retrying ${retryingIds.size} monster${retryingIds.size === 1 ? '' : 's'}`
          : nextBatchCount > 0
            ? `Auto-generating next ${nextBatchCount}`
            : autoDownloaded
              ? `Saved ${downloadInfo?.fileName || 'bundle'} to Downloads`
              : totalCount === 0
                ? 'Waiting for LOs'
                : everythingReady
                  ? 'Preparing download...'
                  : 'Idle';

  return (
    <div className="min-h-screen bg-[#0A0A0A] text-[#F4F4F4] selection:bg-[#F2C94C] selection:text-black">
      <header className="sticky top-0 z-10 border-b border-white/10 bg-[#0A0A0A]/90 backdrop-blur">
        <div className="mx-auto flex h-20 max-w-7xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3 text-[#F2C94C]">
            <Dna className="h-6 w-6" />
            <span className="font-serif text-2xl font-bold tracking-tight">EduMonster Creator</span>
          </div>
          <div className="hidden items-center gap-4 font-sans text-xs uppercase tracking-[0.18em] text-white/45 sm:flex">
            <span>{activeObjectives.length} LOs</span>
            <span>{completedCount} Images</span>
            <span>{transliteratedCount} Transliterated</span>
            {errorCount > 0 && <span className="text-red-300">{errorCount} Errors</span>}
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl grid-cols-1 gap-10 px-4 py-10 sm:px-6 lg:grid-cols-12">
        <section className="lg:col-span-4">
          <div className="space-y-6">
            <label className="block">
              <span className="mb-2 block font-sans text-[10px] uppercase tracking-[0.35em] text-white/40">
                LO Sheet
              </span>
              <input className="hidden" type="file" accept=".xlsx,.xls,.csv" onChange={handleWorkbookUpload} />
              <span className="flex cursor-pointer items-center justify-between gap-4 rounded-md border border-dashed border-white/20 bg-white/[0.03] p-4 font-sans text-sm text-white/70 transition hover:border-[#F2C94C] hover:text-[#F2C94C]">
                <span className="flex min-w-0 items-center gap-3">
                  <FileSpreadsheet className="h-5 w-5 shrink-0" />
                  <span className="truncate">{sourceName}</span>
                </span>
                <Upload className="h-4 w-4 shrink-0" />
              </span>
            </label>

            <div className="space-y-2">
              <span className="block font-sans text-[10px] uppercase tracking-[0.35em] text-white/40">
                LO Description
              </span>
              <div className="relative overflow-hidden rounded-md bg-[#F2C94C] p-1 text-black shadow-2xl">
                <textarea
                  value={description}
                  onChange={(event) => {
                    setDescription(event.target.value);
                    setObjectives([]);
                    setSourceName('Manual input');
                  }}
                  rows={7}
                  spellCheck={false}
                  className="relative z-10 w-full resize-none bg-[#F2C94C] p-5 font-serif text-lg font-medium leading-relaxed placeholder-black/50 focus:outline-none"
                  placeholder="Paste one LO description per line"
                />
              </div>
            </div>

            <div className="rounded-md border border-[#F2C94C]/40 bg-[#F2C94C]/5 p-4">
              <div className="flex items-center gap-3">
                {isGenerating || isTranslating || isDownloading || isAnyRetrying ? (
                  <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#F2C94C]" />
                ) : autoDownloaded ? (
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-[#F2C94C]" />
                ) : (
                  <Sparkles className="h-5 w-5 shrink-0 text-[#F2C94C]" />
                )}
                <div className="min-w-0">
                  <p className="font-sans text-[10px] uppercase tracking-[0.28em] text-white/45">Auto Pipeline</p>
                  <p className="font-sans text-sm text-white/85">{autoStatusLabel}</p>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 font-sans text-[11px] text-white/60">
                <div>
                  <span className="block text-white/35">Done</span>
                  <span className="text-white/85">
                    {completedCount}/{totalCount}
                  </span>
                </div>
                <div>
                  <span className="block text-white/35">In flight</span>
                  <span className="text-white/85">{inflightCount}</span>
                </div>
                <div>
                  <span className="block text-white/35">Errors</span>
                  <span className={errorCount ? 'text-red-300' : 'text-white/85'}>{errorCount}</span>
                </div>
              </div>
              {downloadInfo && autoDownloaded && (
                <p className="mt-3 break-all font-sans text-[11px] text-white/45">
                  Saved <span className="text-[#F2C94C]">{downloadInfo.fileName}</span> ({downloadInfo.monsterCount}{' '}
                  monsters) to your browser's Downloads folder. Unzip to get the{' '}
                  <span className="text-[#F2C94C]">{downloadInfo.folderName}</span> folder with images and Excel.
                </p>
              )}
            </div>

            <div className="rounded-md border border-white/10 bg-white/[0.03] p-4">
              <div className="mb-3 flex items-center justify-between gap-4">
                <span className="font-sans text-[10px] uppercase tracking-[0.28em] text-white/40">Batch Size</span>
                <span className="font-sans text-xs text-white/45">{remainingObjectives.length} remaining</span>
              </div>
              <div className="grid grid-cols-4 gap-2">
                {BATCH_SIZE_OPTIONS.map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setBatchSize(size)}
                    disabled={isGenerating}
                    className={`rounded border px-3 py-2 font-sans text-sm transition disabled:cursor-not-allowed disabled:opacity-50 ${
                      batchSize === size
                        ? 'border-[#F2C94C] bg-[#F2C94C] text-black'
                        : 'border-white/10 text-white/70 hover:border-[#F2C94C] hover:text-[#F2C94C]'
                    }`}
                  >
                    {size}
                  </button>
                ))}
              </div>
              <p className="mt-3 font-sans text-xs leading-relaxed text-white/45">
                Generation runs automatically in batches and carries every used name forward to avoid duplicates.
              </p>
            </div>

            <div className="rounded-md border border-white/10 bg-white/[0.03] p-4">
              <div className="mb-4 flex items-center gap-2 font-sans text-[10px] uppercase tracking-[0.28em] text-white/40">
                <Languages className="h-4 w-4" />
                Transliterate Names
              </div>
              <div className="grid grid-cols-2 gap-2">
                {LANGUAGE_OPTIONS.map((language) => (
                  <label
                    key={language.code}
                    className="flex cursor-pointer items-center gap-2 rounded border border-white/10 px-3 py-2 font-sans text-sm text-white/70"
                  >
                    <input
                      type="checkbox"
                      checked={selectedLanguageCodes.includes(language.code)}
                      onChange={() => handleLanguageToggle(language.code)}
                      className="accent-[#F2C94C]"
                    />
                    {language.name}
                  </label>
                ))}
              </div>
              <p className="mt-3 font-sans text-[11px] leading-relaxed text-white/45">
                Selected scripts are auto-applied after every monster is rendered, then included in the Excel sheet.
              </p>
            </div>

            <div className="rounded-md border border-white/10 bg-white/[0.03] p-4">
              <div className="mb-3 flex items-center gap-2 font-sans text-[10px] uppercase tracking-[0.28em] text-white/40">
                <Minimize2 className="h-4 w-4" />
                Compress PNGs
              </div>
              <label className="block">
                <input
                  className="hidden"
                  type="file"
                  accept="image/png,.png"
                  multiple
                  onChange={handleCompressUpload}
                  disabled={isCompressing}
                />
                <span className="flex cursor-pointer items-center justify-between gap-4 rounded-md border border-dashed border-white/20 bg-white/[0.03] p-4 font-sans text-sm text-white/70 transition hover:border-[#F2C94C] hover:text-[#F2C94C]">
                  <span className="flex min-w-0 items-center gap-3">
                    {isCompressing ? (
                      <Loader2 className="h-5 w-5 shrink-0 animate-spin" />
                    ) : (
                      <Upload className="h-5 w-5 shrink-0" />
                    )}
                    <span className="truncate">
                      {isCompressing ? 'Compressing...' : 'Upload PNGs to shrink under 80 KB'}
                    </span>
                  </span>
                </span>
              </label>
              <p className="mt-3 font-sans text-[11px] leading-relaxed text-white/45">
                Re-upload already-downloaded monster PNGs. Each one is brought under {Math.round(MAX_PNG_BYTES / 1024)} KB
                with its pixel dimensions left unchanged.
              </p>

              {compressError && (
                <p className="mt-3 break-words rounded border border-red-500/20 bg-red-500/10 p-3 font-sans text-[11px] text-red-300">
                  {compressError}
                </p>
              )}

              {compressedImages.length > 0 && (
                <div className="mt-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-sans text-[11px] text-white/45">
                      {compressedImages.length} compressed
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void downloadCompressedZip()}
                        className="inline-flex items-center gap-2 font-sans text-[11px] uppercase tracking-[0.16em] text-[#F2C94C] transition hover:underline"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download all (.zip)
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompressedImages([])}
                        className="font-sans text-[11px] uppercase tracking-[0.16em] text-white/40 transition hover:text-white/70"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <ul className="space-y-2">
                    {compressedImages.map((image, index) => {
                      const under = image.compressedBytes <= MAX_PNG_BYTES;
                      return (
                        <li
                          key={`${image.name}-${index}`}
                          className="flex items-center justify-between gap-3 rounded border border-white/10 bg-black/20 px-3 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-sans text-xs text-white/80">{image.name}</p>
                            <p className="font-sans text-[11px] text-white/45">
                              {formatBytes(image.originalBytes)} → {' '}
                              <span className={under ? 'text-[#F2C94C]' : 'text-red-300'}>
                                {formatBytes(image.compressedBytes)}
                              </span>{' '}
                              · {image.width}×{image.height}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => downloadCompressedImage(image)}
                            className="inline-flex shrink-0 items-center gap-1.5 rounded border border-white/20 px-2.5 py-1.5 font-sans text-[11px] uppercase tracking-[0.14em] text-white/70 transition hover:border-[#F2C94C] hover:text-[#F2C94C]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Get
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>

            {downloadInfo && (
              <button
                type="button"
                onClick={() => void runAutoDownload()}
                disabled={isDownloading || !completedCount}
                className="flex w-full items-center justify-center gap-3 rounded-md border border-white/15 px-4 py-3 font-sans text-xs uppercase tracking-[0.18em] text-white/70 transition hover:border-[#F2C94C] hover:text-[#F2C94C] disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isDownloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {isDownloading ? 'Packaging...' : 'Re-download Bundle'}
              </button>
            )}

            {error && (
              <div className="flex gap-3 rounded-md border border-red-500/30 bg-red-500/10 p-4 font-sans text-sm text-red-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}
          </div>
        </section>

        <section className="lg:col-span-8">
          {monsters.length === 0 ? (
            <div className="flex min-h-96 flex-col items-center justify-center rounded-md border border-dashed border-white/10 text-white/25">
              <ImageIcon className="mb-4 h-12 w-12" />
              <p className="font-sans text-sm uppercase tracking-[0.24em]">No Monsters Queued</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
              {monsters.map((monster) => {
                const isRetryingThis = retryingIds.has(monster.id);
                return (
                  <article key={monster.id} className="overflow-hidden rounded-md border border-white/10 bg-[#0d0d0d]">
                    <div className="flex items-start justify-between gap-4 border-b border-white/10 bg-[#111] p-5">
                      <div className="min-w-0">
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          {monster.loCode && (
                            <span className="rounded bg-[#F2C94C] px-2 py-1 font-sans text-[10px] font-bold uppercase tracking-[0.12em] text-black">
                              {monster.loCode}
                            </span>
                          )}
                          <span className="font-sans text-[10px] uppercase tracking-[0.18em] text-white/35">
                            {isRetryingThis ? 'Retrying' : statusLabel(monster.status)}
                          </span>
                        </div>
                        <h2 className="break-words font-serif text-3xl font-bold leading-none tracking-tight text-white">
                          {monster.englishName || 'Waiting for name'}
                        </h2>
                      </div>
                      {monster.status === 'complete' ? (
                        <CheckCircle2 className="h-5 w-5 shrink-0 text-[#F2C94C]" />
                      ) : monster.status === 'error' ? (
                        <AlertCircle className="h-5 w-5 shrink-0 text-red-400" />
                      ) : (
                        <Loader2 className="h-5 w-5 shrink-0 animate-spin text-white/30" />
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-[42%_1fr]">
                      <div className="flex min-h-72 items-center justify-center border-b border-white/10 bg-[#303030] p-5 md:border-b-0 md:border-r">
                        {monster.imageUrl ? (
                          <img
                            src={monster.imageUrl}
                            alt={monster.englishName}
                            className="aspect-square w-full max-w-64 rounded object-contain"
                          />
                        ) : (
                          <div className="flex aspect-square w-full max-w-64 items-center justify-center rounded border border-white/10 bg-black/20">
                            {monster.status === 'error' ? (
                              <AlertCircle className="h-9 w-9 text-red-300/70" />
                            ) : (
                              <Loader2 className="h-9 w-9 animate-spin text-white/25" />
                            )}
                          </div>
                        )}
                      </div>

                      <div className="space-y-5 p-5">
                        {monster.loName && (
                          <div>
                            <span className="mb-1 block font-sans text-[9px] uppercase tracking-[0.22em] text-white/35">
                              LO Name
                            </span>
                            <p className="font-sans text-sm text-white/70">{monster.loName}</p>
                          </div>
                        )}

                        <div>
                          <span className="mb-1 block font-sans text-[9px] uppercase tracking-[0.22em] text-white/35">
                            Description
                          </span>
                          <p className="line-clamp-5 font-serif text-base leading-relaxed text-white/85">
                            {monster.descriptionInput}
                          </p>
                        </div>

                        {monster.designRationale && (
                          <div>
                            <span className="mb-1 block font-sans text-[9px] uppercase tracking-[0.22em] text-white/35">
                              Rationale
                            </span>
                            <p className="font-sans text-sm leading-relaxed text-white/60">{monster.designRationale}</p>
                          </div>
                        )}

                        {monster.translations?.length ? (
                          <div>
                            <span className="mb-2 block font-sans text-[9px] uppercase tracking-[0.22em] text-white/35">
                              Transliterations
                            </span>
                            <div className="flex flex-wrap gap-2">
                              {monster.translations.map((translation) => (
                                <span
                                  key={`${translation.languageCode}-${translation.transliteratedName}`}
                                  className="rounded border border-[#F2C94C]/30 px-2 py-1 font-sans text-sm text-[#F2C94C]"
                                >
                                  {translation.languageName}: {translation.transliteratedName}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : null}

                        {monster.error && (
                          <p className="rounded border border-red-500/20 bg-red-500/10 p-3 font-sans text-sm text-red-300">
                            {monster.error}
                          </p>
                        )}

                        <div className="flex flex-wrap gap-2">
                          {monster.status === 'error' && (
                            <button
                              type="button"
                              onClick={() => void handleRetry(monster.id)}
                              disabled={isRetryingThis}
                              className="inline-flex items-center gap-2 rounded-md border border-[#F2C94C]/60 bg-[#F2C94C]/10 px-3 py-2 font-sans text-xs uppercase tracking-[0.16em] text-[#F2C94C] transition hover:bg-[#F2C94C] hover:text-black disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {isRetryingThis ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <RefreshCw className="h-4 w-4" />
                              )}
                              {isRetryingThis ? 'Retrying' : 'Retry'}
                            </button>
                          )}
                          {monster.imageUrl && (
                            <a
                              href={monster.imageUrl}
                              download={`${safeFileName(monster.englishName)}.png`}
                              className="inline-flex items-center gap-2 rounded-md border border-white/20 px-3 py-2 font-sans text-xs uppercase tracking-[0.16em] text-white/70 transition hover:border-[#F2C94C] hover:text-[#F2C94C]"
                            >
                              <Download className="h-4 w-4" />
                              Image
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
