// ==========================================================================
// 06-export.js
// Gravação de EXIF no JPEG e exportação individual / em lote (ZIP ou pasta).
//
// MUDANÇA IMPORTANTE NESTA REVISÃO: fotos que já são JPEG não são mais
// redesenhadas em um canvas na exportação. A versão anterior recomprimia
// TODA foto exportada a 92% de qualidade e reconstruía o EXIF só com os
// poucos campos listados aqui -- ou seja, cada exportação degradava a
// imagem e descartava metadados originais (orientação, dados do fabricante,
// perfil, subsegundos, etc). Agora os bytes originais são preservados e só
// o bloco EXIF é reescrito, mesclado por cima do que já existia. O caminho
// via canvas continua existindo como último recurso (PNG/WEBP/HEIC ou JPEG
// que o piexif não conseguir processar).
//
// Carregado como script clássico (não módulo) -- veja index.html.
// ==========================================================================

function ensureJpgExtension(name) {
  return name.replace(/\.(jpe?g|heic|heif|tiff?|png|webp|bmp|gif)$/i, '') + '.jpg';
}

// Dois arquivos com o mesmo nome dentro do ZIP faziam o segundo sobrescrever
// o primeiro silenciosamente -- a pessoa baixava 40 fotos e recebia 38.
function makeUniqueName(name, usedSet) {
  if (!usedSet.has(name)) { usedSet.add(name); return name; }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext  = dot > 0 ? name.slice(dot) : '';
  let i = 2;
  let candidate;
  do { candidate = `${base} (${i++})${ext}`; } while (usedSet.has(candidate));
  usedSet.add(candidate);
  return candidate;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  // O anchor precisa estar no documento antes do clique: em alguns
  // navegadores (e servindo o site por IP na rede local) um anchor solto
  // simplesmente não dispara o download.
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentNode) a.remove();
    URL.revokeObjectURL(url);
  }, 2000);
}

// Graus decimais -> [grau, minuto, segundo] racionais para o piexif.
// O denominador dos segundos era 100 (≈0,3 m de resolução); com 10000 o
// erro de arredondamento vira alguns milímetros, o que importa quando a
// coordenada foi ajustada à mão no mapa.
function decimalToRational(decimal) {
  const d = Math.abs(decimal);
  const deg = Math.floor(d);
  const minFull = (d - deg) * 60;
  const min = Math.floor(minFull);
  const sec = Math.round((minFull - min) * 60 * 10000);
  return [[deg, 1], [min, 1], [sec, 10000]];
}

function _fileToBinaryString(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo'));
    reader.onload = () => {
      const bytes = new Uint8Array(reader.result);
      // String.fromCharCode(...bytes) estoura a pilha em arquivos grandes;
      // por isso a conversão é feita em blocos.
      let out = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      resolve(out);
    };
    reader.readAsArrayBuffer(file);
  });
}

function _binaryStringToBlob(bin, type) {
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i) & 0xff;
  return new Blob([arr], { type: type || 'image/jpeg' });
}

function _isJpegFile(photo) {
  if (!photo.file) return false;
  if (photo.file.type) return photo.file.type === 'image/jpeg' || photo.file.type === 'image/jpg';
  return /\.jpe?g$/i.test(photo.name || photo.file.name || '');
}

