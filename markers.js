
"use strict";

/* MAGem VideoLab - Modulo Marcatori v2.0
   Unica entità registrata: marker.
   Gli intervalli si ricavano da due marker.
*/

(() => {
  const state = { items: [] };
  let markersDirty = false;
  let jsonLoaded = false;
  let markerStructureConflict = false;
  let insertionActive = false, insertionFrame = null, selectedMarkerId = null, videoReady = false;
  const $m = id => document.getElementById(id);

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
    if (add) add.disabled = !insertionActive && (!videoReady || markerStructureConflict || state.items.some(m => m.frame === current));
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


  /*
   * MODIFICA: 08/12/2026 - 00:17
   * DESCRIZIONE: integra associazione MP4/JSON tramite MAGem_ID, scrittura nella cartella autorizzata, verifica SHA-256 e caricamento automatico.
   * MOTIVO: applicare l'architettura v0.2 senza scansione della cartella né associazioni persistenti tra cartelle.
   * TUTELA: non sovrascrive JSON discordanti e sospende il caricamento quando cambia la struttura temporale del video.
   */
  function markerJsonName() {
    return fileObj.name.replace(/\.[^.]+$/, "") + ".marks.json";
  }

  function makeMagemId() {
    const d = new Date();
    const p = n => String(n).padStart(2, "0");
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  /*
   * MODIFICA: 08/12/2026 - 00:17
   * DESCRIZIONE: riutilizza il buffer MP4 già analizzato per verifica e calcolo SHA-256.
   * MOTIVO: ridurre letture duplicate e pressione sulla memoria dei dispositivi mobili.
   */
  async function sha256Buffer(buffer) {
    if (!window.crypto?.subtle) throw Error("SHA-256 non disponibile in questo contesto.");
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  }

  /*
   * MODIFICA: 08/12/2026 - 00:17
   * DESCRIZIONE: confronta dimensione e ultima modifica del MP4 selezionato con il file fisico corrente.
   * MOTIVO: evitare di associare marker a un contenuto cambiato esternamente mentre il Player conserva i vecchi sample.
   */
  function assertVideoSnapshot(selectedFile, currentFile) {
    if (selectedFile && (selectedFile.size !== currentFile.size ||
        (selectedFile.lastModified || 0) !== (currentFile.lastModified || 0))) {
      throw Error("Il MP4 è cambiato dopo l'apertura. Ricarica il video prima di proseguire.");
    }
  }

  async function getJsonHandle(directory, name) {
    try {
      return await directory.getFileHandle(name);
    } catch (error) {
      if (error.name === "NotFoundError") return null;
      throw error;
    }
  }

  async function writeJsonHandle(handle, data) {
    const writable = await handle.createWritable();
    try {
      await writable.write(JSON.stringify(data, null, 2));
      await writable.close();
    } catch (error) {
      try { await writable.abort(); } catch (_) {}
      throw error;
    }
  }

  function makeJsonData(id, sha256, markers, file) {
    const video = identity();
    video.fileSize = file.size;
    video.lastModified = file.lastModified || 0;
    const data = {
      format: "MAGem-VideoLab-Markers",
      schemaVersion: 3,
      MAGem_ID: id,
      sha256,
      video,
      markers
    };
    if (window.MAGemVideoRecordingDate) {
      data.recordingDate = window.MAGemVideoRecordingDate;
    }
    return data;
  }

  /*
   * MODIFICA: 08/12/2026 - 00:17
   * DESCRIZIONE: mantiene separato il buffer MP4 usato dal Player dal file fisico aggiornato nei metadati.
   * MOTIVO: preservare gli offset dei sample già analizzati quando l'inserimento del tag sposta mdat.
   *
   * Il buffer del Player resta quello originario: i suoi offset di sample sono
   * riferiti alla disposizione MP4 letta all'apertura. Il file aggiornato viene
   * restituito separatamente per verifica e SHA-256, senza alterare la riproduzione corrente.
   */
  async function assignMagemId(fileHandle, id, sourceFile, sourceBuffer) {
    const plan = window.MAGemMP4Metadata.prepareWrite(new Uint8Array(sourceBuffer), id);

    if (!plan.unchanged) {
      const writable = await fileHandle.createWritable();
      try {
        await writable.write({
          type: "write", position: 0,
          data: sourceFile.slice(0, plan.moovOffset)
        });
        await writable.write({
          type: "write", position: plan.moovOffset,
          data: new Blob([plan.newMoov])
        });
        await writable.write({
          type: "write", position: plan.moovOffset + plan.newMoov.length,
          data: sourceFile.slice(plan.moovOffset + plan.oldMoovSize)
        });
        await writable.truncate(plan.outputSize);
        await writable.close();
      } catch (error) {
        try { await writable.abort(); } catch (_) {}
        throw error;
      }
    }

    const updatedFile = await fileHandle.getFile();
    const updatedBuffer = await updatedFile.arrayBuffer();
    const verifiedId = window.MAGemMP4Metadata.read(new Uint8Array(updatedBuffer));
    if (verifiedId !== id) throw Error("Verifica MAGem_ID fallita dopo la scrittura.");

    fileObj = updatedFile;
    window.MAGemVideoMAGemId = id;
    return { file: updatedFile, buffer: updatedBuffer };
  }

  function markersAreValid(markers) {
    if (!Array.isArray(markers)) return false;
    const ids = new Set();
    return markers.every(m => {
      if (!m || typeof m.id !== "string" || !m.id || ids.has(m.id) ||
          typeof m.label !== "string" || !Number.isInteger(m.frame) ||
          m.frame < 0 || m.frame >= total || !Number.isFinite(m.pts) ||
          !Number.isFinite(m.timeSeconds) ||
          (m.note !== undefined && typeof m.note !== "string")) return false;
      ids.add(m.id);
      return true;
    });
  }

  async function loadJSONFromFolder() {
    const directory = window.MAGemVideoDirectoryHandle;
    const videoHandle = window.MAGemVideoFileHandle;
    if (!directory || !videoHandle) return;

    try {
      const videoFile = await videoHandle.getFile();
      assertVideoSnapshot(fileObj, videoFile);
      const videoBuffer = await videoFile.arrayBuffer();
      const id = window.MAGemMP4Metadata.read(new Uint8Array(videoBuffer));
      window.MAGemVideoMAGemId = id;
      const name = markerJsonName();
      const jsonHandle = await getJsonHandle(directory, name);

      if (!id) {
        if (jsonHandle) {
          throw Error("Esiste già un JSON con questo nome, ma il MP4 non contiene MAGem_ID. Il file non è stato modificato.");
        }
        $m("markerStatus").textContent =
          "Video senza MAGem_ID. L'identificatore verrà assegnato al primo salvataggio dei marker.";
        return;
      }

      if (!jsonHandle) {
        const sha256 = await sha256Buffer(videoBuffer);
        const data = makeJsonData(id, sha256, [], videoFile);
        const created = await directory.getFileHandle(name, { create: true });
        await writeJsonHandle(created, data);
        state.items = [];
        jsonLoaded = true;
        markersDirty = false;
        updateMarkerControls();
        render();
        $m("markerStatus").textContent = "JSON mancante creato nella cartella del video.";
        return;
      }

      const jsonFile = await jsonHandle.getFile();
      const data = JSON.parse(await jsonFile.text());
      if (data.format !== "MAGem-VideoLab-Markers" || data.schemaVersion !== 3 ||
          data.MAGem_ID !== id || !data.video || !Array.isArray(data.markers)) {
        throw Error("Il JSON esiste, ma formato o MAGem_ID non corrispondono. Non è stato sovrascritto.");
      }

      /*
       * MODIFICA: 08/12/2026 - 00:17
       * DESCRIZIONE: registra nel JSON markerReviewRequired e sospende il caricamento dei marker quando SHA-256 cambia.
       * MOTIVO: non assumere che marker precedenti restino validi dopo una modifica del contenuto MP4.
       */
      const sha256 = await sha256Buffer(videoBuffer);
      if (data.sha256 !== sha256) {
        data.markerReviewRequired = true;
        data.sha256 = sha256;
        data.video.fileSize = videoFile.size;
        data.video.lastModified = videoFile.lastModified || 0;
        await writeJsonHandle(jsonHandle, data);
      }

      if (data.markerReviewRequired === true) {
        markersDirty = false;
        jsonLoaded = false;
        markerStructureConflict = true;
        $m("markerStatus").textContent =
          "I marker sono conservati nel JSON ma restano sospesi in attesa di verifica della loro validità sul video modificato.";
        updateMarkerControls();
        return;
      }

      const structureMatches =
        data.video.frameCount === total &&
        data.video.timescale === timescale &&
        data.video.firstPts === ptsOf(0) &&
        data.video.lastPts === ptsOf(total - 1);

      if (!structureMatches) {
        markersDirty = false;
        jsonLoaded = false;
        markerStructureConflict = true;
        $m("markerStatus").textContent =
          "La struttura temporale del video non coincide con quella registrata. Marker conservati nel JSON ma non caricati.";
        updateMarkerControls();
        return;
      }

      if (!markersAreValid(data.markers)) {
        throw Error("Il JSON contiene marker non validi per la struttura attuale del video.");
      }

      state.items = data.markers;
      selectedMarkerId = null;
      markersDirty = false;
      jsonLoaded = true;
      markerStructureConflict = false;
      updateMarkerControls();
      render();
      $m("markerStatus").textContent =
        "Caricati " + state.items.length + " marker dal JSON associato al MAGem_ID.";
    } catch (error) {
      jsonLoaded = false;
      markerStructureConflict = true;
      $m("markerStatus").textContent = "Gestione JSON non riuscita: " + error.message;
      updateMarkerControls();
    }
  }

  async function saveJSON() {
    const video = identity();
    const directory = window.MAGemVideoDirectoryHandle;
    const fileHandle = window.MAGemVideoFileHandle;

    if (!video) {
      $m("markerStatus").textContent = "Carica prima un video.";
      return;
    }
    if (markerStructureConflict) {
      $m("markerStatus").textContent = "Salvataggio sospeso: prima occorre risolvere la discordanza tra JSON e struttura del video.";
      return;
    }
    if (!directory || !fileHandle) {
      $m("markerStatus").textContent =
        "Per salvare nella stessa cartella, autorizza la cartella e scegli il video da lì.";
      return;
    }

    try {
      let videoFile = await fileHandle.getFile();
      assertVideoSnapshot(fileObj, videoFile);
      let videoBuffer = await videoFile.arrayBuffer();
      let id = window.MAGemMP4Metadata.read(new Uint8Array(videoBuffer));
      const jsonName = markerJsonName();
      let jsonHandle = await getJsonHandle(directory, jsonName);

      if (!id) {
        if (jsonHandle) {
          throw Error("Esiste già un JSON con questo nome ma il MP4 non ha MAGem_ID. Per sicurezza non verrà sovrascritto.");
        }
        id = makeMagemId();
        const updated = await assignMagemId(fileHandle, id, videoFile, videoBuffer);
        videoFile = updated.file;
        videoBuffer = updated.buffer;
      } else if (jsonHandle) {
        const existingData = JSON.parse(await (await jsonHandle.getFile()).text());
        if (existingData.MAGem_ID !== id || existingData.schemaVersion !== 3) {
          throw Error("Il JSON esistente non contiene lo stesso MAGem_ID e schema atteso. Non verrà sovrascritto.");
        }
        if (!jsonLoaded) {
          throw Error("Il JSON esistente non è stato caricato o verificato. Non verrà sovrascritto.");
        }
      }

      const sha256 = await sha256Buffer(videoBuffer);
      const data = makeJsonData(id, sha256, state.items, videoFile);
      if (!jsonHandle) jsonHandle = await directory.getFileHandle(jsonName, { create: true });
      await writeJsonHandle(jsonHandle, data);

      window.MAGemVideoMAGemId = id;
      markersDirty = false;
      jsonLoaded = true;
      updateMarkerControls();
      $m("markerStatus").textContent = "JSON salvato nella cartella del video · MAGem_ID " + id + ".";
    } catch (error) {
      $m("markerStatus").textContent = "Salvataggio non riuscito: " + error.message;
    }
  }

  async function loadJSON(file) {
    try {
      const data = JSON.parse(await file.text());
      const expected = identity();

      if (!expected) throw Error("Carica prima il video.");

      if (
        data.format !== "MAGem-VideoLab-Markers" ||
        data.schemaVersion !== 2 ||
        !data.video ||
        !Array.isArray(data.markers)
      ) {
        throw Error("Formato JSON non riconosciuto.");
      }

      for (const key of [
        "fileName", "fileSize", "frameCount",
        "timescale", "firstPts", "lastPts"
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
      markerStructureConflict = false;
      updateMarkerControls();
      render();

      $m("markerStatus").textContent =
        "Caricati " + state.items.length + " marker.";

    } catch (error) {
      $m("markerStatus").textContent =
        "Caricamento non riuscito: " + error.message;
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
        <input id="loadMarkersFile" type="file"
          accept=".json,application/json" style="display:none">
      </div>

      <div id="markerStatus" class="markerHint">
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

    $m("loadMarkersBtn").onclick =
      () => $m("loadMarkersFile").click();

    $m("loadMarkersFile").onchange = event => {
      const file = event.target.files?.[0];
      if (file) loadJSON(file);
      event.target.value = "";
    };

    markPrev.onclick = () => navigateMarker(-1);
    markNext.onclick = () => navigateMarker(1);
    setInsertionMode(false);
    updateMarkerControls();

    window.addEventListener("magVideoFileSelected", () => {
      state.items = [];
      markersDirty = false;
      jsonLoaded = false;
      markerStructureConflict = false;
      videoReady = false;
      selectedMarkerId = null;
      if (insertionActive) finishInsertion();
      updateMarkerControls();
      showSelectedMarker();
      render();
    });

    window.addEventListener("magVideoReady", () => {
      videoReady = true;
      updateMarkerControls();
      showSelectedMarker();
      void loadJSONFromFolder();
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
