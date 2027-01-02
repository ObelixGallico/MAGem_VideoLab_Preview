/*
 * MODIFICA: 01/01/2027 - correzioni integrità salvataggio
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
  async function findVideoHandle(directory, markerId) {
    const matches = [];
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind !== "file" || !/\\.mp4$/i.test(name)) continue;
      try {
        const file = await handle.getFile();
        const meta = Reader.read(await file.arrayBuffer());
        if (meta.magemMarkerId === markerId) matches.push(handle);
      } catch (_) { /* Un MP4 non leggibile non può essere candidato. */ }
    }
    if (matches.length === 0) fail("Nessun MP4 nella cartella autorizzata possiede il MAGem_Marker_ID del filmato aperto.");
    if (matches.length > 1) fail("Più MP4 nella cartella possiedono lo stesso MAGem_Marker_ID. Salvataggio annullato per ambiguità.");
    return matches[0];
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
  async function at(stage, operation) {
    try { return await operation(); }
    catch (error) {
      const detail = error && typeof error.message === "string" ? error.message : String(error);
      const wrapped = new Error(stage + ": " + detail);
      wrapped.name = error?.name || "Error";
      wrapped.cause = error;
      if (error?.saved) wrapped.saved = error.saved;
      throw wrapped;
    }
  }
  async function save(context) {
    if (!window.isSecureContext || !window.showDirectoryPicker) fail("Accesso alle cartelle non supportato da questo browser.");
    if (!context?.file || !context?.bytes || !Array.isArray(context.markers)) fail("Sessione VideoLab incompleta.");
    const sourceBytes = new Uint8Array(context.bytes);
    const sourceHash = await at("Calcolo hash del video in memoria", () => digest(sourceBytes));
    let meta = Reader.read(sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset+sourceBytes.byteLength));
    // Il Folder_ID identifica l'associazione logica del MP4 alla cartella.
    // Se il permesso dell'handle è perso, la nuova selezione deve recuperare
    // l'ID già scritto nel MP4, non crearne uno diverso.
    let folderId = context.lastSaved?.folderId || meta.magemFolderId || null;
    const record = folderId ? await at("Lettura registro cartelle", () => DB.get(folderId)) : null;
    let directory = record?.handle || null;
    let directoryNeedsRegistration = false;
    if (directory && await at("Verifica permesso cartella registrata", () => DB.permission(directory, true)) !== "granted") directory = null;
    if (!directory) {
      directory = await at("Selezione cartella di destinazione", () => window.showDirectoryPicker({mode:"readwrite"}));
      directoryNeedsRegistration = true;
    }

    if (!meta.magemMarkerId || meta.needsMigration) fail("MAGem_Marker_ID assente o da migrare. Avvia il Marker ID Manager sulla cartella e poi ricarica il filmato.");
    const markerId = meta.magemMarkerId;
    const fileHandle = await at("Ricerca del MP4 tramite MAGem_Marker_ID", () => findVideoHandle(directory, markerId));
    const diskFile = await at("Lettura del MP4 nella cartella selezionata", () => fileHandle.getFile());
    const diskBytes = await at("Lettura dei dati MP4", () => diskFile.arrayBuffer());
    const diskHash = await at("Verifica integrità del MP4", () => digest(diskBytes));
    let output;
    if (context.lastSaved?.sha256) {
      if (diskHash !== context.lastSaved.sha256) fail("Il MP4 sul disco è cambiato dopo l'ultimo salvataggio. Ricaricalo prima di continuare.");
      output = new Uint8Array(diskBytes);
      meta = Reader.read(diskBytes);
      if (meta.magemFolderId !== folderId)
        fail("Il Folder_ID del MP4 selezionato non coincide con l'associazione dell'ultimo salvataggio. Nessuna modifica eseguita.");
    } else {
      if (diskFile.size !== sourceBytes.length || diskHash !== sourceHash)
        fail("Il file nella cartella non coincide con il MP4 aperto in VideoLab. Nessuna modifica eseguita.");
      output = sourceBytes;
      // Un file già identificato conserva il proprio Folder_ID.
      if (meta.magemFolderId) folderId = meta.magemFolderId;
    }

    // Solo dopo aver verificato che nella cartella selezionata si trova
    // il MP4 atteso, aggiorniamo l'handle associato al medesimo Folder_ID.
    if (!folderId) folderId = DB.generateId();
    if (directoryNeedsRegistration) await at("Registrazione della cartella autorizzata", () => DB.put(folderId, directory));

    output = Writer.buildFile(output, Writer.prepareWriteFolder(output, folderId));
    const verifiedMeta = Reader.read(output.buffer.slice(output.byteOffset, output.byteOffset+output.byteLength));
    if (verifiedMeta.magemMarkerId !== markerId || verifiedMeta.magemFolderId !== folderId)
      fail("Verifica degli identificativi MP4 non riuscita.");
    const outputHash = await digest(output);
    // Il browser prepara una copia temporanea interna e sostituisce il file solo al close.
    const savedFile = await at("Scrittura e verifica del MP4", () => writeVerified(fileHandle, output, outputHash));
    const baseName = context.file.name.replace(/\.[^.]+$/, "");
    const jsonName = baseName + ".json";
    try {
      const jsonHandle = await at("Creazione del file JSON", () => directory.getFileHandle(jsonName, {create:true}));
      const payload = {
        format:"MAGem-VideoLab-Markers",
        schemaVersion:3,
        MAGem_Marker_ID:markerId,
        sha256:outputHash,
        video:{
          ...context.identity,
          fileSize:savedFile.size,
          lastModified:savedFile.lastModified || context.identity.lastModified || 0
        },
        markers:context.markers
      };
      const jsonText = JSON.stringify(payload,null,2);
      const writable = await at("Apertura del JSON per la scrittura", () => jsonHandle.createWritable());
      try { await writable.write(jsonText); await writable.close(); }
      catch (error) { try { await writable.abort(); } catch (_) {} throw error; }

      // Rilettura effettiva del JSON appena scritto.
      const savedJsonFile = await at("Rilettura del JSON salvato", () => jsonHandle.getFile());
      const savedJsonText = await at("Lettura del JSON salvato", () => savedJsonFile.text());
      let checkedPayload;
      try { checkedPayload = JSON.parse(savedJsonText); }
      catch (_) { fail("Il JSON scritto non è leggibile o non è JSON valido."); }
      if (
        checkedPayload.format !== payload.format ||
        checkedPayload.schemaVersion !== payload.schemaVersion ||
        checkedPayload.MAGem_Marker_ID !== payload.MAGem_Marker_ID ||
        checkedPayload.sha256 !== payload.sha256 ||
        JSON.stringify(checkedPayload.video) !== JSON.stringify(payload.video) ||
        JSON.stringify(checkedPayload.markers) !== JSON.stringify(payload.markers)
      ) fail("Verifica del JSON dopo la scrittura non riuscita.");
    } catch (error) {
      // Il MP4 è già stato scritto e verificato: anche se il JSON fallisce,
      // restituiamo al chiamante il buffer aggiornato per evitare divergenze in memoria.
      error.saved = {
        markerId,folderId,sha256:outputHash,
        fileSize:savedFile.size,
        lastModified:savedFile.lastModified || context.identity.lastModified || 0,
        bytes:output.buffer.slice(output.byteOffset,output.byteOffset+output.byteLength)
      };
      throw error;
    }
    return {
      markerId,folderId,sha256:outputHash,jsonName,
      fileSize:savedFile.size,
      lastModified:savedFile.lastModified || context.identity.lastModified || 0,
      bytes:output.buffer.slice(output.byteOffset,output.byteOffset+output.byteLength)
    };
  }
  window.MAGemSaveService = Object.freeze({save,digest});
})();
