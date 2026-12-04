// ==========================================================================
// 11-photo-fixes.js
// Low-MP upscale, >25MB compression, duplicate-GPS spread, issues alert.
//
// Loaded as a classic script (not a module) so all files share one global
// scope, exactly like the original single-file build. Load order matters --
// see the <script> tags at the bottom of index.html.
// ==========================================================================

// Limites do padrão de inspeção. Declarados no topo do arquivo porque
// funções deste e de outros módulos (04-photos.js) os usam.
// Fotos ACIMA de 25MB são marcadas e compactadas. O alvo da compactação
// fica um pouco abaixo (24,5MB) para sobrar folga -- o Explorer/Drive
// arredondam o tamanho exibido e uma foto de 25,0MB "exatos" aparecia como
// 25MB+ em alguns lugares.
const MAX_PHOTO_BYTES      = 25 * 1024 * 1024;   // 25MB -- limite (acima disso = compactar)
const COMPRESS_TARGET_BYTES = 24.5 * 1024 * 1024; // alvo da compactação
function isOverSizePhoto(p) { return !!(p && p.file && p.file.size > MAX_PHOTO_BYTES); }
const MIN_PHOTO_MP    = 12;

// ─── MOTOR DE PROCESSAMENTO DE IMAGEM ─────────────────────────────────────
// Redimensionar e compactar fotos de 12-48 MP é pesado. Antes tudo rodava
// na tela principal, uma foto por vez (a interface travava e cada foto
// esperava a anterior). Agora o trabalho vai para Web Workers com
// OffscreenCanvas -- várias fotos em paralelo, sem travar a página. Nos
// navegadores sem OffscreenCanvas, o mesmo algoritmo roda na tela
// principal (mesmo resultado, só sem o paralelismo).
//
// _imgJob é escrito uma vez só e reaproveitado nos dois lugares: no worker
// ele é serializado com .toString(); na tela principal é chamado direto.
async function _imgJob(file, job, env) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (_) { bmp = await createImageBitmap(file); }
  const srcW = bmp.width, srcH = bmp.height;

  const render = (w, h, q) => {
    const c = env.canvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    return env.encode(c, q);
  };

  try {
    if (job.type === 'upscale') {
      const scale = Math.min(job.targetW / srcW, job.targetH / srcH);
      const tw = Math.round(srcW * scale), th = Math.round(srcH * scale);
      // Ampliação em etapas de 2x (melhor qualidade que um salto só).
      let src = bmp, cw = srcW, ch = srcH;
      const steps = Math.ceil(Math.log2(Math.max(tw / srcW, th / srcH)));
      for (let s = 0; s < steps - 1; s++) {
        cw = Math.min(cw * 2, tw); ch = Math.min(ch * 2, th);
        const tmp = env.canvas(cw, ch);
        const tctx = tmp.getContext('2d');
        tctx.imageSmoothingQuality = 'high';
        tctx.drawImage(src, 0, 0, cw, ch);
        src = tmp;
      }
      const c = env.canvas(tw, th);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, tw, th);
      return { blob: await env.encode(c, job.quality), w: tw, h: th };
    }

    if (job.type === 'compress') {
      const target = job.target;
      // 1) Qualidade máxima que cabe no limite, mantendo o tamanho.
      //    Tenta 0,92 (resolve a maioria) e depois busca binária entre
      //    0,45 e 0,92 -- ~4 codificações no lugar de até 7 em sequência.
      let best = null;          // menor blob encontrado (caso nada caiba)
      let fit = null;           // melhor qualidade que coube
      const tryQ = async q => {
        const b = await render(srcW, srcH, q);
        if (!best || b.size < best.blob.size) best = { blob: b, w: srcW, h: srcH };
        return b;
      };
      const first = await tryQ(0.92);
      if (first.size <= target) return { blob: first, w: srcW, h: srcH };
      let lo = 0.45, hi = 0.92;
      const atLo = await tryQ(lo);
      if (atLo.size <= target) {
        fit = { blob: atLo, w: srcW, h: srcH };
        for (let i = 0; i < 4; i++) {
          const mid = (lo + hi) / 2;
          const b = await tryQ(mid);
          if (b.size <= target) { fit = { blob: b, w: srcW, h: srcH }; lo = mid; } else { hi = mid; }
        }
        return fit;
      }
      // 2) Nem a 45% coube: reduz as dimensões (nunca abaixo de minMp),
      //    a 85% de qualidade, procurando a maior escala que cabe.
      const minScale = Math.min(1, Math.sqrt((job.minMp * 1e6) / (srcW * srcH)));
      let sLo = minScale, sHi = 1;
      const tryS = async sc => {
        const w = Math.round(srcW * sc), h = Math.round(srcH * sc);
        const b = await render(w, h, 0.85);
        if (!best || b.size < best.blob.size) best = { blob: b, w, h };
        return { blob: b, w, h };
      };
      const atMin = await tryS(sLo);
      if (atMin.blob.size > target) return best;   // nem no piso de MP coube: devolve o menor
      fit = atMin;
      for (let i = 0; i < 4; i++) {
        const mid = (sLo + sHi) / 2;
        const r = await tryS(mid);
        if (r.blob.size <= target) { fit = r; sLo = mid; } else { sHi = mid; }
      }
      return fit;
    }
    throw new Error('Tarefa desconhecida: ' + job.type);
  } finally {
    if (bmp.close) bmp.close();
  }
}

