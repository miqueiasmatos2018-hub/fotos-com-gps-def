// ==========================================================================
// 29-identificacao.js
// Aba Identificação: cola-se um bloco do Excel (13 colunas, com ou sem
// cabeçalho); cada linha vira um ponto no mapa com o código.
//
// Do bloco são usados: Código, Identificação da OAE, Via, UF, Latitude e
// Longitude (sempre mantidos como vieram). Os demais campos vêm do site,
// e só são preenchidos quando a célula colada está vazia ("-" conta como
// vazia) -- o que já existe no bloco é mantido:
//   ul         -> trecho SNV mais próximo (base local); sem UL no SNV, a
//                 coluna "ul" da BASE_COLEP pelo código (25-snv-local.js)
//   Km         -> "Local na Via" do DNIT (localizarkm); sem resposta, o km
//                 calculado na base SNV local
//   Município  -> limites municipais oficiais do IBGE (API de malhas, por
//                 UF); sem acesso, a sede municipal mais próxima ("≈")
//   Versão SNV -> do DNIT; sem resposta, a versão da base local
//   Extensão / Largura -> botão "Medir": 1º traço = extensão, 2º = largura
// Exporta .xlsx com as colunas do bloco, na mesma ordem, + "Versão SNV".
// ==========================================================================

