// ==========================================================================
// 26-oae-builder.js
// Aba Pontos: "Criar OAE", lista de OAEs criadas (com exportação dos
// entregáveis -- 27-oae-export.js) e "Exportar KML" simples.
//
// Criar OAE: a pessoa clica no mapa onde fica o LE início e informa as
// dimensões; os outros pontos são calculados. O eixo segue a rodovia pela
// base local do SNV (sentido de km crescente: início no km menor, LE à
// esquerda de quem anda nesse sentido), ou um azimute digitado.
//
// Pontos gerados (mesma ordem/numeração do modelo 03_ENTREGAVEIS):
//   P1 LE_INICIO_OAE, P2 LD_INICIO_OAE,
//   P3 APOIO_LE1_OAE, P4 APOIO_LD1_OAE, ... (um par por apoio intermediário,
//   quando os vãos são informados),
//   Pn-1 LE_FINAL_OAE, Pn LD_FINAL_OAE.
//
// Geometria em SIRGAS 2000 / UTM (projeção exata, 27-oae-export.js), no
// fuso do LE início -- assim o DXF e o shapefile medem exatamente o
// comprimento, a largura e a esconsidade digitados:
//   apoios e final  = LE/LD início + distância acumulada dos vãos no eixo
//   LD início       = LE início + largura/cos(esc) no rumo (eixo + 90° + esc)
// ==========================================================================