const _IMG_WORKER_SUPPORTED = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' &&
  typeof OffscreenCanvas.prototype.convertToBlob === 'function';
// Duas fotos ao mesmo tempo: uma foto de 48 MP ocupa ~200 MB decodificada,
// então mais do que isso arrisca estourar a memória da aba.
const IMG_JOB_CONCURRENCY = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));

let _imgWorkerUrl = null;
function _imgWorkerSource() {
  return `${_imgJob.toString()}
const env = {
  canvas: (w, h) => new OffscreenCanvas(w, h),
  encode: (c, q) => c.convertToBlob({ type: 'image/jpeg', quality: q })
};
self.onmessage = async e => {
  const { id, file, job } = e.data;
  try { const r = await _imgJob(file, job, env); self.postMessage({ id, ok: true, r }); }
  catch (err) { self.postMessage({ id, ok: false, error: String(err && err.message || err) }); }
};`;
}

const _mainEnv = {
  canvas: (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; },
  encode: (c, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('toBlob falhou')), 'image/jpeg', q))
};

// Roda uma tarefa num worker novo (encerrado no fim, liberando a memória).
function runImageJob(file, job) {
  if (!_IMG_WORKER_SUPPORTED) return _imgJob(file, job, _mainEnv);
  if (!_imgWorkerUrl) _imgWorkerUrl = URL.createObjectURL(new Blob([_imgWorkerSource()], { type: 'text/javascript' }));
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(_imgWorkerUrl); } catch (err) { resolve(_imgJob(file, job, _mainEnv)); return; }
    w.onmessage = e => {
      w.terminate();
      if (e.data.ok) resolve(e.data.r);
      else {
        // Worker falhou (ex.: formato que o OffscreenCanvas não decodifica):
        // tenta de novo na tela principal antes de desistir.
        console.warn('Worker de imagem falhou, tentando na tela principal:', e.data.error);
        _imgJob(file, job, _mainEnv).then(resolve, reject);
      }
    };
    w.onerror = ev => {
      w.terminate();
      console.warn('Worker de imagem com erro, tentando na tela principal:', ev.message);
      _imgJob(file, job, _mainEnv).then(resolve, reject);
    };
    w.postMessage({ id: 1, file, job });
  });
}

// Troca o arquivo de uma foto pelo resultado processado e atualiza a UI.
async function _applyProcessedPhoto(photo, blob, w, h) {
  URL.revokeObjectURL(photo.url);
  photo.url        = URL.createObjectURL(blob);
  photo.file       = new File([blob], photo.name, { type: 'image/jpeg' });
  photo.megapixels = (w * h) / 1_000_000;
  photo.imgWidth   = w;
  photo.imgHeight  = h;
  // Limpa as dimensões antigas do EXIF em memória: buildThumbForPhoto
  // prioriza esses campos e reaplicaria o tamanho antigo por cima.
  if (photo.exif) {
    delete photo.exif.ExifImageWidth;
    delete photo.exif.ExifImageHeight;
    delete photo.exif.PixelXDimension;
    delete photo.exif.PixelYDimension;
    delete photo.exif.ImageWidth;
    delete photo.exif.ImageHeight;
  }
  await buildThumbForPhoto(photo);
  const m = markers[photo.id];
  if (m) m.setPopupContent(buildPhotoPopupHtml(photo));
  if (activeId === photo.id) showDetail(photo);
}

