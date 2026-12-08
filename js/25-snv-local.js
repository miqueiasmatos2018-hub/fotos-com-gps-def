// ==========================================================================
// 25-snv-local.js
// Base local do SNV (vw_snv_rod, versão 202610A) + sedes municipais e
// capitais, usada pela aba Dados para:
//   • Unidade Local do trecho onde fica a OAE;
//   • Cidade Antes / Cidade Depois (sede mais próxima na MESMA rodovia,
//     antes = km decrescente, depois = km crescente);
//   • Código SNV / BR / UF / km quando as consultas online falham.
//
// snv_base.json é gerado offline (scripts/build_snv.py) a partir dos CSVs
// oficiais: geometria simplificada (~9 m), coordenadas inteiras em delta
// (escala 1e5), sedes já projetadas sobre os trechos de Eixo Principal de
// cada BR (até 5 km da via; capitais até 10 km) e a coluna "ul" da
// BASE_COLEP para quando o SNV não traz a Unidade Local.
//
// Carregado só quando a aba Dados precisa (primeiro KML com LD_INICIO).
// Script clássico -- veja a ordem dos <script> em index.html.
// ==========================================================================

const SNV_BASE_URL = './snv_base.json?v=202610A';
const SNV_GRID = 0.1;                 // graus por célula do índice espacial
const SNV_MAX_DIST_KM = 1.0;          // além disso o ponto não está "na via"
const SNV_TIE_KM = 0.05;              // trechos a até 50 m do mais próximo contam como empate
const SNV_OAE_UL_MAX_KM = 0.5;        // fallback por proximidade na BASE_COLEP

let SNV_BASE = null;
let _snvLoadPromise = null;