// Monta o dicionário EXIF a ser gravado, partindo do que o arquivo já tinha
// (quando disponível) e sobrescrevendo apenas o que o app edita.
function _buildExifObject(photo, baseExifObj) {
  const exif = photo.exif || {};
  const obj = {
    '0th':  Object.assign({}, (baseExifObj && baseExifObj['0th'])  || {}),
    'Exif': Object.assign({}, (baseExifObj && baseExifObj['Exif']) || {}),
    'GPS':  Object.assign({}, (baseExifObj && baseExifObj['GPS'])  || {}),
    'Interop': (baseExifObj && baseExifObj['Interop']) || {},
    '1st': (baseExifObj && baseExifObj['1st']) || {},
    'thumbnail': (baseExifObj && baseExifObj.thumbnail) || null
  };

  const zerothIfd = obj['0th'];
  const exifIfd = obj['Exif'];
  const gpsIfd = obj['GPS'];

  if (exif.Make)     zerothIfd[piexif.ImageIFD.Make]     = String(exif.Make);
  if (exif.Model)    zerothIfd[piexif.ImageIFD.Model]    = String(exif.Model);
  if (exif.Software) zerothIfd[piexif.ImageIFD.Software] = String(exif.Software);
  zerothIfd[piexif.ImageIFD.ImageDescription] = photo.name;

  if (exif.DateTimeOriginal) {
    // piexif espera "YYYY:MM:DD HH:MM:SS"
    let dt = exif.DateTimeOriginal;
    if (dt instanceof Date) {
      const p = n => String(n).padStart(2, '0');
      dt = `${dt.getFullYear()}:${p(dt.getMonth() + 1)}:${p(dt.getDate())} ` +
           `${p(dt.getHours())}:${p(dt.getMinutes())}:${p(dt.getSeconds())}`;
    } else if (typeof dt === 'string') {
      dt = dt.replace(/-/g, ':').replace('T', ' ').slice(0, 19);
    }
    exifIfd[piexif.ExifIFD.DateTimeOriginal]  = dt;
    exifIfd[piexif.ExifIFD.DateTimeDigitized] = dt;
    zerothIfd[piexif.ImageIFD.DateTime] = dt;
  }

  const focal = toNum(exif.FocalLength);
  if (focal != null) exifIfd[piexif.ExifIFD.FocalLength] = [Math.round(focal * 100), 100];
  const fnum = toNum(exif.FNumber);
  if (fnum != null) exifIfd[piexif.ExifIFD.FNumber] = [Math.round(fnum * 100), 100];
  const iso = toNum(exif.ISO);
  if (iso != null) exifIfd[piexif.ExifIFD.ISOSpeedRatings] = Math.round(iso);
  const expo = toNum(exif.ExposureTime);
  if (expo != null && expo > 0) exifIfd[piexif.ExifIFD.ExposureTime] = [1, Math.round(1 / expo)];
  if (exif.LensModel) exifIfd[piexif.ExifIFD.LensModel] = String(exif.LensModel);

  if (photo.lat != null && photo.lng != null) {
    gpsIfd[piexif.GPSIFD.GPSLatitudeRef]  = photo.lat >= 0 ? 'N' : 'S';
    gpsIfd[piexif.GPSIFD.GPSLatitude]     = decimalToRational(photo.lat);
    gpsIfd[piexif.GPSIFD.GPSLongitudeRef] = photo.lng >= 0 ? 'E' : 'W';
    gpsIfd[piexif.GPSIFD.GPSLongitude]    = decimalToRational(photo.lng);
    const alt = toNum(exif.GPSAltitude);
    if (alt != null) {
      gpsIfd[piexif.GPSIFD.GPSAltitudeRef] = alt >= 0 ? 0 : 1;
      gpsIfd[piexif.GPSIFD.GPSAltitude]    = [Math.round(Math.abs(alt) * 100), 100];
    }
  }

  return obj;
}

// Caminho de último recurso: redesenha em canvas (perde qualidade). Só usado
// para formatos que não são JPEG ou quando a injeção direta falha.
async function _rebuildViaCanvas(photo) {
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Falha ao decodificar a imagem'));
    i.src = photo.url;
  });

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d').drawImage(img, 0, 0);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);

  const exifBytes = piexif.dump(_buildExifObject(photo, null));
  const jpegWithExif = piexif.insert(exifBytes, dataUrl);

  const binary = atob(jpegWithExif.split(',')[1]);
  return _binaryStringToBlob(binary, 'image/jpeg');
}

// ─── GRAVAÇÃO RÁPIDA DE EXIF ───────────────────────────────────────────────
// O EXIF fica no cabeçalho do JPEG (primeiros KB). A versão anterior lia a
// foto INTEIRA (10-25 MB), convertia byte a byte para string, deixava o
// piexif refazer o arquivo todo e convertia de volta -- era isso que
// deixava a exportação lenta. Agora só o cabeçalho é lido; o bloco EXIF
// novo é montado e o restante da imagem é reaproveitado com Blob.slice(),
// sem ser lido nem copiado pelo JavaScript. O resultado é byte a byte o
// mesmo que o piexif.insert produzia (mesma posição do segmento APP1).

