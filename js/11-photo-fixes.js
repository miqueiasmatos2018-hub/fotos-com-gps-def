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

  for (let i = 0; i < lowPhotos.length; i++) {
    const photo = lowPhotos[i];
    label.textContent = `${i + 1} / ${lowPhotos.length} — ${photo.name}`;
    bar.style.width = ((i / lowPhotos.length) * 100) + '%';
    pushUndo(photo); // redimensionar é destrutivo e não era registrado no desfazer

    await new Promise(resolve => {
      const img = new Image();
      img.onload = function() {
        const srcW = img.naturalWidth;
        const srcH = img.naturalHeight;

        // Scale to fit within 8064×4536 preserving aspect ratio
        const scaleW = TARGET_W / srcW;
        const scaleH = TARGET_H / srcH;
        const scale  = Math.min(scaleW, scaleH);
        const targetW = Math.round(srcW * scale);
        const targetH = Math.round(srcH * scale);

        const canvas = document.createElement('canvas');
        canvas.width  = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');

        // Use multi-step scaling for better quality when upscaling a lot
        let curW = srcW, curH = srcH;
        const steps = Math.ceil(Math.log2(Math.max(targetW / srcW, targetH / srcH)));
        let offscreen = document.createElement('canvas');
        offscreen.width = srcW; offscreen.height = srcH;
        offscreen.getContext('2d').drawImage(img, 0, 0);

        for (let s = 0; s < steps - 1; s++) {
          curW = Math.min(curW * 2, targetW);
          curH = Math.min(curH * 2, targetH);
          const tmp = document.createElement('canvas');
          tmp.width = curW; tmp.height = curH;
          tmp.getContext('2d').drawImage(offscreen, 0, 0, curW, curH);
          offscreen = tmp;
        }

        ctx.drawImage(offscreen, 0, 0, targetW, targetH);

        canvas.toBlob(blob => {
          if (!blob) { resolve(); return; }
          // Replace photo url and file
          URL.revokeObjectURL(photo.url);
          const newUrl  = URL.createObjectURL(blob);
          const newFile = new File([blob], photo.name, { type: 'image/jpeg' });
          photo.url         = newUrl;
          photo.file        = newFile;
          photo.megapixels  = (targetW * targetH) / 1_000_000;
          photo.imgWidth    = targetW;
          photo.imgHeight   = targetH;

          // buildThumbForPhoto (chamado logo abaixo) prioriza as dimensões
          // gravadas no EXIF quando existem -- sem isso, ele lia as
          // dimensões ANTIGAS ainda no EXIF em memória e sobrescrevia
          // megapixels/imgWidth/imgHeight de volta para o valor baixo, e o
          // círculo do lado da foto nunca ficava verde depois do
          // redimensionamento. Limpa os campos de dimensão do EXIF para
          // forçar a remedição a partir do arquivo já redimensionado.
          if (photo.exif) {
            delete photo.exif.ExifImageWidth;
            delete photo.exif.ExifImageHeight;
            delete photo.exif.PixelXDimension;
            delete photo.exif.PixelYDimension;
            delete photo.exif.ImageWidth;
            delete photo.exif.ImageHeight;
          }

          // Regera a miniatura a partir da imagem nova: antes o painel e o
          // marcador continuavam mostrando a miniatura da versão antiga.
          buildThumbForPhoto(photo).finally(() => {
            const m = markers[photo.id];
            if (m) m.setPopupContent(buildPhotoPopupHtml(photo));
            if (activeId === photo.id) showDetail(photo);
            resolve();
          });
        }, 'image/jpeg', 0.95);
      };
      img.onerror = resolve;
      img.src = photo.url;
    });
  }

  bar.style.width = '100%';
  label.textContent = `✓ ${lowPhotos.length} foto(s) redimensionada(s)`;
  btn.disabled = false;

  // Refresh the combined issues popup — updates counts, or auto-closes
  // if this was the last remaining issue.
  setTimeout(() => {
    progress.style.display = 'none';
    checkPhotoIssues();
  }, 900);
};

// Copia os metadados EXIF do arquivo original para o JPEG recompactado.
// canvas.toBlob gera um JPEG "limpo", sem EXIF -- antes, a foto compactada
// perdia câmera, data, GPS original etc. até a exportação (que só regrava
// alguns campos). A imagem desenhada no canvas já sai com a orientação
// aplicada, então Orientation vira 1 e as dimensões são atualizadas.
async function _carryOverExif(originalFile, newBlob, w, h) {
  if (typeof piexif === 'undefined') return newBlob;
  try {
    const toBin = blob => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error);
      fr.readAsBinaryString(blob);
    });
    const origBin = await toBin(originalFile);
    let exifObj;
    try { exifObj = piexif.load(origBin); } catch (_) { return newBlob; }
    if (!exifObj) return newBlob;
    // A miniatura embutida do original já não confere com a imagem nova.
    delete exifObj.thumbnail;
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
    const newBin = await toBin(newBlob);
    const merged = piexif.insert(piexif.dump(exifObj), newBin);
    const bytes = new Uint8Array(merged.length);
    for (let i = 0; i < merged.length; i++) bytes[i] = merged.charCodeAt(i) & 0xff;
    return new Blob([bytes], { type: 'image/jpeg' });
  } catch (err) {
    console.warn('Não foi possível copiar o EXIF para a foto compactada:', err);
    return newBlob;
  }
}

