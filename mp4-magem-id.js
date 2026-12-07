"use strict";

/*
 * MODIFICA: 08/12/2026 - 00:07
 * DESCRIZIONE: introduce la lettura e l'aggiornamento non distruttivo del tag MP4 MAGem_ID.
 * MOTIVO: registrare l'identificatore previsto dall'architettura v0.2 senza ricodificare audio o video.
 * AMBITO: modulo tecnico isolato; non modifica ancora il flusso di selezione o salvataggio del Player.
 */

(() => {
  const TAG_NAME = "MAGem_ID";
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });

  function fail(message) { throw new Error("MP4 MAGem_ID: " + message); }
  function readU32(bytes, offset) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false);
  }
  function writeU32(value) {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, false);
    return out;
  }
  function readU64(bytes, offset) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return view.getBigUint64(offset, false);
  }
  function writeU64(value) {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, false);
    return out;
  }
  function concat(parts) {
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }
  function ascii(bytes, start, end) {
    let value = "";
    for (let i = start; i < end; i++) value += String.fromCharCode(bytes[i]);
    return value;
  }
  function box(type, ...parts) {
    const body = concat(parts), size = body.length + 8;
    if (size > 0xffffffff) fail("dimensione atom non supportata.");
    return concat([writeU32(size), encoder.encode(type), body]);
  }
  function parseBoxes(bytes, start = 0, end = bytes.length) {
    const result = [];
    let offset = start;
    while (offset + 8 <= end) {
      let size = readU32(bytes, offset), headerSize = 8;
      if (size === 1) {
        if (offset + 16 > end) fail("header atom esteso incompleto.");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        size = view.getUint32(offset + 8, false) * 0x100000000 + view.getUint32(offset + 12, false);
        headerSize = 16;
      } else if (size === 0) size = end - offset;
      if (!Number.isSafeInteger(size) || size < headerSize || offset + size > end) {
        fail("struttura atom non valida in posizione " + offset + ".");
      }
      result.push({
        type: ascii(bytes, offset + 4, offset + 8),
        start: offset, size, headerSize,
        bytes: bytes.subarray(offset, offset + size)
      });
      offset += size;
    }
    if (offset !== end) fail("dati residui non interpretabili nella struttura MP4.");
    return result;
  }
  function metaChildren(meta) {
    const firstSize = readU32(meta.bytes, meta.headerSize);
    const firstType = ascii(meta.bytes, meta.headerSize + 4, meta.headerSize + 8);
    const firstLooksLikeBox = firstSize >= 8 &&
      firstSize <= meta.size - meta.headerSize &&
      /^[\x20-\x7e]{4}$/.test(firstType);
    const hasFullBoxHeader = !firstLooksLikeBox;
    const prefix = hasFullBoxHeader ? meta.bytes.subarray(meta.headerSize, meta.headerSize + 4) : null;
    const childStart = meta.headerSize + (hasFullBoxHeader ? 4 : 0);
    return { hasFullBoxHeader, prefix, children: parseBoxes(meta.bytes, childStart, meta.size) };
  }
  function readMetaTag(meta) {
    const parsed = metaChildren(meta);
    const keysBox = parsed.children.find(item => item.type === "keys");
    const ilstBox = parsed.children.find(item => item.type === "ilst");
    if (!keysBox || !ilstBox) return null;
    const keyPayload = keysBox.bytes.subarray(keysBox.headerSize);
    if (keyPayload.length < 8) fail("atom keys incompleto.");
    const keyCount = readU32(keyPayload, 4), keys = [];
    let keyOffset = 8;
    for (let i = 0; i < keyCount; i++) {
      if (keyOffset + 8 > keyPayload.length) fail("indice keys incompleto.");
      const entrySize = readU32(keyPayload, keyOffset);
      if (entrySize < 8 || keyOffset + entrySize > keyPayload.length) fail("voce keys non valida.");
      keys.push({
        namespace: ascii(keyPayload, keyOffset + 4, keyOffset + 8),
        name: decoder.decode(keyPayload.subarray(keyOffset + 8, keyOffset + entrySize))
      });
      keyOffset += entrySize;
    }
    if (keyOffset !== keyPayload.length) fail("dati residui nell'atom keys.");
    const items = parseBoxes(ilstBox.bytes, ilstBox.headerSize, ilstBox.size), values = [];
    for (const item of items) {
      const index = item.type.split("").reduce((v, c) => (v * 256 + c.charCodeAt(0)) >>> 0, 0);
      const key = keys[index - 1];
      if (!key || key.namespace !== "mdta" || key.name !== TAG_NAME) continue;
      const dataBox = parseBoxes(item.bytes, item.headerSize, item.size).find(child => child.type === "data");
      if (!dataBox || dataBox.size < dataBox.headerSize + 8) continue;
      if (readU32(dataBox.bytes, dataBox.headerSize) !== 1) fail("MAGem_ID non è codificato come testo UTF-8.");
      values.push(decoder.decode(dataBox.bytes.subarray(dataBox.headerSize + 8, dataBox.size)));
    }
    if (values.length > 1 && new Set(values).size > 1) fail("sono presenti valori MAGem_ID discordanti.");
    return values.length ? values[values.length - 1] : null;
  }
  function findMetaBoxes(moovChildren) {
    const result = moovChildren.filter(item => item.type === "meta");
    for (const udta of moovChildren.filter(item => item.type === "udta")) {
      const children = parseBoxes(udta.bytes, udta.headerSize, udta.size);
      result.push(...children.filter(item => item.type === "meta").map(item => ({
        ...item, parent: udta, parentChildren: children
      })));
    }
    return result;
  }
  function locate(bytes) {
    const top = parseBoxes(bytes);
    const moov = top.find(item => item.type === "moov");
    if (!moov) fail("atom moov non trovato.");
    const mdats = top.filter(item => item.type === "mdat");
    if (!mdats.length) fail("atom mdat non trovato.");
    const before = mdats.some(item => item.start < moov.start);
    const after = mdats.some(item => item.start > moov.start);
    if (before && after) fail("layout MP4 con mdat su entrambi i lati di moov non supportato.");
    if (after && top.some(item => ["moof", "sidx"].includes(item.type))) {
      fail("MP4 frammentato o indicizzato non supportato per la scrittura dei metadati.");
    }
    const moovChildren = parseBoxes(moov.bytes, moov.headerSize, moov.size);
    return {
      top, moov, moovChildren, mdats,
      requiresOffsetAdjustment: after,
      metas: findMetaBoxes(moovChildren)
    };
  }
  function adjustChunkOffsets(moovBytes, delta, minimumOffset, fileSize) {
    const containers = new Set(["moov", "trak", "mdia", "minf", "stbl"]);
    function adjust(item) {
      if (item.type === "stco" || item.type === "co64") {
        const payload = item.bytes.subarray(item.headerSize);
        if (payload.length < 8) fail("atom " + item.type + " incompleto.");
        const count = readU32(payload, 4), width = item.type === "stco" ? 4 : 8;
        if (payload.length !== 8 + count * width) fail("tabella " + item.type + " non valida.");
        const entries = [];
        for (let i = 0; i < count; i++) {
          const offset = width === 4 ? BigInt(readU32(payload, 8 + i * width)) : readU64(payload, 8 + i * width);
          if (offset < BigInt(minimumOffset) || offset >= BigInt(fileSize)) fail("offset chunk fuori dall'area dati del MP4.");
          const shifted = offset + BigInt(delta);
          if (width === 4 && shifted > 0xffffffffn) fail("offset stco oltre il limite a 32 bit.");
          entries.push(width === 4 ? writeU32(Number(shifted)) : writeU64(shifted));
        }
        return box(item.type, payload.subarray(0, 8), ...entries);
      }
      if (!containers.has(item.type)) return item.bytes;
      const children = parseBoxes(item.bytes, item.headerSize, item.size);
      const updated = children.map(adjust);
      if (updated.every((part, index) => part === children[index].bytes)) return item.bytes;
      return box(item.type, ...updated);
    }
    const root = parseBoxes(moovBytes);
    if (root.length !== 1 || root[0].type !== "moov") fail("nuovo atom moov non valido.");
    return adjust(root[0]);
  }

  function read(bytes) {
    const values = locate(bytes).metas.map(readMetaTag).filter(value => value !== null);
    if (values.length > 1 && new Set(values).size > 1) fail("metadati MAGem_ID discordanti.");
    return values.length ? values[values.length - 1] : null;
  }
  function makeKeyEntry() {
    const name = encoder.encode(TAG_NAME);
    return concat([writeU32(name.length + 8), encoder.encode("mdta"), name]);
  }
  function makeTagItem(index, value) {
    const data = box("data", writeU32(1), writeU32(0), encoder.encode(value));
    const type = new Uint8Array([(index >>> 24) & 255, (index >>> 16) & 255, (index >>> 8) & 255, index & 255]);
    return box(ascii(type, 0, 4), data);
  }
  function updateMeta(meta, value) {
    const parsed = metaChildren(meta);
    const keysBox = parsed.children.find(item => item.type === "keys");
    const ilstBox = parsed.children.find(item => item.type === "ilst");
    let keys = [], items = [];
    if (keysBox) {
      const payload = keysBox.bytes.subarray(keysBox.headerSize), count = readU32(payload, 4);
      let offset = 8;
      for (let i = 0; i < count; i++) {
        const size = readU32(payload, offset);
        keys.push(payload.subarray(offset, offset + size));
        offset += size;
      }
      if (offset !== payload.length) fail("atom keys non valido.");
    }
    if (ilstBox) items = parseBoxes(ilstBox.bytes, ilstBox.headerSize, ilstBox.size);
    let index = keys.findIndex(entry =>
      ascii(entry, 4, 8) === "mdta" && decoder.decode(entry.subarray(8)) === TAG_NAME
    ) + 1;
    if (index === 0) { keys.push(makeKeyEntry()); index = keys.length; }
    const newKeys = box("keys", writeU32(0), writeU32(keys.length), ...keys);
    const newItems = items.filter(item => {
      const itemIndex = item.type.split("").reduce((n, c) => (n * 256 + c.charCodeAt(0)) >>> 0, 0);
      return itemIndex !== index;
    }).map(item => item.bytes);
    newItems.push(makeTagItem(index, value));
    const newIlst = box("ilst", ...newItems);
    const children = parsed.children.map(item =>
      item.type === "keys" ? newKeys : item.type === "ilst" ? newIlst : item.bytes
    );
    if (!keysBox) children.push(newKeys);
    if (!ilstBox) children.push(newIlst);
    return box("meta", ...(parsed.prefix ? [parsed.prefix] : []), ...children);
  }
  function makeNewMeta(value) {
    const hdlr = box("hdlr", writeU32(0), writeU32(0), encoder.encode("mdta"), new Uint8Array(12), new Uint8Array([0]));
    return box("meta", writeU32(0), hdlr, box("keys", writeU32(0), writeU32(1), makeKeyEntry()),
      box("ilst", makeTagItem(1, value)));
  }
  function prepareWrite(bytes, value) {
    if (typeof value !== "string" || !/^\d{8}_\d{6}$/.test(value)) fail("formato MAGem_ID non valido; atteso YYYYMMDD_HHMMSS.");
    const { moov, moovChildren, mdats, requiresOffsetAdjustment, metas } = locate(bytes);
    const existingId = read(bytes);
    if (existingId && existingId !== value) fail("MAGem_ID già assegnato e immutabile; aggiornamento rifiutato.");
    if (existingId === value) return {
      moovOffset: moov.start, oldMoovSize: moov.size, newMoov: moov.bytes,
      outputSize: bytes.length, delta: 0, unchanged: true
    };
    const matchingMeta = metas.find(meta => {
      try {
        const children = metaChildren(meta).children;
        return children.some(item => item.type === "keys") && children.some(item => item.type === "ilst");
      } catch (_) { return false; }
    });
    let newMoov;
    if (matchingMeta) {
      const updatedMeta = updateMeta(matchingMeta, value);
      if (matchingMeta.parent) {
        const newUdta = box("udta", ...matchingMeta.parentChildren.map(item =>
          item === matchingMeta ? updatedMeta : item.bytes
        ));
        newMoov = box("moov", ...moovChildren.map(item =>
          item === matchingMeta.parent ? newUdta : item.bytes
        ));
      } else {
        newMoov = box("moov", ...moovChildren.map(item =>
          item === matchingMeta ? updatedMeta : item.bytes
        ));
      }
    } else {
      const newMeta = makeNewMeta(value);
      const udta = moovChildren.find(item => item.type === "udta");
      if (udta) {
        const children = parseBoxes(udta.bytes, udta.headerSize, udta.size);
        const newUdta = box("udta", ...children.map(item => item.bytes), newMeta);
        newMoov = box("moov", ...moovChildren.map(item => item === udta ? newUdta : item.bytes));
      } else newMoov = box("moov", ...moovChildren.map(item => item.bytes), box("udta", newMeta));
    }
    const delta = newMoov.length - moov.size;
    if (requiresOffsetAdjustment && delta !== 0) {
      newMoov = adjustChunkOffsets(newMoov, delta, mdats[0].start, bytes.length);
    }
    return { moovOffset: moov.start, oldMoovSize: moov.size, newMoov,
      outputSize: bytes.length + delta, delta, unchanged: false };
  }
  /*
   * MODIFICA: 08/12/2026 - 00:17
   * DESCRIZIONE: legge recordingDate da mvhd e aggiorna gli offset stco/co64 quando moov precede mdat.
   * MOTIVO: mantenere leggibili i MP4 con entrambe le disposizioni comuni dei box senza ricodificare i flussi.
   */
  function readRecordingDate(bytes) {
    const { moovChildren } = locate(bytes);
    const mvhd = moovChildren.find(item => item.type === "mvhd");
    if (!mvhd) return null;
    const version = mvhd.bytes[mvhd.headerSize];
    const offset = mvhd.headerSize + 4;
    let seconds;
    if (version === 0) seconds = readU32(mvhd.bytes, offset);
    else if (version === 1) {
      const view = new DataView(mvhd.bytes.buffer, mvhd.bytes.byteOffset, mvhd.bytes.byteLength);
      seconds = Number(view.getBigUint64(offset, false));
    } else return null;
    const unixSeconds = seconds - 2082844800;
    if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
    const date = new Date(unixSeconds * 1000);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  function readFromFile(file) { return file.arrayBuffer().then(buffer => read(new Uint8Array(buffer))); }
  window.MAGemMP4Metadata = Object.freeze({ read, readFromFile, readRecordingDate, prepareWrite, tagName: TAG_NAME });
})();