window.upscaleLowMpPhotos = async function() {
  const TARGET_W = 8064;
  const TARGET_H = 4536;
  const lowPhotos = photos.filter(p => p.megapixels != null && p.megapixels < 12);
  if (!lowPhotos.length) return;

  const btn      = document.getElementById('mpUpscaleBtn');
  const progress = document.getElementById('mpUpscaleProgress');
  const bar      = document.getElementById('mpUpscaleBar');
  const label    = document.getElementById('mpUpscaleLabel');

  btn.disabled = true;
  progress.style.display = 'block';
  bar.style.width = '0%';
  label.textContent = `0 / ${lowPhotos.length}`;

  await runWithConcurrency(lowPhotos, IMG_JOB_CONCURRENCY, async photo => {
    pushUndo(photo); // redimensionar é destrutivo
    const original = photo.file;
    const r = await runImageJob(original, { type: 'upscale', targetW: TARGET_W, targetH: TARGET_H, quality: 0.95 });
    const blob = await _carryOverExif(original, r.blob, r.w, r.h);
    await _applyProcessedPhoto(photo, blob, r.w, r.h);
  }, (done, total) => {
    bar.style.width = (done / total * 100) + '%';
    label.textContent = `${done} / ${total}`;
  });

  bar.style.width = '100%';
  label.textContent = `✓ ${lowPhotos.length} foto(s) redimensionada(s)`;
  btn.disabled = false;

  // Atualiza o aviso combinado (ou fecha, se era o último problema).
  setTimeout(() => {
    progress.style.display = 'none';
    checkPhotoIssues();
  }, 900);
};

// Copia os metadados EXIF do arquivo original para o JPEG gerado no
// canvas (que sai "limpo", sem EXIF). A imagem já sai com a orientação
// aplicada, então Orientation vira 1 e as dimensões são atualizadas.
// Usa a gravação rápida (06-export.js): só os cabeçalhos são lidos.
async function _carryOverExif(originalFile, newBlob, w, h) {
  if (typeof piexif === 'undefined') return newBlob;
  try {
    const exifObj = await readExifObjFast(originalFile);
    if (!exifObj) return newBlob;
    // A miniatura embutida do original já não confere com a imagem nova.
    exifObj.thumbnail = null;
    exifObj['1st'] = {};
    if (exifObj['0th']) {
      exifObj['0th'][piexif.ImageIFD.Orientation] = 1;
      delete exifObj['0th'][piexif.ImageIFD.ImageWidth];
      delete exifObj['0th'][piexif.ImageIFD.ImageLength];
    }
    if (exifObj['Exif']) {
      exifObj['Exif'][piexif.ExifIFD.PixelXDimension] = w;
      exifObj['Exif'][piexif.ExifIFD.PixelYDimension] = h;
    }
    return await spliceExifIntoJpeg(newBlob, () => exifObj);
  } catch (err) {
    console.warn('Não foi possível copiar o EXIF para a foto processada:', err);
    return newBlob;
  }
}

// Reduz fotos ACIMA de MAX_PHOTO_BYTES (25MB) para caber no limite sem
// distorcer (proporção sempre mantida) e sem nunca ficar abaixo de
// MIN_PHOTO_MP (12MP). Primeiro reduz só a qualidade -- quase sempre
// basta -- e só reduz as dimensões se for preciso, parando no piso de 12MP.
window.compressOverSizePhotos = async function() {
  const overPhotos = photos.filter(isOverSizePhoto);
  if (!overPhotos.length) return;

  const btn      = document.getElementById('sizeCompressBtn');
  const progress = document.getElementById('sizeCompressProgress');
  const bar      = document.getElementById('sizeCompressBar');
  const label    = document.getElementById('sizeCompressLabel');

  btn.disabled = true;
  progress.style.display = 'block';
  bar.style.width = '0%';
  label.textContent = `0 / ${overPhotos.length}`;

  await runWithConcurrency(overPhotos, IMG_JOB_CONCURRENCY, async photo => {
    pushUndo(photo);
    const original = photo.file;
    const r = await runImageJob(original, { type: 'compress', target: COMPRESS_TARGET_BYTES, minMp: MIN_PHOTO_MP });
    if (!r || !r.blob) return;
    // Mantém os metadados originais (câmera, data, GPS...) na foto nova.
    const blob = await _carryOverExif(original, r.blob, r.w, r.h);
    await _applyProcessedPhoto(photo, blob, r.w, r.h);
  }, (done, total) => {
    bar.style.width = (done / total * 100) + '%';
    label.textContent = `${done} / ${total}`;
  });

  bar.style.width = '100%';
  label.textContent = `✓ ${overPhotos.length} foto(s) compactada(s)`;
  btn.disabled = false;

  setTimeout(() => {
    progress.style.display = 'none';
    checkPhotoIssues();
  }, 900);
};

// ─── RANDOMIZE DUPLICATE GPS ──────────────────────────────────────────────────
// Wire slider immediately (script runs after DOM is built)
(function wireDupSlider() {
  const slider = document.getElementById('dupGpsSlider');
  const valEl  = document.getElementById('dupGpsSliderVal');
  if (slider && valEl) {
    slider.addEventListener('input', () => { valEl.textContent = slider.value + 'm'; });
  } else {
    setTimeout(wireDupSlider, 200);
  }
})();

window.closeDupGpsPopup = function() {
  document.getElementById('dupGpsPopup').classList.remove('show');
};