(function () {
  const $ = id => document.getElementById(id);
  let _oaeLayer = null;       // prévia no mapa
  let _origin = null;         // { lat, lng } do LE início
  let _snvInfo = null;        // rumo/BR/km vindos do SNV
  let _clickHandler = null;
  let _keyHandler = null;
  let _oaeCount = 0;
  const _oaes = [];           // OAEs adicionadas: { group, baseName, points, markers }

  function num(id, def) {
    const raw = $(id) ? String($(id).value).trim().replace(',', '.') : '';
    if (raw === '') return def;
    const v = parseFloat(raw);
    return Number.isFinite(v) ? v : def;
  }

  // "2,26; 13,86 17.75" -> [2.26, 13.86, 17.75]
  function parseVaos() {
    const raw = ($('oaeVaos') && $('oaeVaos').value) || '';
    return raw.split(/[;\s]+/).map(x => parseFloat(x.replace(',', '.'))).filter(v => Number.isFinite(v) && v > 0);
  }

  // Deslocamento aproximado (só para achar o rumo de quadrícula).
  function offsetFlat(p, dist, bearing) {
    const b = bearing * Math.PI / 180;
    return {
      lat: p.lat + dist * Math.cos(b) / 110574,
      lng: p.lng + dist * Math.sin(b) / (111320 * Math.cos(p.lat * Math.PI / 180))
    };
  }

  function axisBearing() {
    let b;
    if ($('oaeEixoModo').value === 'auto' && _snvInfo) b = _snvInfo.bearing;
    else b = num('oaeAzimute', 0);
    if ($('oaeInverter').checked) b += 180;
    return (b % 360 + 360) % 360;
  }

  function computePoints() {
    if (!_origin) return null;
    const vaos = parseVaos();
    const L = vaos.length ? vaos.reduce((s, v) => s + v, 0) : Math.max(0.1, num('oaeComprimento', 40));
    const W = Math.max(0.1, num('oaeLargura', 12));
    const esc = Math.max(-75, Math.min(75, num('oaeEsconsidade', 0)));
    const ax = axisBearing();

    const zone = utmZoneFor(_origin.lng), south = _origin.lat < 0;
    const o = geoToUtm(_origin.lat, _origin.lng, zone, south);
    // Rumo do eixo na quadrícula UTM (desconta a convergência meridiana).
    const ahead = offsetFlat(_origin, 50, ax);
    const a = geoToUtm(ahead.lat, ahead.lng, zone, south);
    const g = Math.atan2(a.E - o.E, a.N - o.N);
    const ux = Math.sin(g), uy = Math.cos(g);                        // eixo
    const s = (esc * Math.PI) / 180;
    const wLen = W / Math.cos(s);
    const vx = Math.sin(g + Math.PI / 2 + s), vy = Math.cos(g + Math.PI / 2 + s); // linha de apoio
    const ld0 = { E: o.E + wLen * vx, N: o.N + wLen * vy };
    const along = W * Math.tan(s);                                   // LD início avança/recua no eixo

    const cuts = [0];
    if (vaos.length) { let acc = 0; vaos.forEach(v => { acc += v; cuts.push(acc); }); }
    else cuts.push(L);

    const hGeo0 = num('oaeHGeo', null);
    const incl = num('oaeInclinacao', 0) / 100;
    const ond = num('oaeOndGeo', null);
    const g2 = {
      PrecL: num('oaePrecL', null), PrecN: num('oaePrecN', null), PrecVt: num('oaePrecVt', null),
      PDOP: num('oaePdop', null), Sate: num('oaeSate', null), off: num('oaePrechorOff', 0.016)
    };

    const pts = [];
    const toGeo = (E, N) => utmToGeo(E, N, zone, south);
    cuts.forEach((d, i) => {
      const last = i === cuts.length - 1;
      const pairs = [
        ['LE', { E: o.E + d * ux, N: o.N + d * uy }, d],
        ['LD', { E: ld0.E + d * ux, N: ld0.N + d * uy }, d + along]
      ];
      pairs.forEach(([side, u, chain]) => {
        const codigo = i === 0 ? `${side}_INICIO_OAE` : last ? `${side}_FINAL_OAE` : `APOIO_${side}${i}_OAE`;
        const geo = toGeo(u.E, u.N);
        const H = hGeo0 == null ? null : Math.round((hGeo0 + chain * incl) * 1000) / 1000;
        pts.push({
          Codigo: codigo, side, lat: geo.lat, lng: geo.lng,
          PrecL: g2.PrecL, PrecN: g2.PrecN, PrecVt: g2.PrecVt, PDOP: g2.PDOP, Sate: g2.Sate,
          H_GEO: H, OND_GEO: ond,
          PRECHOR: H == null ? null : Math.round((H - g2.off) * 1000) / 1000,
          H_ORTO: H == null || ond == null ? null : H - ond
        });
      });
    });
    pts.forEach((p, i) => { p.Ponto = `P${i + 1}`; });
    return { pts, ax, L, W, esc, nApoios: cuts.length - 2 };
  }

  // ─── ALTITUDES PELO MAPA ──────────────────────────────────────────────────
  // H_ORTO (altitude em relação ao nível do mar) vem do modelo digital de
  // elevação Copernicus GLO-90 (serviço gratuito Open-Meteo), lido nas duas
  // cabeceiras -- os encontros ficam em aterro, mais perto da cota do
  // tabuleiro do que o meio do vão, onde o MDE costuma pegar o rio/vale.
  // OND_GEO vem da grade EGM96 embutida (28-geoide-egm96.js) e
  // H_GEO = H_ORTO + OND_GEO. Precisão de metros: serve para pré-preencher.
  let _altTimer = null, _altSeq = 0;
  function scheduleAltitudes() {
    clearTimeout(_altTimer);
    if (!$('oaeAltAuto') || !$('oaeAltAuto').checked || !_origin) return;
    _altTimer = setTimeout(fetchAltitudes, 500);
  }
  async function fetchAltitudes() {
    const r = computePoints();
    if (!r) return;
    const seq = ++_altSeq;
    const ini = r.pts.find(p => p.Codigo === 'LE_INICIO_OAE'), ldi = r.pts.find(p => p.Codigo === 'LD_INICIO_OAE');
    const fim = r.pts.find(p => p.Codigo === 'LE_FINAL_OAE'), ldf = r.pts.find(p => p.Codigo === 'LD_FINAL_OAE');
    const mid = (a, b) => ({ lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2 });
    const A = mid(ini, ldi), B = mid(fim, ldf);
    $('oaeAltStatus').textContent = 'Buscando altitudes…';
    try {
      const url = `https://api.open-meteo.com/v1/elevation?latitude=${A.lat.toFixed(6)},${B.lat.toFixed(6)}&longitude=${A.lng.toFixed(6)},${B.lng.toFixed(6)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      if (seq !== _altSeq) return;   // chegou uma resposta mais nova
      const [hA, hB] = j.elevation || [];
      if (!Number.isFinite(hA) || !Number.isFinite(hB)) throw new Error('sem dados');
      const ond = typeof geoideEgm96 === 'function' ? geoideEgm96(ini.lat, ini.lng) : null;
      const incl = r.L > 0 ? (hB - hA) / r.L * 100 : 0;
      $('oaeHGeo').value = (hA + (ond || 0)).toFixed(3);
      $('oaeInclinacao').value = incl.toFixed(2);
      if (ond != null) $('oaeOndGeo').value = ond.toFixed(3);
      $('oaeAltStatus').textContent = `Terreno: ${hA.toFixed(1)} m (início) → ${hB.toFixed(1)} m (final)` +
        (ond != null ? ` · ondulação ${ond.toFixed(2)} m` : ' · ondulação fora da grade');
      drawPreview(true);
    } catch (err) {
      console.warn('Altitude pelo mapa falhou', err);
      if (seq === _altSeq) $('oaeAltStatus').textContent = 'Não foi possível buscar a altitude agora — preencha à mão.';
    }
  }
  // Editar a altura à mão desliga o preenchimento automático (não sobrescreve).
  ['oaeHGeo', 'oaeInclinacao', 'oaeOndGeo'].forEach(id => {
    const el = $(id);
    if (el) el.addEventListener('input', e => { if (e.isTrusted && $('oaeAltAuto')) { $('oaeAltAuto').checked = false; $('oaeAltStatus').textContent = 'Altitudes digitadas à mão.'; } });
  });
  if ($('oaeAltAuto')) $('oaeAltAuto').addEventListener('change', () => { if ($('oaeAltAuto').checked) scheduleAltitudes(); });

  const LABELS = { LE_INICIO_OAE: 'LE início', LD_INICIO_OAE: 'LD início', LD_FINAL_OAE: 'LD final', LE_FINAL_OAE: 'LE final' };
  const labelOf = c => LABELS[c] || c.replace(/^APOIO_(L[ED])(\d+)_OAE$/, 'Apoio $1 $2');

  function drawPreview(fromAlt) {
    if (!fromAlt) scheduleAltitudes();
    if (_oaeLayer) { map.removeLayer(_oaeLayer); _oaeLayer = null; }
    const r = computePoints();
    $('oaeBtnAdd').disabled = !r;
    if ($('oaeVaos')) {
      const vaos = parseVaos();
      $('oaeComprimento').disabled = vaos.length > 0;
      if (vaos.length) $('oaeComprimento').value = vaos.reduce((s, v) => s + v, 0).toFixed(2);
    }
    if (!r) return;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#C6F24E';
    const le = r.pts.filter(p => p.side === 'LE'), ld = r.pts.filter(p => p.side === 'LD');
    _oaeLayer = L.layerGroup().addTo(map);
    L.polygon([...le, ...ld.slice().reverse()].map(p => [p.lat, p.lng]), {
      color: accent, weight: 2, dashArray: '6 5', fillColor: accent, fillOpacity: 0.15, interactive: false
    }).addTo(_oaeLayer);
    le.forEach((p, i) => {   // linhas de apoio (início, apoios, final)
      L.polyline([[p.lat, p.lng], [ld[i].lat, ld[i].lng]], { color: accent, weight: 1.2, opacity: 0.8, interactive: false }).addTo(_oaeLayer);
    });
    const mid = (a, b) => [(a.lat + b.lat) / 2, (a.lng + b.lng) / 2];
    L.polyline([mid(le[0], ld[0]), mid(le[le.length - 1], ld[ld.length - 1])], { color: accent, weight: 1.5, opacity: 0.8, interactive: false }).addTo(_oaeLayer);
    const many = r.pts.length > 4;
    r.pts.forEach(p => {
      const m = L.circleMarker([p.lat, p.lng], {
        radius: p.Codigo === 'LE_INICIO_OAE' ? 6 : 5, color: '#0E1013', weight: 1.5, fillColor: accent, fillOpacity: 1, interactive: false
      }).addTo(_oaeLayer);
      if (!many || LABELS[p.Codigo]) m.bindTooltip(labelOf(p.Codigo), { permanent: true, direction: 'top', offset: [0, -6], className: 'oae-preview-label' });
    });
    updateStatus(r);
  }

  function updateStatus(r) {
    const el = $('oaeStatus');
    if (!_origin) { el.textContent = 'Clique no mapa para marcar o LE início.'; return; }
    const parts = [];
    if ($('oaeEixoModo').value === 'auto') {
      if (_snvInfo) parts.push(`BR-${parseInt(_snvInfo.br, 10)}/${_snvInfo.uf} · km ${_snvInfo.km.toFixed(2).replace('.', ',')}`);
      else parts.push('Fora da malha SNV — use o azimute manual');
    }
    if (r) {
      parts.push(`eixo ${Math.round(r.ax)}°`);
      if (r.nApoios > 0) parts.push(`${r.nApoios} apoio${r.nApoios > 1 ? 's' : ''}`);
    }
    el.textContent = parts.join(' · ') + '. Clique de novo no mapa para mover.';
  }

  async function onMapClick(e) {
    _origin = { lat: e.latlng.lat, lng: e.latlng.lng };
    _snvInfo = null;
    $('oaeStatus').textContent = 'Consultando a rodovia…';
    try {
      await loadSnvBase();
      _snvInfo = snvBearingAt(_origin.lat, _origin.lng);
    } catch (err) {
      console.warn('Criar OAE: base SNV indisponível', err);
    }
    if (!_snvInfo && $('oaeEixoModo').value === 'auto') {
      $('oaeEixoModo').value = 'manual';
      syncModo();
      showToast('Ponto fora da malha do SNV: informe o azimute do eixo');
    }
    drawPreview();
  }

  function startPicking() {
    if (typeof _pontoPickingHandler !== 'undefined' && _pontoPickingHandler) window.togglePontoPicking();
    if (typeof _routePickingKey !== 'undefined' && _routePickingKey) window.toggleRoutePicking(_routePickingKey);
    if (typeof _medidasCidadePick !== 'undefined' && _medidasCidadePick && typeof _cancelMedidasCidadePicking === 'function') _cancelMedidasCidadePicking();
    if (_clickHandler) return;
    _clickHandler = e => { onMapClick(e); };
    _keyHandler = e => { if (e.key === 'Escape' && !document.querySelector('dialog.oae-export-dialog[open]')) window.closeOaeBuilder(); };
    map.on('click', _clickHandler);
    document.addEventListener('keydown', _keyHandler);
    map.getContainer().style.cursor = 'crosshair';
    const banner = $('pickingBanner');
    if (banner) { banner.textContent = 'Clique no mapa para marcar o LE início da OAE · ESC para cancelar'; banner.classList.add('show'); }
    $('btnCriarOae').classList.add('active');
  }

  function stopPicking() {
    if (_clickHandler) map.off('click', _clickHandler);
    if (_keyHandler) document.removeEventListener('keydown', _keyHandler);
    _clickHandler = _keyHandler = null;
    map.getContainer().style.cursor = '';
    const banner = $('pickingBanner');
    if (banner) banner.classList.remove('show');
    $('btnCriarOae').classList.remove('active');
  }

  function syncModo() { $('oaeAzimuteRow').hidden = $('oaeEixoModo').value !== 'manual'; }

  window.toggleOaeBuilder = function () {
    if (!$('oaeBuilder').hidden) { window.closeOaeBuilder(); return; }
    $('oaeBuilder').hidden = false;
    _origin = null;
    updateStatus(null);
    $('oaeBtnAdd').disabled = true;
    startPicking();
    $('oaeNome').focus();
  };

  window.closeOaeBuilder = function () {
    stopPicking();
    if (_oaeLayer) { map.removeLayer(_oaeLayer); _oaeLayer = null; }
    _origin = null;
    $('oaeBuilder').hidden = true;
  };
  window.cancelOaePicking = function () { if (_clickHandler) window.closeOaeBuilder(); };

  window.addOaePoints = function () {
    const r = computePoints();
    if (!r) return;
    const prefix = $('oaeNome').value.trim().replace(/\s+/g, '_');
    const group = prefix || `OAE ${++_oaeCount}`;
    const markers = r.pts.map(p => window.criarPontoCustom(p.lat, p.lng, prefix ? `${prefix}_${p.Codigo}` : p.Codigo,
      { silent: true, label: labelOf(p.Codigo), group }));
    _oaes.push({ group, baseName: (prefix || group).replace(/[^\p{L}\p{N}._-]+/gu, '_'), points: r.pts, markers });
    renderOaeList();

    // Mesmos pontos na aba Dados (largura, esconsidade, SNV, cidades…).
    if ($('oaeEnviarDados').checked && typeof registerMedidasKmlDrop === 'function') {
      const fc = {
        type: 'FeatureCollection',
        features: r.pts.map(p => ({
          type: 'Feature',
          properties: Object.assign({ name: prefix ? `${prefix}_${p.Codigo}` : p.Codigo },
            p.H_GEO == null ? { semAltitude: true } : { H_GEO: p.H_GEO }),
          geometry: { type: 'Point', coordinates: [p.lng, p.lat] }
        }))
      };
      registerMedidasKmlDrop(L.geoJSON(fc));
    }

    showToast(`OAE criada — <span class="accent">${escapeHtml(group)}</span> · ${r.L.toFixed(2)} m × ${r.W} m`);
    if (_oaeLayer) { map.removeLayer(_oaeLayer); _oaeLayer = null; }
    _origin = null;
    $('oaeNome').value = '';
    $('oaeBtnAdd').disabled = true;
    updateStatus(null);
  };

  // ─── LISTA DE OAEs + ENTREGÁVEIS ─────────────────────────────────────────
  function aliveOaes() {
    // Uma OAE some da lista quando todos os seus pontos foram removidos.
    return _oaes.filter(o => o.markers.some(m => m && map.hasLayer(m)));
  }

  function renderOaeList() {
    const list = aliveOaes();
    $('oaeList').hidden = !list.length;
    $('oaeListItems').innerHTML = list.map((o, i) => `
      <div class="oae-list-item">
        <div class="oae-list-name"><strong>${escapeHtml(o.group)}</strong><span>${o.points.length} pontos</span></div>
        <button type="button" class="btn-add-ponto" onclick="openOaeExport(${_oaes.indexOf(o)})">Exportar entregáveis</button>
      </div>`).join('');
  }
  // Pontos removidos na lista da aba atualizam esta lista também.
  document.addEventListener('click', e => {
    if (e.target.closest && e.target.closest('#pontosList')) setTimeout(renderOaeList, 0);
  });

  const EDIT_COLS = [
    ['PrecL', 0.001], ['PrecN', 0.001], ['PrecVt', 0.001], ['PRECHOR', 0.001],
    ['PDOP', 0.1], ['Sate', 1], ['H_GEO', 0.001], ['OND_GEO', 0.0001]
  ];

  window.openOaeExport = function (idx) {
    const o = _oaes[idx];
    if (!o) return;
    // Posição atual de cada ponto (pode ter sido removido da lista).
    const rows = o.points.map((p, i) => {
      const m = o.markers[i];
      const ll = m && map.hasLayer(m) ? m.getLatLng() : { lat: p.lat, lng: p.lng };
      return { ...p, lat: ll.lat, lng: ll.lng, removed: !(m && map.hasLayer(m)) };
    });
    let dlg = document.querySelector('dialog.oae-export-dialog');
    if (!dlg) { dlg = document.createElement('dialog'); dlg.className = 'oae-export-dialog'; document.body.appendChild(dlg); }
    const cell = (r, i, k, step) => `<td><input type="number" step="any" data-row="${i}" data-key="${k}" value="${r[k] == null ? '' : r[k]}" aria-label="${k} ${escapeHtml(r.Codigo)}"></td>`;
    dlg.innerHTML = `
      <form method="dialog" class="oae-export-form" novalidate>
        <div class="oae-export-head">
          <div><h2>Entregáveis — ${escapeHtml(o.group)}</h2>
          <p>Confira e substitua os valores provisórios pelos reais. H_ORTO é calculado (H_GEO − OND_GEO).</p></div>
          <button type="button" class="oae-close" data-act="close" aria-label="Fechar">✕</button>
        </div>
        <div class="oae-export-fill">
          <label>OND_GEO para todos <input type="number" step="any" data-fill="OND_GEO"></label>
          <label>Sate para todos <input type="number" step="any" data-fill="Sate"></label>
          <label>PDOP para todos <input type="number" step="any" data-fill="PDOP"></label>
        </div>
        <div class="oae-export-table-wrap">
          <table class="oae-export-table">
            <thead><tr><th>Ponto</th><th>Código</th><th>Lat / Long</th>${EDIT_COLS.map(c => `<th>${c[0]}</th>`).join('')}<th>H_ORTO</th></tr></thead>
            <tbody>${rows.map((r, i) => `
              <tr class="${r.removed ? 'is-removed' : ''}">
                <td>${r.Ponto}</td><td>${escapeHtml(r.Codigo)}</td>
                <td class="oae-ll">${r.lat.toFixed(8)}<br>${r.lng.toFixed(8)}</td>
                ${EDIT_COLS.map(([k, st]) => cell(r, i, k, st)).join('')}
                <td class="oae-orto" data-orto="${i}"></td>
              </tr>`).join('')}</tbody>
          </table>
        </div>
        <div class="oae-export-foot">
          <span>Arquivo: <b>${escapeHtml(o.baseName)}.zip</b> — cpg, csv, dbf, dxf, kml, prj, qmd, shp, shx</span>
          <button type="button" class="btn-export-single" data-act="close">Cancelar</button>
          <button type="button" class="btn-export" data-act="go">Baixar entregáveis</button>
        </div>
      </form>`;
    const read = () => rows.map((r, i) => {
      const out = { ...r };
      EDIT_COLS.forEach(([k]) => {
        const v = dlg.querySelector(`input[data-row="${i}"][data-key="${k}"]`).value.trim().replace(',', '.');
        out[k] = v === '' ? null : Number(v);
      });
      out.H_ORTO = out.H_GEO == null || out.OND_GEO == null ? null : out.H_GEO - out.OND_GEO;
      return out;
    });
    const refreshOrto = () => read().forEach((r, i) => {
      dlg.querySelector(`[data-orto="${i}"]`).textContent = r.H_ORTO == null ? '—' : r.H_ORTO.toFixed(4);
    });
    dlg.addEventListener('input', e => {
      const f = e.target.dataset && e.target.dataset.fill;
      if (f) dlg.querySelectorAll(`input[data-key="${f}"]`).forEach(inp => { inp.value = e.target.value; });
      refreshOrto();
    });
    dlg.onclick = async e => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === 'close') dlg.close();
      if (act === 'go') {
        const pts = read().filter(r => !r.removed);
        if (!pts.length) { showToast('Todos os pontos desta OAE foram removidos'); return; }
        e.target.disabled = true;
        try {
          const { zip, zone, south } = await buildOaeDeliverablesZip(o.baseName, pts);
          triggerDownload(zip, `${o.baseName}.zip`);
          showToast(`Entregáveis gerados — <span class="accent">${escapeHtml(o.baseName)}.zip</span> · UTM ${zone}${south ? 'S' : 'N'}`);
          dlg.close();
        } catch (err) {
          console.error('Falha ao gerar entregáveis', err);
          showToast('Não foi possível gerar os entregáveis');
        } finally {
          e.target.disabled = false;
        }
      }
    };
    refreshOrto();
    dlg.showModal();
  };

  // ─── EXPORTAR KML (todos os pontos da aba, simples) ──────────────────────
  function xml(s) {
    return String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
  }

  window.exportPontosKml = function () {
    const pontos = typeof window.getCustomPontos === 'function' ? window.getCustomPontos() : [];
    if (!pontos.length) { showToast('Nenhum ponto para exportar'); return; }
    const placemark = p => `    <Placemark>\n      <name>${xml(p.name)}</name>\n      <styleUrl>#ponto</styleUrl>\n      <Point><coordinates>${p.lng.toFixed(8)},${p.lat.toFixed(8)},0</coordinates></Point>\n    </Placemark>`;
    const groups = new Map();
    const loose = [];
    pontos.forEach(p => { if (p.group) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group).push(p); } else loose.push(p); });
    const body = [
      ...loose.map(placemark),
      ...[...groups].map(([g, list]) => `    <Folder>\n      <name>${xml(g)}</name>\n${list.map(placemark).join('\n')}\n    </Folder>`)
    ].join('\n');
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Pontos</name>
    <Style id="ponto"><IconStyle><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/paddle/ylw-circle.png</href></Icon></IconStyle></Style>
${body}
  </Document>
</kml>
`;
    const fileName = (groups.size === 1 && !loose.length ? [...groups.keys()][0] : 'pontos')
      .replace(/[^\p{L}\p{N} ._-]/gu, '_') + '.kml';
    triggerDownload(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }), fileName);
    showToast(`KML exportado — <span class="accent">${pontos.length} ponto${pontos.length > 1 ? 's' : ''}</span>`);
  };

  // Campos -> prévia ao vivo.
  ['oaeComprimento', 'oaeLargura', 'oaeEsconsidade', 'oaeAzimute', 'oaeInverter', 'oaeEixoModo', 'oaeVaos'].forEach(id => {
    const el = $(id);
    if (!el) return;
    const fn = () => { if (id === 'oaeEixoModo') syncModo(); drawPreview(); };
    el.addEventListener('input', fn);
    el.addEventListener('change', fn);
  });
  if ($('oaeEixoModo')) syncModo();
})();
