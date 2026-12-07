
"use strict";

/* MAGem VideoLab - Modulo Marcatori v2.0
   Unica entità registrata: marker.
   Gli intervalli si ricavano da due marker.
*/

(() => {
  const state = { items: [] };
  let markersDirty = false;
  let jsonLoaded = false;
  let insertionActive = false, insertionFrame = null, selectedMarkerId = null, videoReady = false;
  let videoSha256 = null;
  let videoHashPromise = null;
  let magemId = null;
  const $m = id => document.getElementById(id);

  window.addEventListener("magemMetadataUpdated", event => {
    magemId = event.detail?.MAGem_ID || null;
  });

  /*
   * MODIFICA: 04/12/2026 - 11:26
   * DESCRIZIONE: calcola l'impronta SHA-256 dei byte del video già caricati dal Player.
   * MOTIVO: identificare il contenuto effettivo del filmato, indipendentemente dal nome file.
   */
  async function calculateVideoSHA256(buffer) {
    if (!buffer || !window.crypto?.subtle) {
      throw new Error("Calcolo SHA-256 non disponibile in questo contesto.");
    }
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, "0")
    ).join("");
  }

  /*
   * MODIFICA: 04/12/2026 - 13:00
   * DESCRIZIONE: collega in modo persistente la cartella originale del video e ne verifica l'identità.
   * MOTIVO: salvare il JSON accanto al filmato, senza usare Download e senza associare file omonimi errati.
   */
  let directoryHandle = null;
  let directoryVideoFileName = null;
  let directoryHandles = [];
  let directoryRestorePromise = Promise.resolve();
  let newFolderRequired = false;
  const DIRECTORY_DB = "magem-videolab-folders";
  const DIRECTORY_STORE = "handles";

  function openDirectoryDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DIRECTORY_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DIRECTORY_STORE)) request.result.createObjectStore(DIRECTORY_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function readStoredDirectoryHandles() {
    const db = await openDirectoryDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DIRECTORY_STORE, "readonly");
        const store = tx.objectStore(DIRECTORY_STORE);
        const listRequest = store.get("video-folders");
        const legacyRequest = store.get("video-folder");
        let list, legacy, done = 0;
        const finish = () => {
          if (++done !== 2) return;
          const handles = Array.isArray(list) ? [...list] : [];
          if (legacy && !handles.includes(legacy)) handles.push(legacy);
          resolve(handles);
        };
        listRequest.onsuccess = () => { list = listRequest.result; finish(); };
        legacyRequest.onsuccess = () => { legacy = legacyRequest.result; finish(); };
        listRequest.onerror = () => reject(listRequest.error);
        legacyRequest.onerror = () => reject(legacyRequest.error);
      });
    } finally { db.close(); }
  }

  async function storeDirectoryHandle(handle) {
    const exists = await Promise.all(directoryHandles.map(async item => {
      try { return await item.isSameEntry(handle); } catch (_) { return false; }
    }));
    if (!exists.some(Boolean)) directoryHandles.push(handle);
    const db = await openDirectoryDB();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DIRECTORY_STORE, "readwrite");
        const store = tx.objectStore(DIRECTORY_STORE);
        store.put(directoryHandles, "video-folders");
        store.delete("video-folder");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  async function restoreDirectoryHandle() {
    try {
      directoryHandles = await readStoredDirectoryHandles();
      if (directoryHandles.length) {
        updateFolderStatus("Riferimenti a " + directoryHandles.length + " cartella/e già memorizzati. Verifica automatica al caricamento del video.");
      }
    } catch (error) {
      updateFolderStatus("Memorizzazione cartelle non disponibile: " + error.message);
    }
  }

  function updateFolderStatus(message) {
    const status = $m("folderStatus");
    if (status) status.textContent = message;
  }

  /*
   * MODIFICA: 04/12/2026 - 15:05
   * DESCRIZIONE: individua il video nella cartella tramite SHA-256, senza richiedere
   * che il nome locale coincida con quello mostrato dal selettore del Player.
   * MOTIVO: i video possono avere un nome identificativo/alias diverso dal nome
   * fisico (es. 1000064575.mp4 vs 20261124_185529.mp4).
   */
  /*
   * MODIFICA: 04/12/2026 - 15:11
   * DESCRIZIONE: rende tollerante la scansione della cartella agli elementi che
   * Android/Chrome non riesce temporaneamente a leggere tramite File System Access.
   * MOTIVO: un singolo elemento non accessibile non deve interrompere l'esame
   * degli altri video della cartella; gli errori vengono conteggiati e descritti.
   */
  /*
   * MODIFICA: 04/12/2026 - 15:25
   * DESCRIZIONE: aggiunge diagnostica non distruttiva dell'elenco restituito dal
   * selettore cartelle Android, mostrando conteggi e nomi di esempio se non trova MP4.
   * MOTIVO: distinguere cartella vuota/non enumerabile, file annidati e nomi/estensioni
   * inattesi prima di scegliere un'ulteriore correzione.
   */
  async function verifyVideoInDirectory(handle, expectedHash) {
    if (!fileObj || !expectedHash) throw new Error("Video o impronta SHA-256 non disponibili.");
    let matchedName = null;
    let videoCandidates = 0;
    let inaccessible = 0;
    let totalEntries = 0;
    let directoryEntries = 0;
    const samples = [];
    try {
      for await (const [name, entry] of handle.entries()) {
        totalEntries++;
        if (samples.length < 8) samples.push((entry.kind === "directory" ? "[cartella] " : "[file] ") + name);
        if (entry.kind === "directory") {
          directoryEntries++;
          continue;
        }
        if (!/\.mp4$/i.test(name)) continue;
        videoCandidates++;
        try {
          const folderFile = await entry.getFile();
          if (folderFile.size !== fileObj.size) continue;
          const folderHash = await calculateVideoSHA256(await folderFile.arrayBuffer());
          if (folderHash === expectedHash) {
            if (matchedName) throw new Error("Più file video con contenuto identico nella cartella: associazione ambigua.");
            matchedName = name;
          }
        } catch (error) {
          if (error.message === "Più file video con contenuto identico nella cartella: associazione ambigua.") throw error;
          inaccessible++;
        }
      }
    } catch (error) {
      throw new Error("Chrome non riesce a elencare il contenuto della cartella: " + error.message);
    }
    if (!matchedName) {
      if (inaccessible) {
        throw new Error("Elementi: " + totalEntries + " (cartelle: " + directoryEntries + "). MP4: " + videoCandidates + "; non leggibili: " + inaccessible + ". Esempi: " + (samples.join(" | ") || "nessuno") + ".");
      }
      throw new Error("Elementi trovati: " + totalEntries + " (cartelle: " + directoryEntries + "). Video MP4 esaminati: " + videoCandidates + ". Esempi: " + (samples.join(" | ") || "nessuno") + ".");
    }
    return matchedName;
  }

  async function loadMatchingJSON(handle, expectedHash) {
    const matchedName = directoryVideoFileName || await verifyVideoInDirectory(handle, expectedHash);
    directoryVideoFileName = matchedName;
    const jsonName = matchedName.replace(/\.[^.]+$/, "") + ".marks.json";
    try {
      const jsonHandle = await handle.getFileHandle(jsonName);
      const jsonFile = await jsonHandle.getFile();
      const loaded = await loadJSON(jsonFile, expectedHash);
      if (loaded) updateFolderStatus("Video riconosciuto. JSON caricato automaticamente dalla sua cartella.");
    } catch (error) {
      if (error.name !== "NotFoundError") {
        $m("markerStatus").textContent = "Lettura del JSON non riuscita: " + error.message;
        return;
      }
      state.items = [];
      selectedMarkerId = null;
      markersDirty = false;
      jsonLoaded = true;
      updateMarkerControls();
      render();
      $m("markerStatus").textContent = "Nessun JSON associato trovato. Puoi creare i marker: il salvataggio avverrà nella cartella del video.";
      updateFolderStatus("Cartella del video riconosciuta. Non esiste ancora un JSON associato.");
    }
  }

  async function autoFindVideoDirectory(expectedHash) {
    await directoryRestorePromise;
    if (!fileObj || !expectedHash) return;
    const matches = [];
    let permissionPending = 0;
    for (const handle of directoryHandles) {
      try {
        const permission = await handle.queryPermission({ mode: "readwrite" });
        if (permission !== "granted") {
          permissionPending++;
          continue;
        }
        const matchedName = await verifyVideoInDirectory(handle, expectedHash);
        matches.push({ handle, matchedName });
      } catch (_) {}
    }
    if (matches.length === 1) {
      directoryHandle = matches[0].handle;
      directoryVideoFileName = matches[0].matchedName;
      newFolderRequired = false;
      await loadMatchingJSON(directoryHandle, expectedHash);
      return;
    }
    directoryHandle = null;
    if (matches.length > 1) {
      newFolderRequired = true;
      updateFolderStatus("Il video è presente in più cartelle memorizzate. Premi «Collega cartella video» e seleziona quella corretta.");
    } else if (permissionPending) {
      newFolderRequired = false;
      updateFolderStatus("Una o più cartelle sono memorizzate ma richiedono il rinnovo dell'autorizzazione. Premi «Collega cartella video».");
    } else {
      newFolderRequired = true;
      updateFolderStatus("Cartella non ancora memorizzata per questo video. Premi «Collega cartella video» per associarla una sola volta.");
    }
  }

  /*
   * MODIFICA: 04/12/2026 - 14:26
   * DESCRIZIONE: riconosce le cartelle già autorizzate e conserva più riferimenti in IndexedDB.
   * MOTIVO: caricare automaticamente il JSON del video, anche quando i filmati sono organizzati in cartelle diverse.
   */
  async function connectVideoDirectory() {
    if (!fileObj) {
      updateFolderStatus("Carica prima un video.");
      return;
    }

    /*
     * MODIFICA: 05/12/2026
     * DESCRIZIONE: apre sempre il selettore cartelle direttamente dal gesto
     * dell'utente, anche quando esistono riferimenti IndexedDB precedenti.
     * MOTIVO: il rinnovo asincrono dei permessi su handle memorizzati può
     * perdere l'attivazione utente richiesta da Chrome per le API di sistema.
     * I riferimenti precedenti non vengono cancellati: la cartella scelta
     * viene verificata tramite SHA-256 e poi memorizzata normalmente.
     */
    if (!window.showDirectoryPicker) {
      updateFolderStatus("Questo browser non supporta l'accesso diretto alle cartelle. Usa Chrome o Edge aggiornato.");
      return;
    }

    let pickerPromise;
    try {
      // Importante: invocazione immediata, prima di qualsiasi await.
      pickerPromise = window.showDirectoryPicker({ mode: "readwrite" });
    } catch (error) {
      updateFolderStatus("Selezione cartella non disponibile: " + error.message);
      return;
    }

    try {
      const handle = await pickerPromise;
      const permission = await handle.requestPermission({ mode: "readwrite" });
      if (permission !== "granted") {
        throw new Error("Autorizzazione di lettura/scrittura non concessa dal browser.");
      }

      const expectedHash = await videoHashPromise;
      if (!expectedHash) throw new Error("Impronta SHA-256 del video non disponibile.");

      const matchedName = await verifyVideoInDirectory(handle, expectedHash);
      await directoryRestorePromise;
      await storeDirectoryHandle(handle);

      directoryHandle = handle;
      directoryVideoFileName = matchedName;
      newFolderRequired = false;

      await loadMatchingJSON(directoryHandle, expectedHash);
      updateFolderStatus("Cartella video associata e memorizzata. Il filmato è stato riconosciuto tramite SHA-256.");
    } catch (error) {
      updateFolderStatus(error.name === "AbortError"
        ? "Selezione cartella annullata."
        : "Cartella non collegata: " + error.message);
    }
  }

  function updateMarkerControls() {
    const save = $m("saveMarkers");
    const previous = $m("markPrev");
    const next = $m("markNext");
    const button = $m("markersBtn");

    if (save) save.hidden = !markersDirty;
    const hasMarkers = state.items.length > 0;
    if (previous) previous.hidden = !hasMarkers;
    if (next) next.hidden = !hasMarkers;
    if (button) { button.hidden = false; button.disabled = !videoReady; }
    const add = $m("addMarker");
    if (add) add.disabled = !insertionActive && (!videoReady || state.items.some(m => m.frame === current));
  }

  function markMarkersChanged() {
    markersDirty = true;
    updateMarkerControls();
  }

  function timeOf(frame) {
    return Number(ts(presentationOrder[frame])) / 1e6;
  }

  function ptsOf(frame) {
    return Number(presentationOrder[frame].cts);
  }

  function identity() {
    if (!fileObj || !total || !presentationOrder.length) return null;

    return {
      fileName: fileObj.name,
      fileSize: fileObj.size,
      lastModified: fileObj.lastModified || 0,
      frameCount: total,
      timescale,
      firstPts: ptsOf(0),
      lastPts: ptsOf(total - 1)
    };
  }

  function newId() {
    return "m_" + Date.now().toString(36) + "_" +
      Math.random().toString(36).slice(2, 8);
  }

  function pausedFrame() {
    if (!fileObj || !total || current < 0) {
      $m("markerStatus").textContent = "Carica prima un video.";
      return false;
    }

    if (playing) {
      $m("markerStatus").textContent =
        "Metti in pausa il video prima di questa operazione.";
      return false;
    }

    return true;
  }

  function setInsertionMode(active) {
    insertionActive = active;
    window.__markerInsertionLocked = active;
    $m("markerLabel").readOnly = !active;
    $m("markerNote").readOnly = !active;
    $m("addMarker").textContent = active ? "Salva" : "Aggiungi Marker";
    $m("cancelMarker").hidden = !active;
    ["play", "prev", "next", "markPrev", "markNext"].forEach(id => {
      const control = $m(id);
      if (control) control.disabled = active;
    });
    if (!active) insertionFrame = null;
    updateMarkerControls();
  }

  function beginMarker() {
    if (insertionActive || !pausedFrame()) return;
    if (navigationBusy || requestedTarget !== null) {
      $m("markerStatus").textContent = "Attendi il completamento della navigazione.";
      return;
    }
    if (!Number.isInteger(current) || current < 0 || current >= total) {
      $m("markerStatus").textContent = "Il frame corrente non è disponibile.";
      return;
    }
    insertionFrame = current;
    selectedMarkerId = null;
    $m("markerLabel").value = "";
    $m("markerNote").value = "";
    setInsertionMode(true);
    $m("markerStatus").textContent = "Inserimento sul frame " + insertionFrame + ". Navigazione bloccata.";
    $m("markerLabel").focus();
  }

  function finishInsertion() {
    $m("markerLabel").value = "";
    $m("markerNote").value = "";
    setInsertionMode(false);
    showSelectedMarker();
  }

  function saveMarker() {
    if (!insertionActive || insertionFrame === null) return;
    const label = $m("markerLabel").value.trim();
    if (!label) {
      $m("markerStatus").textContent = "Inserisci un'etichetta prima di salvare.";
      $m("markerLabel").focus();
      return;
    }
    const frame = insertionFrame;
    const marker = {
      id: newId(), label, note: $m("markerNote").value.trim(),
      frame, pts: ptsOf(frame), timeSeconds: timeOf(frame)
    };
    state.items.push(marker);
    selectedMarkerId = null;
    markMarkersChanged();
    finishInsertion();
    render();
    $m("markerStatus").textContent = "Marker aggiunto al frame " + frame + ".";
  }

  function cancelMarker() {
    if (!insertionActive) return;
    finishInsertion();
    $m("markerStatus").textContent = "Inserimento annullato.";
  }

  function panelIsOpen() {
    return !!$m("markerPanel")?.classList.contains("open");
  }

  function showSelectedMarker(marker) {
    if (marker) selectedMarkerId = marker.id;
    if (insertionActive) return;
    const selected = state.items.find(m => m.id === selectedMarkerId) || null;
    $m("markerLabel").readOnly = true;
    $m("markerNote").readOnly = true;
    $m("markerLabel").value = selected ? selected.label : "";
    $m("markerNote").value = selected ? (selected.note || "") : "";
    const preview = $m("markerPreview");
    if (preview) {
      preview.hidden = !selected || panelIsOpen() || !videoReady;
      preview.textContent = selected ? selected.label + (selected.note ? " — " + selected.note : "") : "";
    }
  }

  function orderedMarkers() {
    return [...state.items].sort((a, b) =>
      a.frame - b.frame || a.id.localeCompare(b.id)
    );
  }

  function navigateTo(frame, marker) {
    if (insertionActive || !pausedFrame()) return;
    void requestNavigation(frame).then(ok => {
      if (ok && marker) showSelectedMarker(marker);
      $m("markerStatus").textContent = ok
        ? "Raggiunto " + (marker?.label || "frame") + " · frame " + frame + "."
        : "Navigazione non riuscita.";
    });
  }

  function navigateMarker(direction) {
    if (!pausedFrame()) return;

    const markers = orderedMarkers();

    if (!markers.length) {
      $m("markerStatus").textContent = "Nessun marker registrato.";
      return;
    }

    let target;

    if (direction < 0) {
      target = [...markers].reverse().find(m => m.frame < current);
    } else {
      target = markers.find(m => m.frame > current);
    }

    if (!target) {
      $m("markerStatus").textContent =
        direction < 0
          ? "Non ci sono marker precedenti."
          : "Non ci sono marker successivi.";
      return;
    }

    navigateTo(target.frame, target);
  }

  function render() {
    const list = $m("markerList");
    list.replaceChildren();

    for (const marker of orderedMarkers()) {
      const item = document.createElement("div");
      item.className = "markerItem";

      const title = document.createElement("strong");
      title.textContent = marker.label;
      item.append(title);

      const detail = document.createElement("div");
      detail.className = "markerDetail";
      detail.textContent =
        `Frame ${marker.frame} · ${marker.timeSeconds.toFixed(3)} s`;
      item.append(detail);

      if (marker.note) {
        const note = document.createElement("div");
        note.className = "markerDetail";
        note.textContent = marker.note;
        item.append(note);
      }

      const actions = document.createElement("div");
      actions.className = "markerActions";

      const jump = document.createElement("button");
      jump.type = "button";
      jump.textContent = "Vai al marker";
      jump.disabled = insertionActive;
      jump.onclick = () => navigateTo(marker.frame, marker);
      actions.append(jump);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Elimina";
      remove.onclick = () => {
        state.items = state.items.filter(m => m.id !== marker.id);
        if (selectedMarkerId === marker.id) selectedMarkerId = null;
        markMarkersChanged();
        render();
        $m("markerStatus").textContent = "Marker eliminato.";
      };
      actions.append(remove);

      item.append(actions);
      list.append(item);
    }

    $m("markerVideoInfo").textContent = fileObj
      ? `${fileObj.name} · ${total} frame`
      : "Carica un video per iniziare.";
    showSelectedMarker();
  }

  async function saveJSON() {
    const video = identity();
    if (!video) {
      $m("markerStatus").textContent = "Carica prima un video.";
      return;
    }
    try {
      if (!directoryHandle) throw new Error("La cartella del video non è ancora associata o autorizzata. Premi «Collega cartella video».");
      const permission = await directoryHandle.queryPermission({ mode: "readwrite" });
      if (permission !== "granted") throw new Error("Autorizzazione scaduta. Premi «Collega cartella video» per riattivarla.");
      if (!videoHashPromise) throw new Error("Impronta SHA-256 non ancora disponibile.");
      const hash = await videoHashPromise;
      if (!hash || !fileBuf) throw new Error("Impossibile verificare l'identità del video.");
      // Verifica soltanto il file già identificato nella cartella: evita una
      // nuova scansione di tutti i video a ogni salvataggio.
      const currentVideoHandle = await directoryHandle.getFileHandle(directoryVideoFileName);
      const currentVideoFile = await currentVideoHandle.getFile();
      if (currentVideoFile.size !== fileObj.size) {
        throw new Error("Il video nella cartella è cambiato dopo il caricamento.");
      }
      const currentVideoHash = await calculateVideoSHA256(await currentVideoFile.arrayBuffer());
      if (currentVideoHash !== hash) {
        throw new Error("Il contenuto del video nella cartella è cambiato dopo il caricamento.");
      }
      video.fileName = directoryVideoFileName;
      video.sha256 = hash;
      if (magemId) video.MAGem_ID = magemId;
      const data = {
        format: "MAGem-VideoLab-Markers",
        schemaVersion: 3,
        video,
        markers: state.items
      };
    const jsonName = directoryVideoFileName.replace(/\.[^.]+$/, "") + ".marks.json";
      let jsonHandle;
      let existing = false;
      try {
        jsonHandle = await directoryHandle.getFileHandle(jsonName);
        existing = true;
      } catch (error) {
        if (error.name !== "NotFoundError") throw error;
      }
      if (existing) {
        const previousFile = await jsonHandle.getFile();
        let previousData;
        try { previousData = JSON.parse(await previousFile.text()); }
        catch (_) { throw new Error("Esiste già un JSON non leggibile: non sarà sovrascritto."); }
        if (previousData?.format !== "MAGem-VideoLab-Markers" ||
            previousData?.schemaVersion !== 3 ||
            previousData?.video?.sha256 !== hash) {
          throw new Error("Esiste già un JSON che non corrisponde con certezza a questo video. Non sarà sovrascritto.");
        }
        if (!window.confirm("Il file " + jsonName + " esiste già ed è associato a questo video. Vuoi aggiornarlo?")) {
          $m("markerStatus").textContent = "Salvataggio annullato. Il JSON esistente è rimasto invariato.";
          return;
        }
      } else {
        jsonHandle = await directoryHandle.getFileHandle(jsonName, { create: true });
      }
      const writable = await jsonHandle.createWritable();
      try {
        await writable.write(JSON.stringify(data, null, 2));
        await writable.close();
      } catch (writeError) {
        try { await writable.abort(); } catch (_) {}
        throw writeError;
      }
      markersDirty = false;
      updateMarkerControls();
      $m("markerStatus").textContent = "JSON salvato nella cartella del video: " + jsonName;
    } catch (error) {
      $m("markerStatus").textContent = "Salvataggio non riuscito: " + error.message;
    }
  }

  async function loadJSON(file, knownHash) {
    try {
      const data = JSON.parse(await file.text());
      const expected = identity();

      if (!expected) throw Error("Carica prima il video.");
      if (!videoHashPromise) throw Error("Impronta SHA-256 non disponibile.");
      expected.sha256 = knownHash || await videoHashPromise;

      if (
        data.format !== "MAGem-VideoLab-Markers" ||
        data.schemaVersion !== 3 ||
        !data.video ||
        !Array.isArray(data.markers)
      ) {
        throw Error("Formato JSON non riconosciuto: è richiesto lo schema v3 con SHA-256.");
      }

      for (const key of [
        "fileSize", "frameCount",
        "timescale", "firstPts", "lastPts", "sha256"
      ]) {
        if (data.video[key] !== expected[key]) {
          throw Error("Il JSON non corrisponde al video: " + key);
        }
      }

      const ids = new Set();

      const valid = data.markers.every(m => {
        if (
          !m ||
          typeof m.id !== "string" ||
          !m.id ||
          ids.has(m.id) ||
          typeof m.label !== "string" ||
          !Number.isInteger(m.frame) ||
          m.frame < 0 ||
          m.frame >= total ||
          !Number.isFinite(m.pts) ||
          !Number.isFinite(m.timeSeconds) ||
          (m.note !== undefined && typeof m.note !== "string")
        ) return false;

        ids.add(m.id);
        return true;
      });

      if (!valid) throw Error("Sono presenti marker non validi.");

      state.items = data.markers;
      selectedMarkerId = null;
      markersDirty = false;
      jsonLoaded = true;
      updateMarkerControls();
      render();

      $m("markerStatus").textContent =
        "Caricati " + state.items.length + " marker.";
      return true;

    } catch (error) {
      $m("markerStatus").textContent =
        "Caricamento non riuscito: " + error.message;
      return false;
    }
  }

  function createInterface() {
    const style = document.createElement("style");

    style.textContent = `
      #markerPanel {
        display:none;
        position:fixed;
        z-index:80;
        top:52px;
        left:50%;
        transform:translateX(-50%);
        width:min(340px,calc(100vw - 20px));
        height:56dvh;
        min-height:260px;
        max-height:calc(100dvh - 130px);
        overflow:hidden;
        flex-direction:column;
        background:rgba(20,24,31,0.66);
        color:#f2f3f5;
        border:1px solid rgba(160,175,195,0.48);
        border-radius:12px;
        padding:9px;
        box-shadow:0 8px 30px rgba(0,0,0,0.38);
        backdrop-filter:blur(7px);
        -webkit-backdrop-filter:blur(7px);
        touch-action:pan-y;
      }

      /*
       * MODIFICA: 30/11/2026 - 19:09
       * DESCRIZIONE: abbassa il pannello marcatori in portrait sotto la riga contatore.
       * MOTIVO: mantenere leggibili contatore frame/tempo e comandi della testata.
       */
      @media (orientation: portrait) and (max-width:600px) {
        #markerPanel { top:112px; max-height:calc(100dvh - 190px); }
      }

      @media (orientation: landscape) {
        #markerPanel {
          left:50%;
          top:20px;
          transform:translateX(-50%);
          width:min(440px,calc(100vw - 24px));
          height:calc(100dvh - 40px);
          min-height:220px;
          max-height:calc(100dvh - 40px);
        }
      }

      #markerPanel.open { display:flex; }

      #markerPanel > :not(#markerList):not(#markerResizeHandle) {
        flex:0 0 auto;
      }

      #markersBtn {
        position:static; flex:0 0 auto; min-height:30px; padding:4px 9px;
        background:rgba(8,11,16,.72); border-color:rgba(255,255,255,.42);
      }
      #markerPreview {
        position:static; flex:0 1 auto; max-width:170px; min-width:0;
        padding:5px 7px; border:1px solid rgba(190,200,215,.45);
        border-radius:7px; background:rgba(12,15,20,.82); color:#fff;
        font-size:10px; line-height:1.2; pointer-events:none; overflow-wrap:anywhere;
      }
      body.controlsHidden #markersBtn, body.controlsHidden #markerPreview {
        opacity:0; pointer-events:none;
      }
      @media (orientation:portrait) and (max-width:600px) {
        #markerPreview { max-width:112px; font-size:9px; }
        #markersBtn { min-height:27px; padding:3px 6px; font-size:10px; }
      }
      button:disabled {
        opacity:.32 !important; filter:grayscale(1); cursor:not-allowed !important;
        border-color:rgba(150,155,165,.22) !important;
        background:rgba(55,60,68,.22) !important; color:rgba(235,238,242,.42) !important;
        box-shadow:none !important;
      }
      button:not(:disabled):active, button.pressed {
        background:rgba(225,235,250,.58) !important;
        border-color:rgba(255,255,255,.98) !important;
        box-shadow:0 0 0 3px rgba(205,220,245,.24), 0 0 14px rgba(220,230,250,.38) !important;
        transform:scale(.96);
      }
      #markerPanelHeader { min-height:30px; padding:3px 2px; }
      #markerPanelHeader {
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:8px;
        cursor:move;
        user-select:none;
      }

      #markerPanel h2 {
        font-size:15px;
        margin:0;
      }

      #markerPanel input,
      #markerPanel textarea {
        box-sizing:border-box;
        width:100%;
        background:#101317;
        color:#fff;
        border:1px solid #626a74;
        border-radius:7px;
        padding:7px;
        margin:3px 0 7px;
        touch-action:auto;
      }

      #markerPanel textarea { min-height:42px; }

      #markerPanel label,
      .markerHint {
        font-size:11px;
        color:#c1c8d2;
      }

      #markerPanel input[readonly], #markerPanel textarea[readonly] { opacity:.9; }
      #markerPanel .markerEntryButtons { margin:2px 0 5px; }
      #markerPanel .markerButtons {
        display:flex;
        flex-wrap:wrap;
        gap:5px;
      }

      #markerPanel button {
        font-size:12px;
        padding:6px 8px;
      }

      #markerList {
        display:flex;
        flex:1 1 0;
        flex-direction:column;
        gap:6px;
        margin-top:8px;
        min-height:0;
        max-height:none;
        overflow-y:auto;
        overflow-x:hidden;
        overscroll-behavior:contain;
        touch-action:pan-y;
      }

      #markerResizeHandle {
        flex:0 0 14px;
        height:14px;
        margin-top:3px;
        border-top:1px solid rgba(190,200,215,.35);
        cursor:ns-resize;
        touch-action:none;
        position:relative;
      }

      #markerResizeHandle::after {
        content:"";
        position:absolute;
        width:42px;
        height:4px;
        border-radius:4px;
        background:rgba(220,225,235,.55);
        left:50%;
        top:5px;
        transform:translateX(-50%);
      }

      .markerItem {
        border:1px solid rgba(170,180,195,0.4);
        border-radius:8px;
        padding:7px;
        font-size:12px;
        touch-action:pan-y;
      }

      .markerDetail {
        font-size:11px;
        color:#c1c8d2;
        margin-top:3px;
        overflow-wrap:anywhere;
      }

      .markerActions {
        display:flex;
        gap:5px;
        flex-wrap:wrap;
        margin-top:6px;
      }

      .markerActions button { font-size:11px !important; }

      .markerNavButton {
        display:inline-flex; align-items:center !important; justify-content:center !important;
        text-align:center; line-height:1 !important; vertical-align:middle;
        width:72px; min-width:72px; height:42px; padding:4px 5px !important;
        font-size:12px !important; font-weight:700; white-space:nowrap;
      }
      .markerNavButton[hidden] { display:none !important; }
      @media (orientation:portrait) and (max-width:600px) {
        .mainTransport { gap:4px !important; }
        .mainTransport #prev, .mainTransport #next, .mainTransport #play {
          min-width:68px; width:68px; padding-left:3px; padding-right:3px;
        }
        .mainTransport .markerNavButton { width:72px; min-width:72px; height:38px; font-size:10px !important; }
      }
    `;

    document.head.append(style);

    const button = document.createElement("button");
    button.id = "markersBtn";
    button.type = "button";
    button.textContent = "Marcatori";
    button.title = "Gestione marcatori";
    button.disabled = true;
    document.querySelector("header.header").append(button);

    const panel = document.createElement("section");
    panel.id = "markerPanel";

    panel.innerHTML = `
      <div id="markerPanelHeader"><h2>Marcatori del video</h2></div>

      <div id="markerVideoInfo" class="markerHint">
        Carica un video per iniziare.
      </div>

      <div class="markerButtons markerEntryButtons">
        <button id="addMarker" type="button">Aggiungi Marker</button>
        <button id="cancelMarker" type="button" hidden>Annulla</button>
      </div>
      <label for="markerLabel">Etichetta</label>
      <input id="markerLabel" type="text" maxlength="120" readonly placeholder="Seleziona un Marker oppure aggiungine uno">
      <label for="markerNote">Nota facoltativa</label>
      <textarea id="markerNote" maxlength="1000" readonly placeholder="Nota del Marker"></textarea>
      <div class="markerButtons">
        <button id="connectFolderBtn" type="button">Collega cartella video</button>
        <button id="saveMarkers" type="button" hidden>Salva JSON</button>
      </div>
      <div id="folderStatus" class="markerHint">La cartella autorizzata viene riconosciuta automaticamente quando carichi il video.</div>

      <div id="markerStatus" class="markerHint" hidden>
        Metti in pausa sul frame desiderato.
      </div>

      <div id="markerList"></div>
      <div id="markerResizeHandle" aria-label="Ridimensiona pannello" title="Trascina per cambiare altezza"></div>
    `;

    document.body.append(panel);

    const transport = document.querySelector(".mainTransport");

    const markPrev = document.createElement("button");
    markPrev.id = "markPrev";
    markPrev.type = "button";
    markPrev.className = "markerNavButton";
    markPrev.textContent = "◀ Mark";
    markPrev.title = "Marker precedente";

    const markNext = document.createElement("button");
    markNext.id = "markNext";
    markNext.type = "button";
    markNext.className = "markerNavButton";
    markNext.textContent = "Mark ▶";
    markNext.title = "Marker successivo";

    transport.insertBefore(markPrev, $m("prev"));
    transport.insertBefore(markNext, $m("next").nextSibling);

    const preview = document.createElement("div");
    preview.id = "markerPreview";
    preview.hidden = true;
    document.querySelector("header.header").append(preview);

    function setManagementOpen(open) {
      if (insertionActive && !open) {
        $m("markerStatus").textContent = "Salva o annulla l'inserimento prima di chiudere il pannello.";
        return;
      }
      panel.classList.toggle("open", open);
      updateMarkerControls();
      showSelectedMarker();
      if (open) {
        render();
        showLandscapeControls();
      }
    }

    button.onclick = () =>
      setManagementOpen(!panel.classList.contains("open"));

    $m("addMarker").onclick = () => insertionActive ? saveMarker() : beginMarker();
    $m("cancelMarker").onclick = cancelMarker;
    $m("saveMarkers").onclick = saveJSON;
    $m("connectFolderBtn").onclick = connectVideoDirectory;
    directoryRestorePromise = restoreDirectoryHandle();

    markPrev.onclick = () => navigateMarker(-1);
    markNext.onclick = () => navigateMarker(1);
    setInsertionMode(false);
    updateMarkerControls();

    function resetForNewVideo() {
      magemId = null;
      state.items = [];
      markersDirty = false;
      jsonLoaded = false;
      videoReady = false;
      videoSha256 = null;
      videoHashPromise = null;
      directoryHandle = null;
      directoryVideoFileName = null;
      newFolderRequired = false;
      selectedMarkerId = null;
      if (insertionActive) finishInsertion();
      updateMarkerControls();
      showSelectedMarker();
      render();
    }

    $m("file").addEventListener("change", resetForNewVideo);
    window.addEventListener("magemVideoSelectionStarted", resetForNewVideo);

    window.addEventListener("magVideoReady", () => {
      magemId = window.__magemId || null;
      updateFolderStatus("Calcolo identità del video e ricerca automatica della cartella memorizzata…");
      videoReady = true;
      videoSha256 = null;
      const sourceBuffer = fileBuf;
      videoHashPromise = calculateVideoSHA256(sourceBuffer).then(async hash => {
        if (sourceBuffer !== fileBuf) return null;
        videoSha256 = hash;
        updateMarkerControls();
        const folderContext = window.__magemFolderFirstContext;
        if (folderContext?.handle && folderContext?.fileName) {
          // Il video è stato scelto direttamente dalla cartella: non serve
          // scandire tutti i video né confrontarne gli hash.
          await directoryRestorePromise;
          directoryHandle = folderContext.handle;
          directoryVideoFileName = folderContext.fileName;
          await storeDirectoryHandle(directoryHandle);
          await loadMatchingJSON(directoryHandle, hash);
          updateFolderStatus("Video aperto dalla cartella selezionata. JSON cercato direttamente per nome e verificato tramite SHA-256.");
        } else {
          $m("markerStatus").textContent = "Impronta SHA-256 calcolata. Ricerca del JSON associato…";
          await autoFindVideoDirectory(hash);
        }
        return hash;
      }).catch(error => {
        videoHashPromise = null;
        $m("markerStatus").textContent = "Calcolo SHA-256 non riuscito: " + error.message;
        updateMarkerControls();
        return null;
      });
      updateMarkerControls();
      showSelectedMarker();
    });

    window.addEventListener("magFrameChanged", () => {
      const atCurrent = state.items.find(item => item.frame === current);
      selectedMarkerId = atCurrent ? atCurrent.id : null;
      updateMarkerControls();
      showSelectedMarker();
    });

    // Riposiziona il pannello solo quando cambia orientamento.
    // Due frame di attesa consentono al browser mobile di aggiornare
    // prima le dimensioni effettive del viewport.
    let previousLandscape = window.matchMedia("(orientation: landscape)").matches;

    function resetPanelPosition() {
      panel.style.left = "50%";
      panel.style.right = "auto";
      panel.style.top = previousLandscape ? "20px" : "112px";
      panel.style.transform = "translateX(-50%)";
      panel.style.height = "";
    }

    function checkOrientation() {
      const landscape = window.matchMedia("(orientation: landscape)").matches;
      if (landscape === previousLandscape) return;
      previousLandscape = landscape;
      requestAnimationFrame(() => requestAnimationFrame(resetPanelPosition));
    }

    window.addEventListener("orientationchange", checkOrientation);
    window.addEventListener("resize", checkOrientation);

    // Maniglia dedicata per regolare manualmente l'altezza del pannello.
    const resizeHandle = $m("markerResizeHandle");
    let resizeStart = null;

    resizeHandle.addEventListener("pointerdown", event => {
      resizeStart = { y: event.clientY, height: panel.getBoundingClientRect().height };
      resizeHandle.setPointerCapture(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    });

    resizeHandle.addEventListener("pointermove", event => {
      if (!resizeStart) return;
      const minHeight = 220;
      const maxHeight = window.innerHeight - (previousLandscape ? 40 : 190);
      const nextHeight = Math.max(minHeight, Math.min(
        maxHeight, resizeStart.height + event.clientY - resizeStart.y
      ));
      panel.style.height = nextHeight + "px";
    });

    function stopResize() { resizeStart = null; }
    resizeHandle.addEventListener("pointerup", stopResize);
    resizeHandle.addEventListener("pointercancel", stopResize);

    // Trascinamento affidabile dalla testata. Il gesto non interferisce
    // con i campi, i pulsanti, la lista o la maniglia di ridimensionamento.
    const panelHeader = $m("markerPanelHeader");
    panelHeader.style.touchAction = "none";
    let dragState = null;

    panelHeader.addEventListener("pointerdown", event => {
      if (event.target.closest("button")) return;

      const rect = panel.getBoundingClientRect();
      dragState = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top
      };

      panel.style.transform = "none";
      panel.style.left = rect.left + "px";
      panel.style.top = rect.top + "px";
      panel.style.right = "auto";

      panelHeader.setPointerCapture(event.pointerId);
      event.preventDefault();
    });

    panelHeader.addEventListener("pointermove", event => {
      if (!dragState) return;

      const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
      const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);

      panel.style.left = Math.max(0, Math.min(
        event.clientX - dragState.x, maxLeft
      )) + "px";

      panel.style.top = Math.max(0, Math.min(
        event.clientY - dragState.y, maxTop
      )) + "px";
    });

    function stopDrag() {
      dragState = null;
    }

    panelHeader.addEventListener("pointerup", stopDrag);
    panelHeader.addEventListener("pointercancel", stopDrag);
    showSelectedMarker();
    updateMarkerControls();
  }

  createInterface();
})();