function _u8ToBin(u8) {
  let out = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
  }
  return out;
}

// Lê só os segmentos anteriores ao SOS (início dos dados da imagem).
async function _readJpegHeader(blob) {
  let size = Math.min(blob.size, 256 * 1024);
  let buf = new Uint8Array(await blob.slice(0, size).arrayBuffer());
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) throw new Error('Não é JPEG');
  const segs = [];
  let pos = 2;
  const ensure = async need => {
    if (need <= buf.length) return;
    if (buf.length >= blob.size) throw new Error('JPEG truncado');
    size = Math.min(blob.size, Math.max(need + 4096, buf.length * 2));
    buf = new Uint8Array(await blob.slice(0, size).arrayBuffer());
  };
  for (let guard = 0; guard < 500; guard++) {
    await ensure(pos + 4);
    if (buf[pos] !== 0xFF) throw new Error('Marcador JPEG inválido');
    const m = buf[pos + 1];
    if (m === 0xFF) { pos++; continue; }                     // bytes de preenchimento
    if (m === 0xDA || m === 0xD9) return { buf, segs, restStart: pos };
    if ((m >= 0xD0 && m <= 0xD7) || m === 0x01) { pos += 2; continue; }
    const len = (buf[pos + 2] << 8) | buf[pos + 3];
    const end = pos + 2 + len;
    await ensure(end);
    const isExif = m === 0xE1 && buf[pos + 4] === 0x45 && buf[pos + 5] === 0x78 &&
      buf[pos + 6] === 0x69 && buf[pos + 7] === 0x66 && buf[pos + 8] === 0 && buf[pos + 9] === 0;
    segs.push({ start: pos, end, isExif });
    pos = end;
  }
  throw new Error('Cabeçalho JPEG longo demais');
}

// EXIF atual de um JPEG (objeto do piexif) lendo só o cabeçalho.
async function readExifObjFast(blob) {
  const { buf, segs } = await _readJpegHeader(blob);
  const seg = segs.find(sg => sg.isExif);
  if (!seg) return null;
  try { return piexif.load(_u8ToBin(buf.subarray(seg.start + 4, seg.end))); } catch (_) { return null; }
}

// Grava no JPEG `blob` o EXIF devolvido por makeExifObj(exifAtualOuNull).
async function spliceExifIntoJpeg(blob, makeExifObj) {
  const { buf, segs, restStart } = await _readJpegHeader(blob);
  const exifSeg = segs.find(sg => sg.isExif);
  let base = null;
  if (exifSeg) {
    try { base = piexif.load(_u8ToBin(buf.subarray(exifSeg.start + 4, exifSeg.end))); } catch (_) { base = null; }
  }
  const obj = makeExifObj(base);
  let dump = piexif.dump(obj);
  if (dump.length + 2 > 0xFFFF) {           // segmento APP1 tem limite de 64 KB
    obj.thumbnail = null; obj['1st'] = {};
    dump = piexif.dump(obj);
    if (dump.length + 2 > 0xFFFF) throw new Error('EXIF grande demais');
  }
  const app1 = new Uint8Array(dump.length + 4);
  app1[0] = 0xFF; app1[1] = 0xE1;
  app1[2] = ((dump.length + 2) >> 8) & 0xFF; app1[3] = (dump.length + 2) & 0xFF;
  for (let i = 0; i < dump.length; i++) app1[4 + i] = dump.charCodeAt(i) & 0xFF;

  // Mesma regra do piexif.insert: substitui o primeiro APP1/Exif no lugar,
  // descarta APP1/Exif repetidos e, sem nenhum, insere logo após o SOI.
  const parts = [buf.slice(0, 2)];
  let inserted = false;
  if (!exifSeg) { parts.push(app1); inserted = true; }
  segs.forEach(sg => {
    if (sg.isExif) { if (!inserted) { parts.push(app1); inserted = true; } return; }
    parts.push(buf.slice(sg.start, sg.end));
  });
  // O restante da imagem é lido para a memória AGORA, antes de qualquer
  // gravação: (1) se o arquivo original sumiu ou mudou no disco, o erro
  // aparece aqui, com mensagem clara, e não no meio da gravação; (2) dá
  // para salvar na mesma pasta de onde as fotos foram carregadas sem ler
  // um arquivo que está sendo substituído.
  parts.push(new Uint8Array(await blob.slice(restStart).arrayBuffer()));
  return new Blob(parts, { type: 'image/jpeg' });
}

