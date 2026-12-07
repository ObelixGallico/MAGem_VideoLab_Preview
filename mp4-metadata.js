/*
 * MODIFICA: 07/12/2026 - 19:16 (Europe/Rome)
 * DESCRIZIONE: aggiunge la scrittura e la verifica del metadato persistente MAGem_ID nei file MP4
 *              mediante FFmpeg.wasm, senza ricodificare audio o video.
 * MOTIVO: portare nel VideoLab la procedura di scrittura metadata già verificata con FFmpeg
 *         esterno e consentire il collegamento stabile fra MP4 e JSON marker.
 *
 * Nota tecnica: la libreria FFmpeg.wasm viene caricata on demand da CDN.
 * La funzione restituisce il nuovo File solo dopo aver verificato la rilettura del MAGem_ID.
 * Il chiamante deve conservare una copia di sicurezza prima di sostituire il file originale.
 */
const FFMPEG_VERSION = "0.12.10";
const CORE_VERSION = "0.12.6";

let ffmpegInstance = null;
let ffmpegLoadPromise = null;

async function getFFmpeg(onLog = () => {}) {
  if (ffmpegInstance) return ffmpegInstance;
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async () => {
    const { FFmpeg } = await import(
      `https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@${FFMPEG_VERSION}/dist/esm/index.js`
    );
    const { toBlobURL } = await import(
      `https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/dist/esm/index.js`
    );
    const ffmpeg = new FFmpeg();
    ffmpeg.on("log", ({ message }) => onLog(message));
    const base = `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${CORE_VERSION}/dist/umd`;
    const coreURL = await toBlobURL(`${base}/ffmpeg-core.js`, "text/javascript");
    const wasmURL = await toBlobURL(`${base}/ffmpeg-core.wasm`, "application/wasm");
    await ffmpeg.load({ coreURL, wasmURL });
    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })().catch(error => {
    ffmpegLoadPromise = null;
    throw error;
  });
  return ffmpegLoadPromise;
}

function makeMAGemId(date = new Date()) {
  const pad = value => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "_",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join("");
}

function parseFFMetadata(text) {
  const result = {};
  for (const line of String(text).split(/\r?\n/)) {
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    result[key] = value.replace(/\\([\\=;#])/g, "$1");
  }
  return result;
}

async function extractMetadata(ffmpeg, inputName) {
  try { await ffmpeg.deleteFile("magem-metadata.txt"); } catch (_) {}
  const code = await ffmpeg.exec([
    "-i", inputName,
    "-f", "ffmetadata",
    "magem-metadata.txt"
  ]);
  if (code !== 0) throw new Error("FFmpeg non è riuscito a leggere i metadati MP4.");
  const bytes = await ffmpeg.readFile("magem-metadata.txt");
  return parseFFMetadata(new TextDecoder().decode(bytes));
}

/**
 * Inserisce MAGem_ID senza ricodifica.
 * Non modifica il file ricevuto: restituisce un nuovo File verificato.
 */
export async function writeMAGemId(file, requestedId = null, onProgress = () => {}) {
  if (!(file instanceof File)) throw new TypeError("È necessario un file MP4.");
  if (!/\.(mp4|m4v|mov)$/i.test(file.name)) {
    throw new Error("Il formato del file non è MP4/M4V/MOV.");
  }

  const ffmpeg = await getFFmpeg(onProgress);
  const inputName = "magem-input.mp4";
  const outputName = "magem-output.mp4";
  for (const name of [inputName, outputName, "magem-metadata.txt"]) {
    try { await ffmpeg.deleteFile(name); } catch (_) {}
  }

  const inputBytes = new Uint8Array(await file.arrayBuffer());
  await ffmpeg.writeFile(inputName, inputBytes);
  onProgress("Lettura dei metadati esistenti…");
  const existingMetadata = await extractMetadata(ffmpeg, inputName);
  const existingId = existingMetadata.MAGem_ID || existingMetadata.magem_id || null;
  const magemId = existingId || requestedId || makeMAGemId();

  if (!/^\d{8}_\d{6}$/.test(magemId)) {
    throw new Error("MAGem_ID non valido: formato richiesto YYYYMMDD_HHmmss.");
  }

  if (existingId === magemId) {
    return { file, magemId, changed: false, metadata: existingMetadata };
  }

  onProgress("Scrittura MAGem_ID senza ricodifica audio/video…");
  const exitCode = await ffmpeg.exec([
    "-i", inputName,
    "-map", "0",
    "-map_metadata", "0",
    "-c", "copy",
    "-metadata", `MAGem_ID=${magemId}`,
    "-movflags", "use_metadata_tags",
    outputName
  ]);
  if (exitCode !== 0) throw new Error("Scrittura dei metadati MP4 non riuscita.");

  const outputBytes = await ffmpeg.readFile(outputName);
  if (!outputBytes || !outputBytes.length) throw new Error("FFmpeg ha prodotto un file vuoto.");
  onProgress("Verifica del MAGem_ID scritto…");
  const outputMetadata = await extractMetadata(ffmpeg, outputName);
  const verifiedId = outputMetadata.MAGem_ID || outputMetadata.magem_id;
  if (verifiedId !== magemId) {
    throw new Error("Verifica fallita: MAGem_ID non risulta presente nei metadati del nuovo MP4.");
  }

  const resultFile = new File([outputBytes], file.name, {
    type: file.type || "video/mp4",
    lastModified: Date.now()
  });
  return { file: resultFile, magemId, changed: true, metadata: outputMetadata };
}


/*
 * MODIFICA: 07/12/2026 - 20:21 (Europe/Rome)
 * DESCRIZIONE: aggiunge la lettura del MAGem_ID già presente nei metadati MP4.
 * MOTIVO: consentire al VideoLab di verificare la corrispondenza fra identità MP4 e JSON
 *         senza generare un nuovo identificativo a ogni caricamento.
 */
export async function readMAGemId(file, onProgress = () => {}) {
  if (!(file instanceof File)) throw new TypeError("È necessario un file MP4.");
  const ffmpeg = await getFFmpeg(onProgress);
  const inputName = "magem-read-input.mp4";
  try { await ffmpeg.deleteFile(inputName); } catch (_) {}
  try {
    const inputBytes = new Uint8Array(await file.arrayBuffer());
    await ffmpeg.writeFile(inputName, inputBytes);
    onProgress("Lettura del MAGem_ID nei metadati MP4…");
    const metadata = await extractMetadata(ffmpeg, inputName);
    const value = metadata.MAGem_ID || metadata.magem_id || null;
    if (value !== null && !/^\d{8}_\d{6}$/.test(value)) {
      throw new Error("Il MAGem_ID presente nei metadati MP4 non rispetta il formato previsto.");
    }
    return value;
  } finally {
    try { await ffmpeg.deleteFile(inputName); } catch (_) {}
    try { await ffmpeg.deleteFile("magem-metadata.txt"); } catch (_) {}
  }
}

export { makeMAGemId };

