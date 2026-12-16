/* MAGem Marker ID Manager — lettore MP4 in sola lettura
 * MODIFICA: 17/12/2026 - 00:10 CET
 * DESCRIZIONE: confronta i valori degli identificatori tra i box meta, non i riferimenti agli oggetti JavaScript.
 * MOTIVO: evitare falsi conflitti quando un MP4 contiene più box meta coerenti e rilevare conflitti reali per ciascun ID.
 * AMBITO: solo DEV, lettura in sola lettura
 * MODIFICA: 16/12/2026 - 22:20 CET
 * DESCRIZIONE: legge anche MAGem_Folder_ID mantenendo la lettura del vecchio MAGem_ID.
 * MOTIVO: verificare entrambi gli identificatori durante la migrazione.
 * AMBITO: DEV, sola lettura
 * MODIFICA: 13/12/2026 - 19:24 CET
 * DESCRIZIONE: legge MAGem_Marker_ID e riconosce in sola lettura il vecchio MAGem_ID per migrazione.
 * MOTIVO: adottare il nome canonico senza perdere gli identificatori già assegnati.
 * DATA: 2026-12-09
 * ORA: 19:35 CET
 * LIMITI: legge il file selezionato interamente in memoria; un file per volta.
 */
(() => {
  "use strict";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const TAG_NAME = "MAGem_Marker_ID";
  const LEGACY_TAG_NAME = "MAGem_ID";
  const FOLDER_TAG_NAME = "MAGem_Folder_ID";
  function fail(message) { throw new Error("Lettura MP4: " + message); }
  function u32(b,o){return new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(o,false);}
  function u64(b,o){return new DataView(b.buffer,b.byteOffset,b.byteLength).getBigUint64(o,false);}
  function ascii(b,s,e){let x="";for(let i=s;i<e;i++)x+=String.fromCharCode(b[i]);return x;}
  function boxes(b,start=0,end=b.length){
    const out=[];let p=start;
    while(p+8<=end){
      let size=u32(b,p),hs=8;
      if(size===1){if(p+16>end)fail("header esteso incompleto");size=Number(u64(b,p+8));hs=16;}
      else if(size===0)size=end-p;
      if(!Number.isSafeInteger(size)||size<hs||p+size>end)fail("dimensione box non valida in posizione "+p);
      out.push({type:ascii(b,p+4,p+8),start:p,size,headerSize:hs,bytes:b.subarray(p,p+size)});
      p+=size;
    }
    if(p!==end)fail("dati residui non interpretabili");
    return out;
  }
  function metaChildren(meta){
    const b=meta.bytes, hs=meta.headerSize;
    const sz=u32(b,hs), typ=ascii(b,hs+4,hs+8);
    const looks=sz>=8&&sz<=meta.size-hs&&/^[\x20-\x7e]{4}$/.test(typ);
    const prefix=looks?null:b.subarray(hs,hs+4);
    return {prefix,children:boxes(b,hs+(looks?0:4),meta.size)};
  }
  function readMeta(meta){
    const parsed=metaChildren(meta).children;
    const keys=parsed.find(x=>x.type==="keys"), ilst=parsed.find(x=>x.type==="ilst");
    if(!keys||!ilst)return null;
    const kp=keys.bytes.subarray(keys.headerSize);
    if(kp.length<8)fail("box keys incompleto");
    const count=u32(kp,4), entries=[];let p=8;
    for(let i=0;i<count;i++){
      if(p+8>kp.length)fail("indice keys incompleto");
      const n=u32(kp,p);if(n<8||p+n>kp.length)fail("voce keys non valida");
      entries.push({namespace:ascii(kp,p+4,p+8),name:decoder.decode(kp.subarray(p+8,p+n))});p+=n;
    }
    if(p!==kp.length)fail("dati residui in keys");
    const values=[];
    for(const item of boxes(ilst.bytes,ilst.headerSize,ilst.size)){
      const index=item.type.split("").reduce((v,c)=>(v*256+c.charCodeAt(0))>>>0,0);
      const key=entries[index-1];
      if(!key||key.namespace!=="mdta"||![TAG_NAME,LEGACY_TAG_NAME,FOLDER_TAG_NAME].includes(key.name))continue;
      const data=boxes(item.bytes,item.headerSize,item.size).find(x=>x.type==="data");
      if(!data||data.size<data.headerSize+8)continue;
      if(u32(data.bytes,data.headerSize)!==1)fail("MAGem_Marker_ID non codificato come testo UTF-8");
      values.push({name:key.name,value:decoder.decode(data.bytes.subarray(data.headerSize+8,data.size))});
    }
    const canonical=values.filter(x=>x.name===TAG_NAME).map(x=>x.value);
    const legacy=values.filter(x=>x.name===LEGACY_TAG_NAME).map(x=>x.value);
    const folder=values.filter(x=>x.name===FOLDER_TAG_NAME).map(x=>x.value);
    if(new Set(canonical).size>1||new Set(legacy).size>1||new Set(folder).size>1)fail("valori identificatore discordanti");
    if(canonical.length&&legacy.length&&canonical.at(-1)!==legacy.at(-1))
      fail("MAGem_Marker_ID e MAGem_ID contengono identificatori diversi");
    return {magemMarkerId:canonical.at(-1)||legacy.at(-1)||null,
      legacyMagemId:legacy.at(-1)||null,magemFolderId:folder.at(-1)||null,needsMigration:!canonical.length&&!!legacy.length};
  }
  function locate(b){
    const top=boxes(b),moov=top.find(x=>x.type==="moov");
    if(!moov)fail("box moov non trovato");
    const children=boxes(moov.bytes,moov.headerSize,moov.size);
    const metas=children.filter(x=>x.type==="meta");
    for(const udta of children.filter(x=>x.type==="udta"))
      metas.push(...boxes(udta.bytes,udta.headerSize,udta.size).filter(x=>x.type==="meta"));
    return {children,metas};
  }
  function recordingDate(children){
    const mvhd=children.find(x=>x.type==="mvhd");if(!mvhd)return null;
    const version=mvhd.bytes[mvhd.headerSize],o=mvhd.headerSize+4;
    let seconds;
    if(version===0)seconds=u32(mvhd.bytes,o);
    else if(version===1)seconds=Number(u64(mvhd.bytes,o));
    else return null;
    const unix=seconds-2082844800;
    if(!Number.isFinite(unix)||unix<=0)return null;
    const d=new Date(unix*1000);return Number.isNaN(d.getTime())?null:d.toISOString();
  }
  function read(arrayBuffer){
    const b=new Uint8Array(arrayBuffer), found=locate(b);
    const records=found.metas.map(readMeta).filter(Boolean);
    for (const [field, label] of [
      ["magemMarkerId", "MAGem_Marker_ID"],
      ["magemFolderId", "MAGem_Folder_ID"],
      ["legacyMagemId", "MAGem_ID"]
    ]) {
      const values=records.map(record=>record[field]).filter(Boolean);
      if(new Set(values).size>1)fail("valori " + label + " discordanti tra i box MP4");
    }
    const canonical=records.map(x=>x.magemMarkerId).filter(Boolean);
    return {magemMarkerId:canonical.at(-1)||null,
      magemFolderId:records.map(x=>x.magemFolderId).filter(Boolean).at(-1)||null,
      legacyMagemId:records.map(x=>x.legacyMagemId).filter(Boolean).at(-1)||null,
      needsMigration:records.some(x=>x.needsMigration),
      recordingDate:recordingDate(found.children),bytes:b.length};
  }
  window.MAGemMP4Reader=Object.freeze({read,tagName:TAG_NAME,legacyTagName:LEGACY_TAG_NAME});
})();