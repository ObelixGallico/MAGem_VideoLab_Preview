/*
 * MODIFICA: 02/01/2027 - integrazione Marker ID Manager in VideoLab
 * DESCRIZIONE: prepara in modo idempotente tutti gli MP4 privi di MAGem_Marker_ID nella cartella autorizzata.
 * MOTIVO: applicare in VideoLab il flusso definito nell'architettura unificata v0.5.1.
 * AMBITO: solo DEV; scrittura verificata sul file originale tramite createWritable del browser.
 */
(() => {
  "use strict";
  const Reader = window.MAGemMP4Reader;
  const Writer = window.MAGemMP4Writer;
  const Registry = window.MAGemFolderRegistry;
  const isMp4 = name => /\\.mp4$/i.test(name);
  function newMarkerId() {
    const d = new Date(), p = n => String(n).padStart(2, "0");
    const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    return stamp + "_" + crypto.randomUUID();
  }
  async function prepareFile(handle, folderId) {
    const file = await handle.getFile();
    const source = new Uint8Array(await file.arrayBuffer());
    const meta = Reader.read(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
    const markerId = meta.magemMarkerId || newMarkerId();
    const needsMarkerWrite = !meta.magemMarkerId || meta.needsMigration;
    const needsFolderWrite = !meta.magemFolderId;
    if (!needsMarkerWrite && !needsFolderWrite) return { status: "skipped", name: file.name, markerId };
    let output = source;
    if (needsMarkerWrite) output = Writer.buildFile(output, Writer.prepareWrite(output, markerId));
    if (needsFolderWrite) output = Writer.buildFile(output, Writer.prepareWriteFolder(output, folderId));
    const writable = await handle.createWritable();
    try { await writable.write(output); await writable.close(); }
    catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
    const saved = await handle.getFile();
    const check = Reader.read(await saved.arrayBuffer());
    if (check.magemMarkerId !== markerId || check.needsMigration || check.magemFolderId !== (meta.magemFolderId || folderId))
      throw new Error("Rilettura degli identificativi non corrispondente.");
    if (saved.size !== output.byteLength) throw new Error("Dimensione MP4 dopo la scrittura non corrispondente.");
    return { status: "prepared", name: file.name, markerId };
  }
  async function prepareDirectory(directory, onProgress = () => {}) {
    if (!directory || directory.kind !== "directory") throw new Error("Cartella non valida.");
    let folderId = null;
    const items = [];
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind === "file" && isMp4(name)) items.push({ name, handle });
    }
    const existing = [];
    for (const item of items) {
      try {
        const file = await item.handle.getFile();
        const meta = Reader.read(await file.arrayBuffer());
        if (meta.magemFolderId) existing.push(meta.magemFolderId);
      } catch (_) {}
    }
    const distinct = [...new Set(existing)];
    if (distinct.length > 1) throw new Error("La cartella contiene MAGem_Folder_ID discordanti. Preparazione interrotta senza scritture.");
    folderId = distinct[0] || Registry.generateId();
    await Registry.put(folderId, directory);
    const result = { total: items.length, skipped: 0, prepared: 0, failed: [] };
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      try {
        const outcome = await prepareFile(item.handle, folderId);
        if (outcome.status === "prepared") result.prepared++;
        else result.skipped++;
      } catch (error) {
        result.failed.push({ name: item.name, error: error?.message || String(error) });
      }
      onProgress({ current: i + 1, total: items.length, name: item.name, result });
    }
    result.folderId = folderId;
    return result;
  }
  window.MAGemMarkerIdManager = Object.freeze({ prepareDirectory });
})();
