/*
 * MODIFICA: 07/12/2026 - 21:40 (Europe/Rome)
 * DESCRIZIONE: impedisce la migrazione automatica di JSON preesistenti privi di MAGem_ID.
 * MOTIVO: la data/ora originaria di creazione del JSON non è ricostruibile con certezza;
 *         generare ora un identificativo attribuirebbe una data non documentata al filmato.
 */
/*
 * MODIFICA: 07/12/2026 - 20:27 (Europe/Rome)
 * DESCRIZIONE: verifica e richiede conferma per un JSON già esistente prima di modificare il MP4.
 * MOTIVO: evitare che un annullamento della sovrascrittura lasci MAGem_ID scritto nel MP4
 *         ma non aggiornato nel JSON corrispondente.
 */
/*
 * MODIFICA: 07/12/2026 - 20:22 (Europe/Rome)
 * DESCRIZIONE: legge MAGem_ID dai metadati MP4 all'apertura e lo genera/scrive nel momento
 *              della prima creazione del JSON marker, aggiornando hash e metadati del JSON.
 * MOTIVO: rispettare la regola architetturale secondo cui MAGem_ID nasce con il JSON iniziale
 *         e resta invariato; il JSON viene verificato rispetto al contenuto MP4 e al suo ID.
 */
/*
 * MODIFICA: 07/12/2026 - 20:13 (Europe/Rome)
 * DESCRIZIONE: collega il modulo Marcatori al file MP4 selezionato direttamente nella cartella autorizzata.
 * MOTIVO: evitare la scansione di altri video e rimuovere la persistenza delle cartelle tramite IndexedDB,
 *         mantenendo la verifica SHA-256 limitata al solo MP4 selezionato.
 */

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
   * MODIFICA: 07/12/2026 - 21:44 (Europe/Rome)
   * DESCRIZIONE: conserva il riferimento diretto alla cartella autorizzata e al solo video scelto.
   * MOTIVO: il flusso non cerca il video scandendo la cartella; la corrispondenza viene verificata
   *         sul singolo handle selezionato e il JSON viene letto accanto a quel file.
   */
  let directoryHandle = null;
  let directoryVideoFileName = null;

  function updateFolderStatus(message) {
    const status = $m("folderStatus");
    if (status) status.textContent = message;
  }

  async function loadMatchingJSON(handle, expectedHash) {
    if (!directoryVideoFileName) throw new Error("Nome del video selezionato non disponibile.");
    const videoHandle = await handle.getFileHandle(directoryVideoFileName);
    const videoFile = await videoHandle.getFile();
    if (videoFile.size !== fileObj.size) throw new Error("Il file MP4 nella cartella non coincide con quello caricato.");
    const actualHash = await calculateVideoSHA256(await videoFile.arrayBuffer());
    if (actualHash !== expectedHash) throw new Error("Il contenuto del file MP4 nella cartella è cambiato.");
    const { readMAGemId } = await import("./mp4-metadata.js");
    magemId = await readMAGemId(videoFile, message => {
      $m("markerStatus").textContent = message;
    });
    window.__magemId = magemId;
    const jsonName = directoryVideoFileName.replace(/\.[^.]+$/, "") + ".marks.json";
    try {
      const jsonHandle = await handle.getFileHandle(jsonName);
      const jsonFile = await jsonHandle.getFile();
      const loaded = await loadJSON(jsonFile, expectedHash);
      if (loaded) updateFolderStatus("Video riconosciuto. JSON caricato dalla stessa cartella.");
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
      state.items = [];
      selectedMarkerId = null;
      markersDirty = false;
      jsonLoaded = true;
      updateMarkerControls();
      render();
      $m("markerStatus").textContent = "JSON marker non presente. Sarà creato nella cartella del video al primo salvataggio.";
      updateFolderStatus("Video riconosciuto. JSON non ancora presente.");
    }
  }

  function updateMarkerControls() {
    const save = $m("saveMarkers");
    const load = $m("loadMarkersBtn");
    const previous = $m("markPrev");
    const next = $m("markNext");
    const button = $m("markersBtn");

    if (save) save.hidden = !markersDirty;
    if (load) load.hidden = jsonLoaded;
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
    /*
     * MODIFICA: 07/12/2026 - 21:35
     * DESCRIZIONE: rende visibile il messaggio di stato all'avvio del salvataggio JSON e durante le operazioni sui metadati.
     * MOTIVO: l'elemento markerStatus era nascosto e gli aggiornamenti di avanzamento ed errore non erano visibili all'utente.
     */
    $m("markerStatus").hidden = false;
    $m("markerStatus").textContent = "Preparazione del salvataggio JSON…";
    let video = identity();
    if (!video) {
      $m("markerStatus").textContent = "Carica prima un video.";
      return;
    }
    try {
      if (!directoryHandle) throw new Error("La cartella autorizzata non è disponibile. Premi «Apri cartella» e seleziona il video.");
      const permission = await directoryHandle.queryPermission({ mode: "readwrite" });
      if (permission !== "granted") throw new Error("Autorizzazione scaduta. Premi «Apri cartella» per autorizzarla nuovamente.");
      /*
       * MODIFICA: 07/12/2026 - 22:45
       * DESCRIZIONE: recupera l'impronta SHA-256 al momento del salvataggio se il calcolo iniziale non ha prodotto un risultato.
       * MOTIVO: su dispositivi mobili il calcolo asincrono iniziale può fallire o non risultare disponibile; il salvataggio riprova sui byte del file selezionato e mostra l'eventuale errore effettivo.
       */
      let hash;
      if (videoHashPromise) hash = await videoHashPromise;
      if (!hash) {
        $m("markerStatus").textContent = "Calcolo impronta SHA-256 del video…";
        hash = await calculateVideoSHA256(await fileObj.arrayBuffer());
        videoHashPromise = Promise.resolve(hash);
        videoSha256 = hash;
      }
      if (!hash || !fileBuf) throw new Error("Impossibile verificare l'identità del video.");
      const preMetadataHash = hash;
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
        if (!magemId && !previousData?.video?.MAGem_ID) {
          throw new Error("Il JSON esistente non contiene MAGem_ID. La data originaria di creazione non è ricostruibile con certezza: il file resta invariato.");
        }
        if (previousData?.format !== "MAGem-VideoLab-Markers" ||
            previousData?.schemaVersion !== 3 ||
            previousData?.video?.sha256 !== preMetadataHash ||
            (previousData?.video?.MAGem_ID || null) !== (magemId || null)) {
          throw new Error("Il JSON esistente non corrisponde esattamente al video e al suo MAGem_ID. Non sarà sovrascritto.");
        }
        if (!window.confirm("Il file " + jsonName + " esiste già ed è associato a questo video. Vuoi aggiornarlo?")) {
          $m("markerStatus").textContent = "Salvataggio annullato. MP4 e JSON sono rimasti invariati.";
          return;
        }
      }
      if (!magemId) {
        const { writeMAGemId, makeMAGemId } = await import("./mp4-metadata.js");
        const requestedId = makeMAGemId();
        const result = await writeMAGemId(fileObj, requestedId, message => {
          $m("markerStatus").textContent = message;
        });
        if (result.magemId !== requestedId && result.changed) {
          throw new Error("L'identificativo generato non coincide con quello verificato nel MP4.");
        }
        const verifiedMAGemId = result.magemId;
        if (result.changed) {
          const originalHandle = await directoryHandle.getFileHandle(directoryVideoFileName);
          const originalFile = await originalHandle.getFile();
          const backupStamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
          const backupName = directoryVideoFileName.replace(/(\.[^.]+)$/, ".magem-backup-" + backupStamp + "$1");
          const backupHandle = await directoryHandle.getFileHandle(backupName, { create: true });
          const backupWritable = await backupHandle.createWritable();
          await backupWritable.write(await originalFile.arrayBuffer());
          await backupWritable.close();
          const writable = await originalHandle.createWritable();
          try {
            await writable.write(await result.file.arrayBuffer());
            await writable.close();
          } catch (writeError) {
            try { await writable.abort(); } catch (_) {}
            throw writeError;
          }
          const updatedFile = await originalHandle.getFile();
          const updatedHash = await calculateVideoSHA256(await updatedFile.arrayBuffer());
          const returnedHash = await calculateVideoSHA256(await result.file.arrayBuffer());
          if (updatedHash !== returnedHash) throw new Error("Verifica fallita dopo la scrittura del MP4. La copia di sicurezza è disponibile: " + backupName);
          magemId = verifiedMAGemId;
          fileObj = updatedFile;
          window.__magemSelectedFile = updatedFile;
          window.__magemFolderFirstContext = { handle: directoryHandle, fileName: directoryVideoFileName };
          window.__magemId = magemId;
          videoHashPromise = Promise.resolve(updatedHash);
          videoSha256 = updatedHash;
          hash = updatedHash;
          $m("markerStatus").textContent = "MAGem_ID scritto e verificato. Copia di sicurezza creata: " + backupName;
        } else {
          magemId = verifiedMAGemId;
          window.__magemId = magemId;
        }
      }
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
      video = identity();
      if (!video) throw new Error("Identità del video non disponibile dopo la scrittura dei metadati.");
      video.fileName = directoryVideoFileName;
      video.sha256 = hash;
      video.MAGem_ID = magemId;
      const data = {
        format: "MAGem-VideoLab-Markers",
        schemaVersion: 3,
        video,
        markers: state.items
      };
      if (!existing) {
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
      const isV2 = data.schemaVersion === 2;
      const isV3 = data.schemaVersion === 3;

      if (
        data.format !== "MAGem-VideoLab-Markers" ||
        (!isV2 && !isV3) ||
        !data.video ||
        !Array.isArray(data.markers)
      ) {
        throw Error("Formato JSON non riconosciuto: sono supportati gli schemi v2 e v3.");
      }

      /*
       * MODIFICA: 07/12/2026 - 23:20
       * DESCRIZIONE: ripristina l'importazione manuale dei JSON schema v2 della release stabile e mantiene il caricamento schema v3.
       * MOTIVO: la gestione automatica della cartella non deve eliminare la funzione di importazione browser già disponibile nella 2.3; i JSON v2 vengono verificati con i campi identificativi originari, senza convertirli automaticamente.
       */
      const keys = isV2
        ? ["fileName", "fileSize", "frameCount", "timescale", "firstPts", "lastPts"]
        : ["fileSize", "frameCount", "timescale", "firstPts", "lastPts", "sha256"];

      if (isV3) {
        if (!videoHashPromise) throw Error("Impronta SHA-256 non disponibile.");
        expected.sha256 = knownHash || await videoHashPromise;
        if ((data.video?.MAGem_ID || null) !== (magemId || null)) {
          throw Error("Il JSON non corrisponde al MAGem_ID del video.");
        }
      }

      for (const key of keys) {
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
        <button id="saveMarkers" type="button" hidden>Salva JSON</button>
        <button id="loadMarkersBtn" type="button">Carica JSON</button>
        <input id="loadMarkersFile" type="file" accept=".json,application/json" style="display:none">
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
    $m("loadMarkersBtn").onclick = () => $m("loadMarkersFile").click();
    $m("loadMarkersFile").onchange = event => {
      const file = event.target.files?.[0];
      if (file) void loadJSON(file);
      event.target.value = "";
    };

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
      videoReady = true;
      videoSha256 = null;
      const sourceBuffer = fileBuf;
      videoHashPromise = calculateVideoSHA256(sourceBuffer).then(async hash => {
        if (sourceBuffer !== fileBuf) return null;
        videoSha256 = hash;
        const folderContext = window.__magemFolderFirstContext;
        if (folderContext?.handle && folderContext?.fileName) {
          directoryHandle = folderContext.handle;
          directoryVideoFileName = folderContext.fileName;
          await loadMatchingJSON(directoryHandle, hash);
          updateFolderStatus("File selezionato direttamente dalla cartella autorizzata. Nessuna scansione degli altri video.");
        } else {
          updateFolderStatus("Video caricato senza cartella di destinazione autorizzata. Per scrivere MP4 e JSON, apri prima la cartella.");
        }
        updateMarkerControls();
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