async function buildJpegWithExif(photo) {
  if (_isJpegFile(photo)) {
    try {
      return await spliceExifIntoJpeg(photo.file, base => _buildExifObject(photo, base));
    } catch (err) {
      if (_isSourceGoneError(err)) throw err;
      console.warn('Gravação rápida de EXIF falhou, tentando o método completo:', photo.name, err);
      try {
        const bin = await _fileToBinaryString(photo.file);
        let base = null;
        try { base = piexif.load(bin); } catch (_) { base = null; }
        const withExif = piexif.insert(piexif.dump(_buildExifObject(photo, base)), bin);
        return _binaryStringToBlob(withExif, 'image/jpeg');
      } catch (err2) {
        console.warn('Injeção direta de EXIF falhou, usando canvas:', photo.name, err2);
      }
    }
  }
  return _rebuildViaCanvas(photo);
}

// Quantas fotos montar ao mesmo tempo na exportação. Com a gravação
// rápida cada foto é leve (só o cabeçalho é lido), então 6 é seguro.
const EXPORT_CONCURRENCY = 6;

// O navegador guarda só uma referência ao arquivo escolhido: se ele for
// movido, renomeado, apagado ou alterado no disco depois de carregado (ou
// estiver só na nuvem, ex. OneDrive "sob demanda"), a leitura falha com
// NotFoundError / NotReadableError.
function _isSourceGoneError(err) {
  return !!err && (err.name === 'NotFoundError' || err.name === 'NotReadableError');
}

async function _buildExportBlob(photo) {
  try {
    return await buildJpegWithExif(photo);
  } catch (buildErr) {
    if (_isSourceGoneError(buildErr)) { buildErr.sourceGone = true; throw buildErr; }
    console.warn('buildJpegWithExif falhou em', photo.name, buildErr);
    // Rede de segurança: exporta o original em vez de sumir com a foto.
    return photo.file instanceof File ? photo.file : await fetch(photo.url).then(r => r.blob());
  }
}

function _exportErrorsToast(total, errors, gone) {
  if (gone) {
    showToast(`⚠ ${gone} foto(s) não puderam ser lidas: os arquivos originais foram movidos, renomeados ou alterados depois de carregados. Carregue essas fotos de novo e exporte outra vez.`);
  } else if (errors) {
    showToast(`✓ ${total - errors} fotos salvas (${errors} com erro)`);
  }
}

window.exportAllSmart = async function() {
  if (!photos.length) { showToast('Nenhuma foto para exportar'); return; }

  // File System Access API primeiro (salva direto na pasta, sem SmartScreen)
  if (window.showDirectoryPicker) {
    let dirHandle;
    try {
      dirHandle = await window.showDirectoryPicker({
        mode: 'readwrite',
        startIn: 'downloads',
        id: 'fotos-export'
      });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // cancelado pela pessoa
      dirHandle = null;                          // sem permissão -> cai no ZIP
    }

    if (dirHandle) {
      const overlay = document.getElementById('exportOverlay');
      const sub     = document.getElementById('exportOverlaySub');
      const fill    = document.getElementById('exportProgressFill');
      overlay.classList.add('show');
      fill.style.width = '0%';

      try {
        const folder = await dirHandle.getDirectoryHandle('fotos renomeadas', { create: true });
        const used = new Set();
        let errors = 0, gone = 0;
        // Nomes definidos antes, na ordem da lista, para o paralelismo não
        // mudar qual foto recebe o sufixo " (2)".
        const names = photos.map(p => makeUniqueName(ensureJpgExtension(p.name), used));
        sub.textContent = `Salvando 0 / ${photos.length}…`;

        await runWithConcurrency(photos, EXPORT_CONCURRENCY, async (photo, i) => {
          let blob;
          try {
            blob = await _buildExportBlob(photo);
          } catch (e2) {
            errors++;
            if (e2 && e2.sourceGone) gone++;
            console.error('Não foi possível ler o arquivo original de', photo.name, e2);
            return;
          }
          try {
            const fileHandle = await folder.getFileHandle(names[i], { create: true });
            const writable   = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
          } catch (writeErr) {
            errors++;
            console.error('Não foi possível salvar', photo.name, writeErr);
          }
        }, (done, total) => {
          sub.textContent = `Salvando ${done} / ${total}`;
          fill.style.width = (done / total * 100) + '%';
        });

        fill.style.width = '100%';
        setTimeout(() => {
          overlay.classList.remove('show');
          fill.style.width = '0%';
          if (errors) _exportErrorsToast(photos.length, errors, gone);
          else showToast(`✓ <span class="accent">${photos.length} fotos</span> salvas na pasta!`);
        }, 300);
        return;
      } catch (e) {
        // A pasta ficou indisponível no meio do caminho: fecha o overlay
        // antes de cair no ZIP, senão ele ficava travado na tela.
        overlay.classList.remove('show');
        fill.style.width = '0%';
        console.error('Exportação para pasta falhou, usando ZIP:', e);
      }
    }
  }
  // Alternativa: ZIP
  exportAll();
};

