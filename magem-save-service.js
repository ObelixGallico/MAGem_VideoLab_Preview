/*
 * MODIFICA: 17/12/2026 - 22:xx CET
 * DESCRIZIONE: integra il salvataggio JSON con Marker ID Manager in VideoLab DEV.
 * MOTIVO: associare il JSON al MP4 tramite Marker_ID e SHA-256 e salvare nella cartella originale.
 * AMBITO: solo DEV; createWritable usa il buffer temporaneo gestito dal browser per sostituire il file al close.
 */
(() => {
  "use strict";
  const DB = window.MAGemFolderRegistry;
  const Reader = window.MAGemMP4Reader;
  const Writer = window.MAGemMP4Writer;
  const fail = message => { throw new Error(message); };
  const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
  async function digest(bytes) { return hex(await crypto.subtle.digest("SHA-256", bytes)); }
  function newMarkerId() {
    const d = new Date(), p = n => String(n).padStart(2,"0");
    return d.getUTCFullYear()+p(d.getUTCMonth()+1)+p(d.getUTCDate())+"_"+
      p(d.getUTCHours())+p(d.getUTCMinutes())+p(d.getUTCSeconds())+"_"+crypto.randomUUID();
  }
  async function writeVerified(fileHandle, bytes, expectedHash) {
    const writable = await fileHandle.createWritable();
    try { await writable.write(bytes); await writable.close(); }
    catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
    const saved = await fileHandle.getFile();
    if (saved.size !== bytes.byteLength || await digest(await saved.arrayBuffer()) !== expectedHash)
      fail("Verifica del MP4 dopo la scrittura non riuscita.");
    return saved;
  }
  async function save(context) {
    if (!window.isSecureContext || !window.showDirectoryPicker) fail("Accesso alle cartelle non supportato da questo browser.");
    if (!context?.file || !context?.bytes || !Array.isArray(context.markers)) fail("Sessione VideoLab incompleta.");
    const sourceBytes = new Uint8Array(context.bytes);
    const sourceHash = await digest(sourceBytes);
    let meta = Reader.read(sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset+sourceBytes.byteLength));
    let folderId = context.lastSaved?.folderId || meta.magemFolderId || null;
    let record = folderId ? await DB.get(folderId) : null;
    let directory = record?.handle || null;
    if (directory && await DB.permission(directory, true) !== "granted") directory = null;
    if (!directory) {
      directory = await window.showDirectoryPicker({mode:"readwrite"});
      folderId = folderId || DB.generateId();
      await DB.put(folderId, directory);
    }
    const fileHandle = await directory.getFileHandle(context.file.name, {create:false});
    const diskFile = await fileHandle.getFile();
    const diskBytes = await diskFile.arrayBuffer();
    const diskHash = await digest(diskBytes);
    let output;
    if (context.lastSaved?.sha256) {
      if (diskHash !== context.lastSaved.sha256) fail("Il MP4 sul disco è cambiato dopo l'ultimo salvataggio. Ricaricalo prima di continuare.");
      output = new Uint8Array(diskBytes);
      meta = Reader.read(diskBytes);
      folderId = meta.magemFolderId;
    } else {
      if (diskFile.size !== sourceBytes.length || diskHash !== sourceHash)
        fail("Il file nella cartella non coincide con il MP4 aperto in VideoLab. Nessuna modifica eseguita.");
      output = sourceBytes;
    }
    const markerId = meta.magemMarkerId || newMarkerId();
    if (!folderId) fail("Folder_ID non assegnato alla cartella selezionata.");
    output = Writer.buildFile(output, Writer.prepareWrite(output, markerId));
    output = Writer.buildFile(output, Writer.prepareWriteFolder(output, folderId));
    const verifiedMeta = Reader.read(output.buffer.slice(output.byteOffset, output.byteOffset+output.byteLength));
    if (verifiedMeta.magemMarkerId !== markerId || verifiedMeta.magemFolderId !== folderId)
      fail("Verifica degli identificativi MP4 non riuscita.");
    const outputHash = await digest(output);
    // Il browser prepara una copia temporanea interna e sostituisce il file solo al close.
    const savedFile = await writeVerified(fileHandle, output, outputHash);
    const baseName = context.file.name.replace(/\.[^.]+$/, "");
    const jsonName = baseName + ".json";
    try {
      const jsonHandle = await directory.getFileHandle(jsonName, {create:true});
      const payload = {
        format:"MAGem-VideoLab-Markers",
        schemaVersion:3,
        MAGem_Marker_ID:markerId,
        sha256:outputHash,
        video:{...context.identity,fileSize:savedFile.size},
        markers:context.markers
      };
      const writable = await jsonHandle.createWritable();
      try { await writable.write(JSON.stringify(payload,null,2)); await writable.close(); }
      catch (error) { try { await writable.abort(); } catch (_) {} throw error; }
    } catch (error) {
      error.saved = {markerId,folderId,sha256:outputHash};
      throw error;
    }
    return {markerId,folderId,sha256:outputHash,jsonName,fileSize:savedFile.size};
  }
  window.MAGemSaveService = Object.freeze({save,digest});
})();