window.randomizeDupGps = function() {
  const meters = parseInt(document.getElementById('dupGpsSlider').value) || 5;

  // Find all groups of duplicate coords
  const withGps = photos.filter(p => p.lat != null && p.lng != null);
  const groups  = {};
  for (const p of withGps) {
    const key = `${p.lat.toFixed(7)},${p.lng.toFixed(7)}`;
    if (!groups[key]) groups[key] = [];
    groups[key].push(p);
  }

  // 1 degree lat ≈ 111,320m; 1 degree lng ≈ 111,320 * cos(lat)
  let changed = 0;
  for (const ids of Object.values(groups)) {
    if (ids.length < 2) continue;
    // Keep first photo in place, randomize the rest
    for (let i = 1; i < ids.length; i++) {
      const photo = ids[i];
      pushUndo(photo);
      const angle   = Math.random() * 2 * Math.PI;
      const dist    = (Math.random() * 0.5 + 0.5) * meters; // between 50%-100% of max
      const dLat    = (dist * Math.cos(angle)) / 111320;
      const dLng    = (dist * Math.sin(angle)) / (111320 * Math.cos(photo.lat * Math.PI / 180));
      photo.lat += dLat;
      photo.lng += dLng;
      if (!photo.exif) photo.exif = {};
      photo.exif.latitude  = photo.lat;
      photo.exif.longitude = photo.lng;
      // Update marker
      const m = markers[photo.id];
      if (m) {
        m.setLatLng([photo.lat, photo.lng]);
        m.setPopupContent(buildPhotoPopupHtml(photo));
      }
      // Update sidebar coords
      const item = document.querySelector(`.photo-item[data-id="${photo.id}"]`);
      if (item) {
        const coordEl = item.querySelector('.photo-coords');
        if (coordEl) coordEl.textContent = `${photo.lat.toFixed(5)}, ${photo.lng.toFixed(5)}`;
        const badge = item.querySelector('.photo-badge');
        if (badge) { badge.classList.remove('dup-gps'); badge.classList.add('gps'); }
      }
      changed++;
    }
  }

  closeDupGpsPopup();
  // As chaves antigas apontam para coordenadas que já não existem; mantê-las
  // impedia que uma duplicata futura no mesmo ponto fosse anunciada.
  _knownDupKeys.clear();
  checkDuplicateGps();
  updateStats();
  showToast(`⇄ <span class="accent">${changed}</span> foto${changed === 1 ? '' : 's'} dispersada${changed === 1 ? '' : 's'} até ${meters}m`);
  const active = activeId != null ? photos.find(p => p.id === activeId) : null;
  if (active) showDetail(active);
};

// ─── ALERTA DE PROBLEMAS (sem GPS / abaixo de 12MP / acima de 25MB) ─────────
function checkPhotoIssues() {
  const noGps    = photos.filter(p => p.lat == null);
  const lowMp    = photos.filter(p => p.megapixels != null && p.megapixels < MIN_PHOTO_MP);
  const overSize = photos.filter(isOverSizePhoto);

  const overlay  = document.getElementById('issuesAlertOverlay');
  const list     = document.getElementById('issuesAlertList');
  const upBtn    = document.getElementById('mpUpscaleBtn');
  const compBtn  = document.getElementById('sizeCompressBtn');
  if (!overlay || !list) return;

  if (!noGps.length && !lowMp.length && !overSize.length) {
    // Everything resolved (or nothing to report) — make sure it's closed.
    overlay.classList.remove('show');
    return;
  }

  const rows = [];
  if (noGps.length)    rows.push(`<div class="issues-alert-row"><span class="issues-alert-row-count">${noGps.length}</span><span class="issues-alert-row-label">foto${noGps.length > 1 ? 's' : ''} sem GPS</span></div>`);
  if (lowMp.length)    rows.push(`<div class="issues-alert-row"><span class="issues-alert-row-count">${lowMp.length}</span><span class="issues-alert-row-label">foto${lowMp.length > 1 ? 's' : ''} abaixo de 12mp</span></div>`);
  if (overSize.length) rows.push(`<div class="issues-alert-row"><span class="issues-alert-row-count">${overSize.length}</span><span class="issues-alert-row-label">foto${overSize.length > 1 ? 's' : ''} acima de 25mb</span></div>`);
  list.innerHTML = rows.join('');

  if (upBtn)   upBtn.style.display   = lowMp.length    ? '' : 'none';
  if (compBtn) compBtn.style.display = overSize.length ? '' : 'none';

  overlay.classList.add('show');
}

window.closeIssuesAlert = function(e) {
  if (e && e.target !== document.getElementById('issuesAlertOverlay') &&
      !e.target.classList.contains('issues-alert-close')) return;
  document.getElementById('issuesAlertOverlay').classList.remove('show');
};