// Mostra/esconde o botão "BAIXAR SELECIONADAS" e mantém a contagem em dia.
function _updateSelectedPhotosBar() {
  const btn = document.getElementById('exportSelectedBtn');
  const countEl = document.getElementById('selectedPhotosCount');
  if (!btn || !countEl) return;
  const count = selectedPhotoIds.size;
  countEl.textContent = count;
  btn.style.display = count > 0 ? '' : 'none';
}

// ─── ZIP "STORE" PRÓPRIO ───────────────────────────────────────────────────
// O JSZip copiava todas as fotos para a memória e calculava o CRC32 byte a
// byte -- com 30 fotos (~400 MB) isso dominava o tempo da exportação.
// Fotos JPEG não se beneficiam de compressão, então o ZIP aqui é montado
// como um Blob que só *referencia* os arquivos (sem copiá-los) entre os
// cabeçalhos; o único trabalho é o CRC32, feito com tabela "slicing-by-8".
const _CRC_T = (() => {
  const t = new Uint32Array(256 * 8);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  for (let n = 0; n < 256; n++) {
    let c = t[n];
    for (let k = 1; k < 8; k++) { c = t[c & 0xFF] ^ (c >>> 8); t[k * 256 + n] = c >>> 0; }
  }
  return t;
})();

function _crc32Update(crc, u8) {
  const T = _CRC_T;
  let c = ~crc >>> 0, i = 0;
  const n8 = u8.length - (u8.length % 8);
  for (; i < n8; i += 8) {
    const a = (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24)) ^ c;
    const b = u8[i + 4] | (u8[i + 5] << 8) | (u8[i + 6] << 16) | (u8[i + 7] << 24);
    c = T[1792 + (a & 0xFF)] ^ T[1536 + ((a >>> 8) & 0xFF)] ^ T[1280 + ((a >>> 16) & 0xFF)] ^ T[1024 + (a >>> 24)] ^
        T[768 + (b & 0xFF)] ^ T[512 + ((b >>> 8) & 0xFF)] ^ T[256 + ((b >>> 16) & 0xFF)] ^ T[b >>> 24];
  }
  for (; i < u8.length; i++) c = T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return ~c >>> 0;
}

async function _crc32Blob(blob) {
  const CHUNK = 8 * 1024 * 1024;
  let crc = 0;
  for (let off = 0; off < blob.size; off += CHUNK) {
    crc = _crc32Update(crc, new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer()));
  }
  return crc;
}

