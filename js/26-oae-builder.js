// ==========================================================================
// 26-oae-builder.js
// Aba Pontos: "Criar OAE" e "Exportar KML".
//
// Criar OAE: a pessoa clica no mapa onde fica o LE início e informa as
// dimensões; os outros três pontos (LD início, LE final, LD final) são
// calculados. O eixo segue a rodovia pela base local do SNV (sentido de km
// crescente: início no km menor, LE à esquerda de quem anda nesse sentido),
// ou um azimute digitado quando o ponto está fora da malha.
//
// Geometria (na projeção UTM da aba Dados):
//   LE_FINAL  = LE_INICIO + comprimento no rumo do eixo
//   LD_INICIO = LE_INICIO + largura/cos(esc) no rumo (eixo + 90° + esc)
//   LD_FINAL  = LD_INICIO + comprimento no rumo do eixo
// Assim a largura medida perpendicular ao eixo é exatamente a informada,
// e o comprimento médio dos bordos também -- os mesmos valores que a aba
// Dados calcula de volta a partir dos 4 pontos.
//
// Script clássico -- veja a ordem dos <script> em index.html.
// ==========================================================================

(function () {
  const $ = id => document.getElementById(id);
  let _oaeLayer = null;       // prévia no mapa
  let _origin = null;         // { lat, lng } do LE início
  let _snvInfo = null;        // rumo/BR/km vindos do SNV
  let _clickHandler = null;
  let _keyHandler = null;
  let _oaeCount = 0;

  function num(id, def) {
    const v = parseFloat(String($(id).value).replace(',', '.'));
    return Number.isFinite(v) ? v : def;
  }

  // Desloca um ponto `dist` metros no rumo `bearing` (graus, norte = 0).
  function offset(p, dist, bearing) {
    const b = bearing * Math.PI / 180;
    const dN = dist * Math.cos(b), dE = dist * Math.sin(b);
    return {
      lat: p.lat + dN / 110574,
      lng: p.lng + dE / (111320 * Math.cos(p.lat * Math.PI / 180))
    };
  }

  function axisBearing() {
    let b;
    if ($('oaeEixoModo').value === 'auto' && _snvInfo) b = _snvInfo.bearing;
    else b = num('oaeAzimute', 0);
    if ($('oaeInverter').checked) b += 180;
    return (b % 360 + 360) % 360;
  }

  // Os deslocamentos são feitos na mesma projeção UTM que a aba Dados usa
  // (_medidasGeoToUTM, 16-medidas.js) e convertidos de volta para lat/lng
  // por iteração de Newton. Assim, ao mandar a OAE para a aba Dados, ela
  // mostra exatamente a largura, o comprimento e a esconsidade digitados.
  function utmInverse(E, N, guess) {
    let lat = guess.lat, lng = guess.lng;
    const h = 1e-6;
    for (let i = 0; i < 8; i++) {
      const u = _medidasGeoToUTM(lat, lng);
      const fe = u.easting - E, fn = u.northing - N;
      if (Math.abs(fe) < 1e-4 && Math.abs(fn) < 1e-4) break;
      const ula = _medidasGeoToUTM(lat + h, lng), ulo = _medidasGeoToUTM(lat, lng + h);
      const a = (ula.easting - u.easting) / h, b = (ulo.easting - u.easting) / h;
      const c = (ula.northing - u.northing) / h, d = (ulo.northing - u.northing) / h;
      const det = a * d - b * c;
      if (!det) break;
      lat -= ( d * fe - b * fn) / det;
      lng -= (-c * fe + a * fn) / det;
    }
    return { lat, lng };
  }

  function move(p, dist, bearing) {
    const guess = offset(p, dist, bearing);
    if (typeof _medidasGeoToUTM !== 'function') return guess;
    const u = _medidasGeoToUTM(p.lat, p.lng);
    const b = bearing * Math.PI / 180;
    return utmInverse(u.easting + dist * Math.sin(b), u.northing + dist * Math.cos(b), guess);
  }

  function computePoints() {
    if (!_origin) return null;
    const L = Math.max(0.1, num('oaeComprimento', 40));
    const W = Math.max(0.1, num('oaeLargura', 12));
    const esc = Math.max(-75, Math.min(75, num('oaeEsconsidade', 0)));
    const ax = axisBearing();
    const leI = { ..._origin };
    const leF = move(leI, L, ax);
    const ldI = move(leI, W / Math.cos(esc * Math.PI / 180), ax + 90 + esc);
    const ldF = move(ldI, L, ax);
    return { LE_INICIO_OAE: leI, LD_INICIO_OAE: ldI, LD_FINAL_OAE: ldF, LE_FINAL_OAE: leF, ax, L, W, esc };
  }

  const LABELS = { LE_INICIO_OAE: 'LE início', LD_INICIO_OAE: 'LD início', LD_FINAL_OAE: 'LD final', LE_FINAL_OAE: 'LE final' };

  function drawPreview() {
    if (_oaeLayer) { map.removeLayer(_oaeLayer); _oaeLayer = null; }
    const pts = computePoints();
    $('oaeBtnAdd').disabled = !pts;
    if (!pts) return;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#C6F24E';
    const order = ['LE_INICIO_OAE', 'LD_INICIO_OAE', 'LD_FINAL_OAE', 'LE_FINAL_OAE'];
    _oaeLayer = L.layerGroup().addTo(map);
    L.polygon(order.map(k => [pts[k].lat, pts[k].lng]), {
      color: accent, weight: 2, dashArray: '6 5', fillColor: accent, fillOpacity: 0.15, interactive: false
    }).addTo(_oaeLayer);
    // Seta do eixo (sentido de km crescente), no meio da obra.
    const mI = { lat: (pts.LE_INICIO_OAE.lat + pts.LD_INICIO_OAE.lat) / 2, lng: (pts.LE_INICIO_OAE.lng + pts.LD_INICIO_OAE.lng) / 2 };
    const mF = { lat: (pts.LE_FINAL_OAE.lat + pts.LD_FINAL_OAE.lat) / 2, lng: (pts.LE_FINAL_OAE.lng + pts.LD_FINAL_OAE.lng) / 2 };
    L.polyline([[mI.lat, mI.lng], [mF.lat, mF.lng]], { color: accent, weight: 1.5, opacity: 0.8, interactive: false }).addTo(_oaeLayer);
    order.forEach(k => {
      L.circleMarker([pts[k].lat, pts[k].lng], {
        radius: k === 'LE_INICIO_OAE' ? 6 : 5, color: '#0E1013', weight: 1.5, fillColor: accent, fillOpacity: 1, interactive: false
      }).bindTooltip(LABELS[k], { permanent: true, direction: 'top', offset: [0, -6], className: 'oae-preview-label' }).addTo(_oaeLayer);
    });
    updateStatus(pts);
  }

  function updateStatus(pts) {
    const el = $('oaeStatus');
    if (!_origin) { el.textContent = 'Clique no mapa para marcar o LE início.'; return; }
    const parts = [];
    if ($('oaeEixoModo').value === 'auto') {
      if (_snvInfo) parts.push(`BR-${parseInt(_snvInfo.br, 10)}/${_snvInfo.uf} · km ${_snvInfo.km.toFixed(2).replace('.', ',')}`);
      else parts.push('Fora da malha SNV — use o azimute manual');
    }
    if (pts) parts.push(`eixo ${Math.round(pts.ax)}°`);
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
    // Não disputar o clique com os outros modos de "clicar no mapa".
    if (typeof _pontoPickingHandler !== 'undefined' && _pontoPickingHandler) window.togglePontoPicking();
    if (typeof _routePickingKey !== 'undefined' && _routePickingKey) window.toggleRoutePicking(_routePickingKey);
    if (typeof _medidasCidadePick !== 'undefined' && _medidasCidadePick && typeof _cancelMedidasCidadePicking === 'function') _cancelMedidasCidadePicking();
    if (_clickHandler) return;
    _clickHandler = e => { onMapClick(e); };
    _keyHandler = e => { if (e.key === 'Escape') window.closeOaeBuilder(); };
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

  function syncModo() {
    $('oaeAzimuteRow').hidden = $('oaeEixoModo').value !== 'manual';
  }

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
  // Usado por outros módulos (troca de aba, "Clicar no mapa") para encerrar
  // o modo sem depender da ordem de carregamento.
  window.cancelOaePicking = function () { if (_clickHandler) window.closeOaeBuilder(); };

  window.addOaePoints = function () {
    const pts = computePoints();
    if (!pts) return;
    const prefix = $('oaeNome').value.trim().replace(/\s+/g, '_');
    const group = prefix || `OAE ${++_oaeCount}`;
    const order = ['LE_INICIO_OAE', 'LD_INICIO_OAE', 'LD_FINAL_OAE', 'LE_FINAL_OAE'];
    order.forEach(k => {
      const name = prefix ? `${prefix}_${k}` : k;
      window.criarPontoCustom(pts[k].lat, pts[k].lng, name, { silent: true, label: LABELS[k], group });
    });

    // Mesmos 4 pontos na aba Dados (largura, esconsidade, SNV, cidades…).
    if ($('oaeEnviarDados').checked && typeof registerMedidasKmlDrop === 'function') {
      const fc = {
        type: 'FeatureCollection',
        features: order.map(k => ({
          type: 'Feature',
          properties: { name: prefix ? `${prefix}_${k}` : k, semAltitude: true },
          geometry: { type: 'Point', coordinates: [pts[k].lng, pts[k].lat] }
        }))
      };
      registerMedidasKmlDrop(L.geoJSON(fc));
    }

    showToast(`OAE criada — <span class="accent">${escapeHtml(group)}</span> · ${pts.L} m × ${pts.W} m`);
    // Pronto para a próxima: mantém as medidas, limpa a posição.
    if (_oaeLayer) { map.removeLayer(_oaeLayer); _oaeLayer = null; }
    _origin = null;
    $('oaeNome').value = '';
    $('oaeBtnAdd').disabled = true;
    updateStatus(null);
  };

  // ─── EXPORTAR KML ────────────────────────────────────────────────────────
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
  ['oaeComprimento', 'oaeLargura', 'oaeEsconsidade', 'oaeAzimute', 'oaeInverter', 'oaeEixoModo'].forEach(id => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('input', () => { if (id === 'oaeEixoModo') syncModo(); drawPreview(); });
    el.addEventListener('change', () => { if (id === 'oaeEixoModo') syncModo(); drawPreview(); });
  });
  if ($('oaeEixoModo')) syncModo();
})();
