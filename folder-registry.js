"use strict";

/*
 * MODIFICA: 16/12/2026 - 22:20 CET
 * DESCRIZIONE: introduce il registro IndexedDB delle directory MAGem, con Folder_ID automatico e stabile.
 * MOTIVO: associare un identificatore indipendente dal nome della cartella al relativo directory handle.
 * AMBITO: infrastruttura DEV; nessuna modifica ai file MP4 e nessuna autorizzazione richiesta all'avvio.
 */
(() => {
  const DB_NAME = "MAGem_Folder_Routing";
  const DB_VERSION = 1;
  const STORE = "folders";
  const PREFIX = "MAGem_Folder_ID_";

  function fail(message) { throw new Error("MAGem Folder Registry: " + message); }

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "folderId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Apertura IndexedDB non riuscita."));
      request.onblocked = () => reject(new Error("Aggiornamento IndexedDB bloccato da un'altra scheda."));
    });
  }

  function transaction(db, mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let result;
      try { result = action(store); }
      catch (error) { reject(error); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error("Transazione IndexedDB non riuscita."));
      tx.onabort = () => reject(tx.error || new Error("Transazione IndexedDB annullata."));
    });
  }

  function generateId() {
    if (!crypto || typeof crypto.randomUUID !== "function") {
      fail("crypto.randomUUID non è disponibile in questo browser.");
    }
    return PREFIX + crypto.randomUUID();
  }

  async function put(folderId, handle) {
    if (typeof folderId !== "string" || !folderId.startsWith(PREFIX)) fail("Folder_ID non valido.");
    if (!handle || handle.kind !== "directory") fail("È richiesto un directory handle.");
    const db = await openDb();
    try {
      await transaction(db, "readwrite", store => store.put({
        folderId, handle, folderName: handle.name || "", updatedAt: new Date().toISOString()
      }));
    } finally { db.close(); }
    return folderId;
  }

  async function get(folderId) {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).get(folderId);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("Lettura IndexedDB non riuscita."));
      });
    } finally { db.close(); }
  }

  async function permission(handle, requestIfNeeded = false) {
    if (!handle || typeof handle.queryPermission !== "function") return "unsupported";
    let state = await handle.queryPermission({ mode: "readwrite" });
    if (state !== "granted" && requestIfNeeded && typeof handle.requestPermission === "function") {
      state = await handle.requestPermission({ mode: "readwrite" });
    }
    return state;
  }

  async function list() {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).getAll();
        request.onsuccess = () => resolve((request.result || []).map(item => ({
          folderId: item.folderId, folderName: item.folderName, updatedAt: item.updatedAt
        })));
        request.onerror = () => reject(request.error || new Error("Elenco IndexedDB non disponibile."));
      });
    } finally { db.close(); }
  }

  async function remove(folderId) {
    const db = await openDb();
    try { await transaction(db, "readwrite", store => store.delete(folderId)); }
    finally { db.close(); }
  }

  async function chooseAndRegister() {
    if (typeof window.showDirectoryPicker !== "function") {
      fail("Il browser non supporta la selezione delle cartelle tramite File System Access API.");
    }
    // Deve essere invocata direttamente da un gesto esplicito dell'utente.
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    const folderId = generateId();
    await put(folderId, handle);
    return { folderId, handle, folderName: handle.name || "" };
  }

  window.MAGemFolderRegistry = Object.freeze({
    generateId, put, get, permission, list, remove, chooseAndRegister,
    databaseName: DB_NAME, storeName: STORE
  });
})();