// entries: [{ name, blob, crc }] -> Blob do arquivo .zip (método STORE, nomes UTF-8)
function _buildStoreZip(entries) {
  const enc = new TextEncoder();
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const parts = [], central = [];
  let offset = 0;
  entries.forEach(e => {
    const name = enc.encode(e.name);
    const size = e.blob.size;
    if (size >= 0xFFFFFFFF || offset >= 0xFFFFFFFF) throw new Error('ZIP maior que 4 GB');
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 10, true); lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
    lh.setUint32(14, e.crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
    lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, e.blob);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 10, true);
    ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true); ch.setUint32(16, e.crc, true); ch.setUint32(20, size, true);
    ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + size;
  });
  const cdSize = central.reduce((n, b) => n + b.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

// Núcleo compartilhado por "exportar tudo" e "baixar selecionadas" -- as
// duas funções eram cópias quase idênticas, e correções feitas em uma
// nunca chegavam à outra.
async function _exportPhotosAsZip(list, folderName, zipName) {
  const overlay = document.getElementById('exportOverlay');
  const sub     = document.getElementById('exportOverlaySub');
  const fill    = document.getElementById('exportProgressFill');

  overlay.classList.add('show');
  fill.style.width = '0%';

  try {
    const used   = new Set();
    let errors   = 0;
    let gone     = 0;
    const names  = list.map(p => makeUniqueName(ensureJpgExtension(p.name), used));
    const entries = new Array(list.length);
    sub.textContent = `Processando 0 / ${list.length}…`;
    await runWithConcurrency(list, EXPORT_CONCURRENCY, async (photo, i) => {
      try {
        const blob = await _buildExportBlob(photo);
        entries[i] = { name: `${folderName}/${names[i]}`, blob, crc: await _crc32Blob(blob) };
      } catch (e2) {
        errors++;
        if (e2 && (e2.sourceGone || _isSourceGoneError(e2))) gone++;
        console.error('Não foi possível exportar', photo.name, e2);
      }
    }, (done, total) => {
      sub.textContent = `Processando ${done} / ${total}`;
      fill.style.width = ((done / total) * 95) + '%';
    });

    sub.textContent = 'Gerando ZIP…';
    const zipBlob = _buildStoreZip(entries.filter(Boolean));

    fill.style.width = '100%';
    setTimeout(() => {
      overlay.classList.remove('show');
      fill.style.width = '0%';
      triggerDownload(zipBlob, zipName);
      if (gone) _exportErrorsToast(list.length, errors, gone);
      else showToast(errors > 0
        ? `Baixadas ${list.length - errors} fotos (${errors} com erro)`
        : `Baixadas <span class="accent">${list.length} fotos</span> em ${escapeHtml(zipName)}`);
    }, 300);
  } catch (e) {
    console.error(e);
    showToast('Erro na exportação: ' + e.message);
  } finally {
    // Sem este finally, qualquer erro inesperado deixava o overlay preto
    // cobrindo o app até recarregar a página.
    setTimeout(() => {
      overlay.classList.remove('show');
      fill.style.width = '0%';
    }, 400);
  }
}

async function _exportSinglePhoto(photo) {
  const overlay = document.getElementById('exportOverlay');
  const sub = document.getElementById('exportOverlaySub');
  const fill = document.getElementById('exportProgressFill');
  overlay.classList.add('show');
  sub.textContent = `Processando ${photo.name}…`;
  fill.style.width = '40%';
  try {
    const blob = await buildJpegWithExif(photo);
    fill.style.width = '100%';
    triggerDownload(blob, ensureJpgExtension(photo.name));
    showToast(`Exportada <span class="accent">${escapeHtml(ensureJpgExtension(photo.name))}</span> com EXIF`);
  } catch (e) {
    console.error(e);
    showToast('Erro na exportação: ' + e.message);
  } finally {
    setTimeout(() => {
      overlay.classList.remove('show');
      fill.style.width = '0%';
    }, 300);
  }
}

window.exportSelectedPhotos = async function() {
  const selected = photos.filter(p => selectedPhotoIds.has(p.id));
  if (!selected.length) { showToast('Marque ao menos uma foto para baixar'); return; }
  if (selected.length === 1) return _exportSinglePhoto(selected[0]);
  return _exportPhotosAsZip(selected, 'fotos selecionadas', 'fotos selecionadas.zip');
};

window.exportAll = async function() {
  if (!photos.length) return;
  if (photos.length === 1) return _exportSinglePhoto(photos[0]);
  return _exportPhotosAsZip(photos, 'fotos renomeadas', 'fotos renomeadas.zip');
};