(function () {
  const $ = id => document.getElementById(id);
  const DEFAULT_HEADERS = ['Código', 'Identificação da OAE', 'Via', 'UF', 'ul', 'Município', 'Km',
    'Extensão (m)', 'Largura (m)', 'tipo_estrutura', 'tipo_obra', 'Latitude', 'Longitude'];
  const UF_IBGE = { RO: 11, AC: 12, AM: 13, RR: 14, PA: 15, AP: 16, TO: 17, MA: 21, PI: 22, CE: 23, RN: 24, PB: 25, PE: 26, AL: 27, SE: 28, BA: 29, MG: 31, ES: 32, RJ: 33, SP: 35, PR: 41, SC: 42, RS: 43, MS: 50, MT: 51, GO: 52, DF: 53 };

  let _headers = DEFAULT_HEADERS.slice();
  let _idx = {};             // campo -> índice da coluna
  let _rows = [];
  let _layer = null;
  let _active = false;
  let _measure = null;       // { row, step, pts, layer }

  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const isEmpty = v => v == null || String(v).trim() === '' || String(v).trim() === '-';
  const toNum = v => {
    if (isEmpty(v)) return null;
    let s = String(v).trim().replace(/\s/g, '');
    if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');   // 1.234,56
    else s = s.replace(',', '.');
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : null;
  };
  const fmtBR = (n, d = 2) => n == null ? '' : Number(n).toFixed(d).replace('.', ',');

  function mapColumns(headers) {
    const idx = {};
    headers.forEach((h, i) => {
      const n = norm(h);
      const set = (k) => { if (idx[k] == null) idx[k] = i; };
      if (n.startsWith('codigo')) set('codigo');
      else if (n.startsWith('identificacao')) set('ident');
      else if (n === 'via' || n.startsWith('rodovia') || n === 'br') set('via');
      else if (n === 'uf') set('uf');
      else if (n === 'ul' || n.startsWith('unidadelocal')) set('ul');
      else if (n.startsWith('municipio')) set('municipio');
      else if (n === 'km' || n.startsWith('localnavia')) set('km');
      else if (n.startsWith('extensao')) set('extensao');
      else if (n.startsWith('largura')) set('largura');
      else if (n.startsWith('latitude') || n === 'lat') set('lat');
      else if (n.startsWith('longitude') || n === 'long' || n === 'lon') set('lng');
      else if (n.startsWith('versao')) set('versao');
    });
    return idx;
  }

  // ─── LEITURA DO BLOCO ──────────────────────────────────────────────────────
  function parseBlock(text) {
    const lines = text.replace(/\r/g, '').split('\n').filter(l => l.trim() !== '');
    if (!lines.length) return null;
    const cells = lines.map(l => l.split('\t'));
    const first = cells[0].map(norm);
    const hasHeader = first.some(c => c.startsWith('codigo')) || first.some(c => c.startsWith('latitude'));
    const headers = hasHeader ? cells[0].map(c => c.trim()) : DEFAULT_HEADERS.slice();
    const body = hasHeader ? cells.slice(1) : cells;
    return { headers, body, hasHeader };
  }

  window.identProcessPaste = function () {
    const parsed = parseBlock($('identPaste').value);
    if (!parsed || !parsed.body.length) { showToast('Cole um bloco do Excel primeiro'); return; }
    const idx = mapColumns(parsed.headers);
    const missing = ['codigo', 'lat', 'lng'].filter(k => idx[k] == null);
    if (missing.length) { showToast('Não encontrei as colunas de código/latitude/longitude no bloco'); return; }
    window.identClear(true);
    _headers = parsed.headers;
    _idx = idx;
    let skipped = 0;
    parsed.body.forEach(cols => {
      while (cols.length < _headers.length) cols.push('');
      const get = k => (_idx[k] != null ? (cols[_idx[k]] || '').trim() : '');
      const lat = toNum(get('lat')), lng = toNum(get('lng'));
      if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { skipped++; return; }
      const row = {
        cols: cols.map(c => c.trim()),
        codigo: get('codigo'), ident: get('ident'), via: get('via'), uf: get('uf').toUpperCase(),
        lat, lng,
        // valores do bloco que já existiam (mantidos)
        given: { ul: get('ul'), municipio: get('municipio'), km: get('km'), extensao: get('extensao'), largura: get('largura'), versao: get('versao') },
        site: {}, status: 'pendente', marker: null
      };
      _rows.push(row);
    });
    $('identPaste').value = '';
    drawMarkers();
    render();
    if (skipped) showToast(`${skipped} linha(s) sem latitude/longitude válidas foram ignoradas`);
    if (_rows.length) {
      map.fitBounds(L.latLngBounds(_rows.map(r => [r.lat, r.lng])).pad(0.2), { maxZoom: 15 });
      processAll();
    }
  };

  // Colar direto na caixa já processa.
  document.addEventListener('paste', e => {
    if (e.target && e.target.id === 'identPaste') setTimeout(() => window.identProcessPaste(), 0);
  });

  window.identClear = function (silent) {
    window.identCancelMeasure && window.identCancelMeasure();
    if (_layer) { _layer.clearLayers(); }
    _rows = [];
    render();
    if (!silent) showToast('Identificação limpa');
  };

  // ─── CONSULTAS ─────────────────────────────────────────────────────────────
  const _ibgeCache = {};   // UF -> Promise<{features, names}>
  function loadIbgeUf(uf) {
    if (!UF_IBGE[uf]) return Promise.reject(new Error('UF desconhecida'));
    if (_ibgeCache[uf]) return _ibgeCache[uf];
    const code = UF_IBGE[uf];
    _ibgeCache[uf] = (async () => {
      const [malha, nomes] = await Promise.all([
        fetch(`https://servicodados.ibge.gov.br/api/v3/malhas/estados/${code}?intrarregiao=municipio&qualidade=intermediaria&formato=application/vnd.geo+json`).then(r => { if (!r.ok) throw new Error('malha ' + r.status); return r.json(); }),
        fetch(`https://servicodados.ibge.gov.br/api/v1/localidades/estados/${code}/municipios`).then(r => { if (!r.ok) throw new Error('nomes ' + r.status); return r.json(); })
      ]);
      const names = {};
      nomes.forEach(m => { names[String(m.id)] = m.nome; });
      return { features: malha.features || [], names };
    })().catch(err => { delete _ibgeCache[uf]; throw err; });
    return _ibgeCache[uf];
  }

  function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function pointInGeom(lng, lat, g) {
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    return polys.some(poly => pointInRing(lng, lat, poly[0]) && !poly.slice(1).some(h => pointInRing(lng, lat, h)));
  }

  async function municipioDe(row, ufGuess) {
    const ufs = [ufGuess, row.uf].filter((u, i, a) => u && UF_IBGE[u] && a.indexOf(u) === i);
    for (const uf of ufs) {
      try {
        const d = await loadIbgeUf(uf);
        const f = d.features.find(ft => ft.geometry && pointInGeom(row.lng, row.lat, ft.geometry));
        if (f) {
          const id = String(f.properties && (f.properties.codarea || f.properties.CD_MUN || f.properties.id));
          return { nome: d.names[id] || id, aprox: false };
        }
      } catch (err) { console.warn('IBGE indisponível para', uf, err); }
    }
    // Sem IBGE: sede municipal mais próxima (aproximado).
    const sede = typeof snvNearestCidade === 'function' ? snvNearestCidade(row.lat, row.lng) : null;
    return sede ? { nome: sede, aprox: true } : null;
  }

  async function dnitKm(row) {
    const date = typeof getTodayDnitDateParam === 'function' ? getTodayDnitDateParam() : '';
    const url = `https://servicos.dnit.gov.br/sgplan/apigeo/rotas/localizarkm?lng=${row.lng}&lat=${row.lat}&r=250&data=${date}`;
    const res = await fetch(url);
    const data = await res.json();
    const rec = pickDnitRecord(data, row.via || null);
    if (!rec) throw new Error('sem resultado');
    const km = rec.km ?? rec.KM ?? rec.nu_km;
    const versao = rec.versao ?? rec.versao_snv ?? rec.VERSAO;
    if (km == null) throw new Error('sem km');
    return { km: Number(km), versao: versao != null ? String(versao) : null };
  }

  async function processRow(row) {
    row.status = 'consultando'; renderRow(row);
    try { await loadSnvBase(); } catch (_) {}
    const viaDigits = String(row.via || '').replace(/\D/g, '') || null;
    const loc = typeof snvLocate === 'function' && SNV_BASE ? (snvLocate(row.lat, row.lng, viaDigits) || snvLocate(row.lat, row.lng)) : null;
    const ul = SNV_BASE ? snvUnidadeLocal(loc, row.lat, row.lng, row.codigo) : null;
    row.site.ul = ul ? ul.ul : null;
    row.site.km = loc ? Math.trunc(loc.km * 100) / 100 : null;
    row.site.kmFonte = loc ? 'SNV' : null;
    row.site.versao = SNV_BASE ? SNV_BASE.versao : null;
    renderRow(row);

    const [kmRes, mun] = await Promise.allSettled([dnitKm(row), municipioDe(row, loc ? loc.seg.uf : null)]);
    if (kmRes.status === 'fulfilled') {
      row.site.km = Math.trunc(kmRes.value.km * 100) / 100;
      row.site.kmFonte = 'DNIT';
      if (kmRes.value.versao) row.site.versao = kmRes.value.versao;
    }
    if (mun.status === 'fulfilled' && mun.value) { row.site.municipio = mun.value.nome; row.site.munAprox = mun.value.aprox; }
    row.status = 'pronto';
    renderRow(row); renderSummary();
  }

  async function processAll() {
    renderSummary();
    await runWithConcurrency(_rows, 4, r => processRow(r).catch(err => { r.status = 'erro'; console.error(err); renderRow(r); }));
    renderSummary();
  }

  // Valor final de cada campo: o que veio no bloco tem prioridade.
  function valueOf(row, k) {
    if (!isEmpty(row.given[k])) return row.given[k];
    const v = row.site[k];
    if (v == null) return '';
    if (k === 'km' || k === 'extensao' || k === 'largura') return v;
    return v;
  }

  // ─── MAPA ──────────────────────────────────────────────────────────────────
  function drawMarkers() {
    if (!_layer) _layer = L.layerGroup();
    _layer.clearLayers();
    _rows.forEach((row, i) => {
      row.marker = L.marker([row.lat, row.lng], {
        icon: L.divIcon({ className: '', html: `<div class="ident-pin">${escapeHtml(row.codigo || String(i + 1))}</div>`, iconSize: null, iconAnchor: [0, 0] })
      }).on('click', () => focusRow(i, false));
      _layer.addLayer(row.marker);
    });
    if (_active && !map.hasLayer(_layer)) _layer.addTo(map);
  }

  window.identSetActive = function (on) {
    _active = on;
    if (!_layer) return;
    if (on && !map.hasLayer(_layer)) _layer.addTo(map);
    if (!on && map.hasLayer(_layer)) map.removeLayer(_layer);
    if (!on) window.identCancelMeasure();
  };

  function focusRow(i, pan) {
    const row = _rows[i];
    if (!row) return;
    document.querySelectorAll('.ident-card.is-focus').forEach(el => el.classList.remove('is-focus'));
    const card = document.querySelector(`.ident-card[data-i="${i}"]`);
    if (card) { card.classList.add('is-focus'); card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    if (pan) map.setView([row.lat, row.lng], Math.max(map.getZoom(), 18));
  }
  window.identFocus = i => focusRow(i, true);

  // ─── MEDIR (1º traço = extensão, 2º = largura) ─────────────────────────────
  window.identMeasure = function (i) {
    window.identCancelMeasure();
    if (window._measureActive && typeof toggleMeasure === 'function') toggleMeasure();
    const row = _rows[i];
    if (!row) return;
    focusRow(i, true);
    _measure = { row, i, step: 'extensao', pts: [], layer: L.layerGroup().addTo(map) };
    window._measureActive = true;
    map.getContainer().style.cursor = 'crosshair';
    map.on('click', onMeasureClick);
    document.addEventListener('keydown', onMeasureKey);
    setBanner();
    renderRow(row);
  };
  function setBanner() {
    const b = $('measureBanner');
    if (!b) return;
    if (!_measure) { b.classList.remove('show'); return; }
    b.textContent = _measure.step === 'extensao'
      ? `${_measure.row.codigo}: extensão — clique no início e no fim da OAE · ESC cancela`
      : `${_measure.row.codigo}: largura — clique nos dois bordos · ESC encerra`;
    b.classList.add('show');
  }
  function onMeasureKey(e) { if (e.key === 'Escape') window.identCancelMeasure(); }
  function onMeasureClick(e) {
    if (!_measure) return;
    const m = _measure;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#C6F24E';
    m.pts.push(e.latlng);
    L.circleMarker(e.latlng, { radius: 5, color, fillColor: color, fillOpacity: 1, weight: 2 }).addTo(m.layer);
    if (m.pts.length < 2) return;
    const d = map.distance(m.pts[0], m.pts[1]);
    L.polyline(m.pts, { color, weight: 2, dashArray: '6,4' }).addTo(m.layer)
      .bindTooltip(`${m.step === 'extensao' ? 'Extensão' : 'Largura'}: ${fmtBR(d)} m`, { permanent: true, className: 'measure-tooltip' });
    m.row.site[m.step] = Math.round(d * 100) / 100;
    if (!isEmpty(m.row.given[m.step])) m.row.given[m.step] = '';   // medição nova substitui o que veio
    if (m.step === 'extensao') { m.step = 'largura'; m.pts = []; setBanner(); renderRow(m.row); return; }
    const row = m.row;
    finishMeasure(true);
    renderRow(row);
    showToast(`${escapeHtml(row.codigo)}: extensão <span class="accent">${fmtBR(row.site.extensao)} m</span> · largura <span class="accent">${fmtBR(row.site.largura)} m</span>`);
  }
  function finishMeasure(keepDrawing) {
    if (!_measure) return;
    const m = _measure;
    _measure = null;
    map.off('click', onMeasureClick);
    document.removeEventListener('keydown', onMeasureKey);
    window._measureActive = false;
    map.getContainer().style.cursor = '';
    setBanner();
    if (keepDrawing) setTimeout(() => map.removeLayer(m.layer), 3500); else map.removeLayer(m.layer);
  }
  window.identCancelMeasure = function () {
    if (!_measure) return;
    const row = _measure.row;
    finishMeasure(false);
    renderRow(row);
  };

  // Edição manual de extensão/largura.
  document.addEventListener('change', e => {
    const t = e.target;
    if (!t.dataset || t.dataset.identField == null) return;
    const row = _rows[+t.dataset.i];
    if (!row) return;
    row.given[t.dataset.identField] = '';
    row.site[t.dataset.identField] = toNum(t.value);
  });

  // ─── LISTA ─────────────────────────────────────────────────────────────────
  function rowHtml(row, i) {
    const v = k => valueOf(row, k);
    const src = k => isEmpty(row.given[k]) ? '' : ' <span class="ident-src" title="Mantido do bloco colado">bloco</span>';
    const km = v('km');
    const kmTxt = km === '' ? '…' : (typeof km === 'number' ? fmtBR(km) : km);
    const mun = v('municipio');
    const munTxt = mun === '' ? '…' : escapeHtml(mun) + (isEmpty(row.given.municipio) && row.site.munAprox ? ' <span class="ident-src" title="Sede municipal mais próxima: limites do IBGE indisponíveis">≈</span>' : '');
    const measuring = _measure && _measure.row === row;
    const numVal = k => { const x = v(k); return x === '' ? '' : (typeof x === 'number' ? x : toNum(x) ?? ''); };
    return `
      <div class="ident-card${measuring ? ' is-measuring' : ''}" data-i="${i}">
        <button type="button" class="ident-card-head" onclick="identFocus(${i})" title="Ver no mapa">
          <span class="ident-code">${escapeHtml(row.codigo)}</span>
          <span class="ident-name">${escapeHtml(row.ident || '—')}</span>
          <span class="ident-status ident-status-${row.status}" aria-label="${row.status}"></span>
        </button>
        <dl class="ident-grid">
          <div><dt>Via / UF</dt><dd>${escapeHtml(row.via || '—')} / ${escapeHtml(row.uf || '—')}</dd></div>
          <div><dt>Km${row.site.kmFonte && isEmpty(row.given.km) ? ` <span class="ident-src">${row.site.kmFonte}</span>` : src('km')}</dt><dd>${kmTxt}</dd></div>
          <div><dt>UL${src('ul')}</dt><dd>${escapeHtml(v('ul') || (row.status === 'pronto' ? 'não encontrada' : '…'))}</dd></div>
          <div><dt>Município${src('municipio')}</dt><dd>${munTxt}</dd></div>
        </dl>
        <div class="ident-measure">
          <label>Extensão (m)<input type="number" step="any" data-ident-field="extensao" data-i="${i}" value="${numVal('extensao')}"></label>
          <label>Largura (m)<input type="number" step="any" data-ident-field="largura" data-i="${i}" value="${numVal('largura')}"></label>
          <button type="button" class="btn-add-ponto${measuring ? ' active' : ''}" onclick="${measuring ? 'identCancelMeasure()' : `identMeasure(${i})`}">${measuring ? 'Cancelar' : 'Medir'}</button>
        </div>
      </div>`;
  }
  function renderRow(row) {
    const i = _rows.indexOf(row);
    const el = document.querySelector(`.ident-card[data-i="${i}"]`);
    if (!el) return;
    const wasFocus = el.classList.contains('is-focus');
    el.outerHTML = rowHtml(row, i);
    if (wasFocus) { const n = document.querySelector(`.ident-card[data-i="${i}"]`); if (n) n.classList.add('is-focus'); }
  }
  function renderSummary() {
    const n = _rows.length;
    const ok = _rows.filter(r => r.status === 'pronto').length;
    $('identSummary').textContent = n ? `${n} OAE${n > 1 ? 's' : ''} · ${ok} pronta${ok !== 1 ? 's' : ''}${ok < n ? ` · ${n - ok} consultando` : ''}` : '';
    $('identExportBar').hidden = !n;
  }
  function render() {
    $('identList').innerHTML = _rows.map(rowHtml).join('');
    renderSummary();
  }

  // ─── EXPORTAR .XLSX ────────────────────────────────────────────────────────
  function colName(n) { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  const xmlEsc = s => String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

  window.identExportXlsx = async function () {
    if (!_rows.length) return;
    const headers = _headers.slice();
    const verCol = _idx.versao != null ? _idx.versao : headers.push('Versão SNV') - 1;
    const numericKeys = new Set(['km', 'extensao', 'largura', 'lat', 'lng']);
    const keyOfCol = {};
    Object.entries(_idx).forEach(([k, c]) => { keyOfCol[c] = k; });
    keyOfCol[verCol] = 'versao';

    const rowsXml = [];
    const cell = (r, c, v, numeric, style) => {
      const ref = colName(c) + r;
      if (v === '' || v == null) return '';
      if (numeric) {
        const n = typeof v === 'number' ? v : toNum(v);
        if (n != null) return `<c r="${ref}"${style ? ` s="${style}"` : ''}><v>${n}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
    };
    rowsXml.push(`<row r="1">${headers.map((h, c) => cell(1, c, h, false, 1)).join('')}</row>`);
    _rows.forEach((row, i) => {
      const r = i + 2;
      const cells = headers.map((_, c) => {
        const k = keyOfCol[c];
        let v = c < row.cols.length ? row.cols[c] : '';
        if (k === 'lat') v = row.lat;
        else if (k === 'lng') v = row.lng;
        else if (k && ['ul', 'municipio', 'km', 'extensao', 'largura', 'versao'].includes(k)) v = valueOf(row, k);
        if (k === 'codigo' || k === 'ident' || k === 'uf') return cell(r, c, v, false);   // código fica texto (zeros à esquerda)
        if (k === 'via') return cell(r, c, v, /^[1-9]\d*$/.test(String(v)));
        return cell(r, c, v, numericKeys.has(k));
      });
      rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
    });
    const widths = headers.map((h, c) => `<col min="${c + 1}" max="${c + 1}" width="${Math.min(42, Math.max(10, h.length + 4, keyOfCol[c] === 'ident' ? 34 : 0))}" customWidth="1"/>`).join('');
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${rowsXml.join('')}</sheetData><autoFilter ref="A1:${colName(headers.length - 1)}${_rows.length + 1}"/></worksheet>`;
    const files = {
      '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Identificação" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Identificação'!$A$1:$${colName(headers.length - 1)}$${_rows.length + 1}</definedName></definedNames></workbook>`,
      'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
      'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      'xl/worksheets/sheet1.xml': sheet
    };
    const entries = [];
    for (const [name, content] of Object.entries(files)) {
      const blob = new Blob([content]);
      entries.push({ name, blob, crc: await _crc32Blob(blob) });
    }
    const zip = _buildStoreZip(entries);
    const d = new Date();
    const fname = `identificacao_${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.xlsx`;
    triggerDownload(new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), fname);
    showToast(`Excel exportado — <span class="accent">${_rows.length} OAE${_rows.length > 1 ? 's' : ''}</span>`);
  };
})();