// Shrink photos ABOVE MAX_PHOTO_BYTES (25MB) down under that limit without
// visibly distorting them (aspect ratio is always preserved) and without
// ever dropping below MIN_PHOTO_MP (12MP). Tries reducing JPEG quality
// first — usually enough on its own — and only reduces dimensions if
// quality reduction alone isn't sufficient, stopping at the 12MP floor.
window.compressOverSizePhotos = async function() {
  const overPhotos = photos.filter(isOverSizePhoto);
  if (!overPhotos.length) return;

  const btn      = document.getElementById('sizeCompressBtn');
  const progress = document.getElementById('sizeCompressProgress');
  const bar      = document.getElementById('sizeCompressBar');
  const label    = document.getElementById('sizeCompressLabel');

  btn.disabled = true;
  progress.style.display = 'block';

  // Try a JPEG quality at the given (possibly downscaled) dimensions and
  // return the resulting blob.
  function renderAt(img, w, h, quality) {
    return new Promise(resolve => {
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      canvas.toBlob(blob => resolve(blob), 'image/jpeg', quality);
    });
  }

  for (let i = 0; i < overPhotos.length; i++) {
    const photo = overPhotos[i];
    label.textContent = `${i + 1} / ${overPhotos.length} — ${photo.name}`;
    bar.style.width = ((i / overPhotos.length) * 100) + '%';
    pushUndo(photo);

    await new Promise(resolve => {
      const img = new Image();
      img.onload = async () => {
        const srcW = img.naturalWidth;
        const srcH = img.naturalHeight;

        // Never shrink dimensions below what's needed to stay at/above
        // the 12MP floor.
        const minScale = Math.min(1, Math.sqrt((MIN_PHOTO_MP * 1_000_000) / (srcW * srcH)));

        let bestBlob = null;
        let bestW = srcW, bestH = srcH;

        // 1) Primeiro tenta só reduzir a qualidade, mantendo o tamanho.
        //    As qualidades vão da maior para a menor e o laço para na
        //        PRIMEIRA que couber no limite -- assim sobra a melhor
        //    qualidade possível, e não a menor imagem possível (a versão
        //    anterior continuava trocando pelo blob menor mesmo depois de
        //    já ter um que cabia).
        const qualitySteps = [0.92, 0.88, 0.82, 0.75, 0.65, 0.55, 0.45];
        for (const q of qualitySteps) {
          const blob = await renderAt(img, srcW, srcH, q);
          if (!blob) continue;
          if (blob.size <= COMPRESS_TARGET_BYTES) { bestBlob = blob; bestW = srcW; bestH = srcH; break; }
          if (!bestBlob || blob.size < bestBlob.size) { bestBlob = blob; bestW = srcW; bestH = srcH; }
        }

        // 2) If still over budget, progressively downscale (never below
        // the 12MP floor), retrying a mid-range quality at each step.
        if (!bestBlob || bestBlob.size > COMPRESS_TARGET_BYTES) {
          let scale = 0.9;
          while (scale >= minScale) {
            const w = Math.round(srcW * scale);
            const h = Math.round(srcH * scale);
            const blob = await renderAt(img, w, h, 0.85);
            if (blob && (!bestBlob || blob.size < bestBlob.size)) { bestBlob = blob; bestW = w; bestH = h; }
            if (blob && blob.size <= COMPRESS_TARGET_BYTES) break;
            if (scale <= minScale) break;
            scale = Math.max(minScale, scale - 0.1);
          }
        }

        if (!bestBlob) { resolve(); return; }

        // Mantém os metadados originais (câmera, data, GPS...) na foto nova.
        const originalFile = photo.file;
        bestBlob = await _carryOverExif(originalFile, bestBlob, bestW, bestH);

        URL.revokeObjectURL(photo.url);
        const newUrl  = URL.createObjectURL(bestBlob);
        const newFile = new File([bestBlob], photo.name, { type: 'image/jpeg' });
        photo.url        = newUrl;
        photo.file       = newFile;
        photo.megapixels = (bestW * bestH) / 1_000_000;
        photo.imgWidth   = bestW;
        photo.imgHeight  = bestH;

        // Mesmo motivo do upscaleLowMpPhotos: limpa as dimensões antigas do
        // EXIF para que buildThumbForPhoto remeça a partir do arquivo já
        // compactado, em vez de reaplicar as dimensões antigas por cima.
        if (photo.exif) {
          delete photo.exif.ExifImageWidth;
          delete photo.exif.ExifImageHeight;
          delete photo.exif.PixelXDimension;
          delete photo.exif.PixelYDimension;
          delete photo.exif.ImageWidth;
          delete photo.exif.ImageHeight;
        }

        buildThumbForPhoto(photo).finally(() => {
          const m = markers[photo.id];
          if (m) m.setPopupContent(buildPhotoPopupHtml(photo));
          if (activeId === photo.id) showDetail(photo);
          resolve();
        });
      };
      img.onerror = resolve;
      img.src = photo.url;
    });
  }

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