function loadSnvBase() {
  if (_snvLoadPromise) return _snvLoadPromise;
  _snvLoadPromise = (async () => {
    const res = await fetch(SNV_BASE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const k = 1 / raw.scale;
    const grid = new Map();
    const segs = raw.segs.map((r, idx) => {
      const flat = r[7];
      const pts = [];
      let x = 0, y = 0;
      for (let i = 0; i < flat.length; i += 2) {
        x += flat[i]; y += flat[i + 1];
        pts.push([y * k, x * k]); // [lat, lng]
      }
      let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
      pts.forEach(([la, lo]) => {
        if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
        if (lo < minLng) minLng = lo; if (lo > maxLng) maxLng = lo;
      });
      const seg = { idx, br: r[0], uf: r[1], tipo: r[2], codigo: r[3], kmIni: r[4], kmFim: r[5], ul: raw.uls[r[6]] || '', pts };
      for (let gx = Math.floor(minLng / SNV_GRID); gx <= Math.floor(maxLng / SNV_GRID); gx++) {
        for (let gy = Math.floor(minLat / SNV_GRID); gy <= Math.floor(maxLat / SNV_GRID); gy++) {
          const key = gx + ':' + gy;
          let cell = grid.get(key);
          if (!cell) grid.set(key, cell = []);
          cell.push(seg);
        }
      }
      return seg;
    });
    const oaeUlByCode = new Map();
    raw.oaeUl.forEach(([cod, ul, lat, lng]) => {
      oaeUlByCode.set(String(cod).padStart(6, '0'), { ul, lat, lng });
    });
    SNV_BASE = {
      versao: raw.versao, segs, grid, adj: raw.adj || {},
      sedes: raw.sedes || {}, oaeUl: raw.oaeUl || [], oaeUlByCode,
      cidades: raw.cidades || []
    };
    return SNV_BASE;
  })().catch(err => { _snvLoadPromise = null; throw err; });
  return _snvLoadPromise;
}

// Distância (km) de um ponto à polilinha e o km correspondente, assumindo
// (verificado nos dados) que a geometria segue o sentido de km crescente.
function _snvProject(seg, lat, lng) {
  const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57;
  const p = seg.pts;
  let best = Infinity, bestAlong = 0, acc = 0;
  for (let i = 0; i < p.length - 1; i++) {
    const ax = (p[i][1] - lng) * kx, ay = (p[i][0] - lat) * ky;
    const bx = (p[i + 1][1] - lng) * kx, by = (p[i + 1][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    const len = Math.sqrt(L2);
    if (d < best) { best = d; bestAlong = acc + t * len; }
    acc += len;
  }
  const frac = acc > 0 ? bestAlong / acc : 0;
  return { dist: best, km: seg.kmIni + (seg.kmFim - seg.kmIni) * frac };
}

function _snvCandidates(lat, lng, radiusKm) {
  const r = Math.ceil((radiusKm / 111) / SNV_GRID) || 1;
  const gx0 = Math.floor(lng / SNV_GRID), gy0 = Math.floor(lat / SNV_GRID);
  const seen = new Set(), out = [];
  for (let gx = gx0 - r; gx <= gx0 + r; gx++) {
    for (let gy = gy0 - r; gy <= gy0 + r; gy++) {
      const cell = SNV_BASE.grid.get(gx + ':' + gy);
      if (!cell) continue;
      cell.forEach(s => { if (!seen.has(s.idx)) { seen.add(s.idx); out.push(s); } });
    }
  }
  return out;
}

// Localiza o ponto na malha. brDigits (opcional) restringe à BR já
// identificada pelo DNIT. Em empate (trechos sobrepostos da mesma BR, ex.:
// eixo principal + travessia urbana), prefere o Eixo Principal ("B"), que
// é o código sem sufixo numérico.
function snvLocate(lat, lng, brDigits) {
  if (!SNV_BASE) return null;
  const want = brDigits ? String(parseInt(brDigits, 10)) : null;
  const hits = _snvCandidates(lat, lng, SNV_MAX_DIST_KM)
    .filter(s => !want || String(parseInt(s.br, 10)) === want)
    .map(s => ({ seg: s, ..._snvProject(s, lat, lng) }))
    .filter(h => h.dist <= SNV_MAX_DIST_KM)
    .sort((a, b) => a.dist - b.dist);
  if (!hits.length) return null;
  const nearest = hits[0];
  const sameBr = hits.filter(h => h.seg.br === nearest.seg.br && h.dist <= nearest.dist + SNV_TIE_KM);
  const chosen = sameBr.find(h => h.seg.tipo === 'B') || nearest;
  // Referência de km para Antes/Depois: sempre um trecho de Eixo Principal
  // da mesma BR (contornos/travessias têm km próprio, começando do zero).
  const ref = hits.find(h => h.seg.br === chosen.seg.br && h.seg.tipo === 'B') || null;
  return {
    seg: chosen.seg, dist: chosen.dist, km: chosen.km,
    ref: ref ? { uf: ref.seg.uf, km: ref.km, dist: ref.dist } : null
  };
}

// Unidade Local: SNV primeiro; se o trecho não tiver UL, usa a coluna "ul"
// da BASE_COLEP -- pelo código SGO (prefixo do KML) ou pela OAE mais
// próxima até 500 m.
function snvUnidadeLocal(loc, lat, lng, groupKey) {
  if (loc && loc.seg.ul) return { ul: loc.seg.ul, fonte: 'SNV' };
  if (!SNV_BASE) return null;
  const m = String(groupKey || '').match(/\d{5,6}/);
  if (m) {
    const hit = SNV_BASE.oaeUlByCode.get(m[0].padStart(6, '0'));
    if (hit) return { ul: hit.ul, fonte: 'BASE_COLEP' };
  }
  let best = null, bestD = Infinity;
  SNV_BASE.oaeUl.forEach(([, ul, la, lo]) => {
    if (la == null || lo == null) return;
    const d = _haversineKm(lat, lng, la, lo);
    if (d < bestD) { bestD = d; best = ul; }
  });
  return bestD <= SNV_OAE_UL_MAX_KM ? { ul: best, fonte: 'BASE_COLEP' } : null;
}

// Cidade Antes (km decrescente) / Depois (km crescente) na mesma BR.
// Quando não há sede naquele sentido dentro da UF da OAE, continua pela
// UF vizinha da mesma BR (o km do SNV recomeça em cada UF).
function snvCidadesAntesDepois(br, uf, km) {
  if (!SNV_BASE) return { antes: null, depois: null };
  const key = String(br).padStart(3, '0');
  const list = SNV_BASE.sedes[key] || SNV_BASE.sedes[String(parseInt(br, 10))] || [];
  const byUf = {};
  list.forEach(c => { (byUf[c[1]] = byUf[c[1]] || []).push(c); });

  function walk(direction) { // -1 = antes, +1 = depois
    let curUf = uf, fromKm = km, dir = direction;
    const visited = new Set();
    for (let hop = 0; hop < 4 && curUf && !visited.has(curUf); hop++) {
      visited.add(curUf);
      const cands = (byUf[curUf] || []).filter(c => fromKm == null || (dir < 0 ? c[2] < fromKm : c[2] > fromKm));
      if (cands.length) {
        cands.sort((a, b) => dir < 0 ? b[2] - a[2] : a[2] - b[2]);
        return cands[0][0];
      }
      // Sai pela ponta "ini" (km mínimo) ao ir para trás, "fim" ao ir para frente.
      const link = (SNV_BASE.adj[`${key}|${curUf}`] || {})[dir < 0 ? 'ini' : 'fim'];
      if (!link) break;
      const [nextUf, side] = link;
      // Entrando pela ponta "fim" da UF vizinha, segue em km decrescente; pela "ini", crescente.
      dir = side === 'fim' ? -1 : 1;
      fromKm = null;
      curUf = nextUf;
    }
    return null;
  }
  return { antes: walk(-1), depois: walk(1) };
}

// Sede (ou capital) mais próxima de um ponto -- usada na escolha manual
// de Cidade Antes/Depois clicando no mapa.
function snvNearestCidade(lat, lng) {
  if (!SNV_BASE) return null;
  let best = null, bestD = Infinity;
  SNV_BASE.cidades.forEach(([name, la, lo]) => {
    const d = _haversineKm(lat, lng, la, lo);
    if (d < bestD) { bestD = d; best = name; }
  });
  return best;
}

// ─── localizarkm: escolha do registro quando há mais de um ─────────────────
// A API pode devolver mais de uma rota para a mesma BR (ex.: 101BAL e
// 101UAL20). Fica com o registro da BR do primeiro resultado e, dentro
// dela, prefere o Eixo Principal -- a rota sem sufixo numérico. Se só
// houver rota com sufixo, usa ela mesmo.
function pickDnitRecord(data, preferBr) {
  const recs = (Array.isArray(data) ? data : [data]).filter(r => r && typeof r === 'object');
  if (recs.length <= 1) return recs[0] || null;
  const brOf = r => String(parseInt(String(r.br ?? r.BR ?? r.Br ?? '').replace(/\D/g, ''), 10));
  // preferBr: BR já conhecida (ex.: coluna Via da aba Identificação).
  const want = preferBr != null ? String(parseInt(String(preferBr).replace(/\D/g, ''), 10)) : null;
  const br0 = want && recs.some(r => brOf(r) === want) ? want : brOf(recs[0]);
  const same = recs.filter(r => brOf(r) === br0);
  const isMain = r => {
    const tipo = r.sg_tp_trecho ?? r.SG_TP_TRECHO ?? r.tipo_trecho;
    if (tipo != null && String(tipo).trim() !== '') return String(tipo).trim().toUpperCase() === 'B';
    // Sem o campo de tipo: procura um identificador de rota tipo "101BAL" / "101UAL20".
    for (const v of Object.values(r)) {
      const m = typeof v === 'string' && v.trim().match(/^\d{3}[A-Z]{3}(\d*)$/);
      if (m) return m[1] === '';
    }
    return false;
  };
  return same.find(isMain) || same[0];
}

// Rumo (graus a partir do norte, sentido horário) da rodovia no ponto, no
// sentido de km CRESCENTE (a geometria do SNV segue esse sentido). Usado
// para orientar uma OAE criada na aba Pontos. null se o ponto não está a
// até 1 km de nenhum trecho.
function snvBearingAt(lat, lng) {
  const loc = snvLocate(lat, lng);
  if (!loc) return null;
  const p = loc.seg.pts;
  const kx = 111.32 * Math.cos(lat * Math.PI / 180), ky = 110.57;
  let best = Infinity, bi = 0;
  for (let i = 0; i < p.length - 1; i++) {
    const ax = (p[i][1] - lng) * kx, ay = (p[i][0] - lat) * ky;
    const bx = (p[i + 1][1] - lng) * kx, by = (p[i + 1][0] - lat) * ky;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best) { best = d; bi = i; }
  }
  const dx = (p[bi + 1][1] - p[bi][1]) * kx, dy = (p[bi + 1][0] - p[bi][0]) * ky;
  const bearing = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  return { bearing, br: loc.seg.br, uf: loc.seg.uf, codigo: loc.seg.codigo, km: loc.km, dist: loc.dist };
}
