// ==========================================================================
// 27-oae-export.js
// Entregáveis de uma OAE criada na aba Pontos, no mesmo padrão dos arquivos
// da equipe (modelo: 03_ENTREGAVEIS/10013.*, gerado pelo QGIS 3.44):
//   .shp .shx .dbf .prj .cpg  -> shapefile de pontos em SIRGAS 2000 / UTM
//   .csv                       -> mesma tabela (CRLF, como o modelo)
//   .kml                       -> esquema "arquivo_de_sada" com SchemaData
//   .dxf                       -> pontos em UTM (cabeçalho/rodapé do modelo)
//   .qmd                       -> metadados do QGIS (vazio, como o modelo)
// Tudo num .zip por OAE, com o nome da OAE.
//
// Também traz a projeção UTM "de verdade" (série de Krüger, elipsoide
// GRS80 / SIRGAS 2000, precisão submilimétrica), usada aqui e pelo
// "Criar OAE" para gerar os pontos.
// ==========================================================================

// ─── UTM (Transversa de Mercator, Krüger até n³) ───────────────────────────
const _UTM = (() => {
  const a = 6378137.0, f = 1 / 298.257222101, k0 = 0.9996;
  const n = f / (2 - f), n2 = n * n, n3 = n2 * n;
  const A = a / (1 + n) * (1 + n2 / 4 + n2 * n2 / 64);
  const al = [n / 2 - 2 * n2 / 3 + 5 * n3 / 16, 13 * n2 / 48 - 3 * n3 / 5, 61 * n3 / 240];
  const be = [n / 2 - 2 * n2 / 3 + 37 * n3 / 96, n2 / 48 + n3 / 15, 17 * n3 / 480];
  const de = [2 * n - 2 * n2 / 3 - 2 * n3, 7 * n2 / 3 - 8 * n3 / 5, 56 * n3 / 15];
  const c = 2 * Math.sqrt(n) / (1 + n);
  const rad = Math.PI / 180;
  return { a, k0, A, al, be, de, c, rad };
})();

function utmZoneFor(lng) { return Math.min(60, Math.floor((lng + 180) / 6) + 1); }

function geoToUtm(lat, lng, zone, south) {
  const U = _UTM, r = U.rad;
  const lam0 = (-183 + 6 * zone) * r;
  const phi = lat * r, dl = lng * r - lam0;
  const sp = Math.sin(phi);
  const t = Math.sinh(Math.atanh(sp) - U.c * Math.atanh(U.c * sp));
  const xi = Math.atan(t / Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let E = eta, N = xi;
  for (let j = 1; j <= 3; j++) {
    E += U.al[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    N += U.al[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  return { E: 500000 + U.k0 * U.A * E, N: (south ? 10000000 : 0) + U.k0 * U.A * N };
}

function utmToGeo(E, N, zone, south) {
  const U = _UTM, r = U.rad;
  const xi = (N - (south ? 10000000 : 0)) / (U.k0 * U.A);
  const eta = (E - 500000) / (U.k0 * U.A);
  let xp = xi, ep = eta;
  for (let j = 1; j <= 3; j++) {
    xp -= U.be[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= U.be[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  let phi = chi;
  for (let j = 1; j <= 3; j++) phi += U.de[j - 1] * Math.sin(2 * j * chi);
  const lam = (-183 + 6 * zone) * r + Math.atan(Math.sinh(ep) / Math.cos(xp));
  return { lat: phi / r, lng: lam / r };
}

// ─── FORMATAÇÃO ─────────────────────────────────────────────────────────────
// Número "curto" como o QGIS escreve (0.011, 54.19, 1, 29).
function _fmtShort(v, maxDec) {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '';
  return String(Number(Number(v).toFixed(maxDec)));
}
function _fmtFix(v, dec) {
  if (v == null || v === '' || !Number.isFinite(Number(v))) return '';
  return Number(v).toFixed(dec);
}
function _xmlEsc(s) {
  return String(s).replace(/[<>&'"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[ch]));
}
// Valores de cada ponto, já formatados como no modelo.
function _oaeRowStrings(p) {
  return {
    Ponto: p.Ponto, Codigo: p.Codigo,
    PrecL: _fmtShort(p.PrecL, 6), PrecN: _fmtShort(p.PrecN, 6), PrecVt: _fmtShort(p.PrecVt, 6),
    PRECHOR: _fmtFix(p.PRECHOR, 3), PDOP: _fmtShort(p.PDOP, 6), Sate: _fmtShort(p.Sate, 0),
    LAT: _fmtFix(p.lat, 10), LONG: _fmtFix(p.lng, 10),
    H_GEO: _fmtShort(p.H_GEO, 3), OND_GEO: _fmtShort(p.OND_GEO, 14), H_ORTO: _fmtFix(p.H_ORTO, 10)
  };
}
const _OAE_FIELDS = ['Ponto', 'Codigo', 'PrecL', 'PrecN', 'PrecVt', 'PRECHOR', 'PDOP', 'Sate', 'LAT', 'LONG', 'H_GEO', 'OND_GEO', 'H_ORTO'];

// ─── CSV ────────────────────────────────────────────────────────────────────
function buildOaeCsv(points) {
  const lines = [_OAE_FIELDS.join(',')];
  points.forEach(p => { const s = _oaeRowStrings(p); lines.push(_OAE_FIELDS.map(k => s[k]).join(',')); });
  return lines.join('\r\n') + '\r\n';
}

// ─── KML (mesmo esquema do QGIS) ────────────────────────────────────────────
function buildOaeKml(points) {
  const types = { Ponto: 'string', PrecL: 'float', PrecN: 'float', PrecVt: 'float', PRECHOR: 'float', PDOP: 'float', Sate: 'int', LAT: 'float', LONG: 'float', H_GEO: 'float', OND_GEO: 'float', H_ORTO: 'float' };
  const fields = Object.keys(types);
  let out = '<?xml version="1.0" encoding="utf-8" ?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document id="root_doc">\n' +
    '<Schema name="arquivo_de_sada" id="arquivo_de_sada">\n\t<SimpleField name="Name" type="string"></SimpleField>\n' +
    fields.map(f => `\t<SimpleField name="${f}" type="${types[f]}"></SimpleField>\n`).join('') +
    '</Schema>\n<Folder><name>arquivo_de_sada</name>\n';
  points.forEach((p, i) => {
    const s = _oaeRowStrings(p);
    out += `  <Placemark id="arquivo_de_sada.${i + 1}">\n\t<name>${_xmlEsc(p.Codigo)}</name>\n\t<ExtendedData><SchemaData schemaUrl="#arquivo_de_sada">\n` +
      fields.filter(f => s[f] !== '').map(f => `\t\t<SimpleData name="${f}">${_xmlEsc(s[f])}</SimpleData>\n`).join('') +
      `\t</SchemaData></ExtendedData>\n      <Point><coordinates>${Number(p.lng.toPrecision(15))},${Number(p.lat.toPrecision(15))}</coordinates></Point>\n  </Placemark>\n`;
  });
  return out + '</Folder>\n</Document></kml>\n';
}

// ─── DBF (dBase III, mesmos campos/larguras do modelo) ──────────────────────
const _DBF_FIELDS = [
  ['Ponto', 'C', 254, 0], ['Codigo', 'C', 254, 0],
  ['PrecL', 'N', 24, 15], ['PrecN', 'N', 24, 15], ['PrecVt', 'N', 24, 15],
  ['PRECHOR', 'N', 11, 3], ['PDOP', 'N', 24, 15], ['Sate', 'N', 10, 0],
  ['LAT', 'N', 21, 10], ['LONG', 'N', 21, 10],
  ['H_GEO', 'N', 24, 15], ['OND_GEO', 'N', 24, 15], ['H_ORTO', 'N', 11, 10]
];
function buildOaeDbf(points) {
  const enc = new TextEncoder();
  const recLen = 1 + _DBF_FIELDS.reduce((s, f) => s + f[2], 0);
  const hdrLen = 32 + 32 * _DBF_FIELDS.length + 1;
  const buf = new Uint8Array(hdrLen + recLen * points.length + 1);
  const dv = new DataView(buf.buffer);
  const now = new Date();
  buf[0] = 0x03; buf[1] = now.getFullYear() - 1900; buf[2] = now.getMonth() + 1; buf[3] = now.getDate();
  dv.setUint32(4, points.length, true); dv.setUint16(8, hdrLen, true); dv.setUint16(10, recLen, true);
  _DBF_FIELDS.forEach(([name, type, len, dec], i) => {
    const o = 32 + i * 32;
    enc.encode(name).forEach((b, j) => { buf[o + j] = b; });
    buf[o + 11] = type.charCodeAt(0); buf[o + 16] = len; buf[o + 17] = dec;
  });
  buf[hdrLen - 1] = 0x0D;
  const num = (v, len, dec) => {
    if (v == null || v === '' || !Number.isFinite(Number(v))) return ''.padStart(len, ' ');
    let s;
    for (let d = dec; d >= 0; d--) { s = Number(v).toFixed(d); if (s.length <= len) break; }  // como o GDAL: perde casas para caber
    return s.padStart(len, ' ');
  };
  points.forEach((p, r) => {
    let o = hdrLen + r * recLen;
    buf[o++] = 0x20;
    const vals = { Ponto: p.Ponto, Codigo: p.Codigo, PrecL: p.PrecL, PrecN: p.PrecN, PrecVt: p.PrecVt, PRECHOR: p.PRECHOR, PDOP: p.PDOP, Sate: p.Sate, LAT: p.lat, LONG: p.lng, H_GEO: p.H_GEO, OND_GEO: p.OND_GEO, H_ORTO: p.H_ORTO };
    _DBF_FIELDS.forEach(([name, type, len, dec]) => {
      let bytes;
      if (type === 'C') {
        const b = enc.encode(String(vals[name] ?? '')).slice(0, len);
        bytes = new Uint8Array(len).fill(0x20); bytes.set(b);
      } else bytes = enc.encode(num(vals[name], len, dec));
      buf.set(bytes, o); o += len;
    });
  });
  buf[buf.length - 1] = 0x1A;
  return buf;
}

// ─── SHP / SHX (pontos, UTM, coordenadas ao milímetro) ──────────────────────
function buildOaeShpShx(xy) {
  const n = xy.length;
  const shpLen = 100 + n * 28, shxLen = 100 + n * 8;
  const shp = new DataView(new ArrayBuffer(shpLen)), shx = new DataView(new ArrayBuffer(shxLen));
  const xs = xy.map(p => p[0]), ys = xy.map(p => p[1]);
  const bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  [[shp, shpLen], [shx, shxLen]].forEach(([dv, len]) => {
    dv.setInt32(0, 9994, false); dv.setInt32(24, len / 2, false);
    dv.setInt32(28, 1000, true); dv.setInt32(32, 1, true);
    bbox.forEach((v, i) => dv.setFloat64(36 + i * 8, v, true));
  });
  xy.forEach(([x, y], i) => {
    const o = 100 + i * 28;
    shp.setInt32(o, i + 1, false); shp.setInt32(o + 4, 10, false);
    shp.setInt32(o + 8, 1, true); shp.setFloat64(o + 12, x, true); shp.setFloat64(o + 20, y, true);
    shx.setInt32(100 + i * 8, o / 2, false); shx.setInt32(104 + i * 8, 10, false);
  });
  return { shp: new Uint8Array(shp.buffer), shx: new Uint8Array(shx.buffer), bbox };
}

// ─── PRJ (WKT ESRI, igual ao do modelo, com fuso/hemisfério do ponto) ───────
function buildOaePrj(zone, south) {
  return `PROJCS["SIRGAS_2000_UTM_Zone_${zone}${south ? 'S' : 'N'}",GEOGCS["GCS_SIRGAS_2000",DATUM["D_SIRGAS_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",${south ? '10000000.0' : '0.0'}],PARAMETER["Central_Meridian",${(-183 + 6 * zone).toFixed(1)}],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]`;
}

// ─── QMD (metadados do QGIS, vazio como no modelo) ──────────────────────────
const _OAE_QMD = `<!DOCTYPE qgis PUBLIC 'http://mrcc.com/qgis.dtd' 'SYSTEM'>
<qgis version="3.44.2-Solothurn">
  <identifier></identifier>
  <parentidentifier></parentidentifier>
  <language></language>
  <type></type>
  <title></title>
  <abstract></abstract>
  <links/>
  <dates/>
  <fees></fees>
  <encoding></encoding>
  <crs>
    <spatialrefsys nativeFormat="Wkt">
      <wkt></wkt>
      <proj4></proj4>
      <srsid>0</srsid>
      <srid>0</srid>
      <authid></authid>
      <description></description>
      <projectionacronym></projectionacronym>
      <ellipsoidacronym></ellipsoidacronym>
      <geographicflag>false</geographicflag>
    </spatialrefsys>
  </crs>
  <extent/>
</qgis>
`;

// ─── DXF (cabeçalho e rodapé copiados do modelo do QGIS/GDAL) ───────────────
let _dxfTemplate = null;
async function _loadDxfTemplate() {
  if (_dxfTemplate) return _dxfTemplate;
  const [h, t] = await Promise.all([
    fetch('./assets/oae/dxf_head.txt?v=51').then(r => { if (!r.ok) throw new Error('dxf_head'); return r.text(); }),
    fetch('./assets/oae/dxf_tail.txt?v=51').then(r => { if (!r.ok) throw new Error('dxf_tail'); return r.text(); })
  ]);
  _dxfTemplate = { head: h, tail: t };
  return _dxfTemplate;
}
function _dxfNum(v) { return String(Number(v.toPrecision(15))); }
async function buildOaeDxf(xy, bbox) {
  const tpl = await _loadDxfTemplate();
  const L = tpl.head.replace(/\r/g, '').split('\n');
  if (L[L.length - 1] === '') L.pop();
  const setAfter = (label, code, value, from = 0) => {
    const i = L.indexOf(label, from);
    if (i < 0) return -1;
    for (let j = i + 1; j < i + 20; j += 2) if (L[j].trim() === code) { L[j + 1] = value; return j; }
    return -1;
  };
  const iMin = L.indexOf('$EXTMIN'), iMax = L.indexOf('$EXTMAX');
  L[iMin + 2] = _dxfNum(bbox[0]); L[iMin + 4] = _dxfNum(bbox[1]);
  L[iMax + 2] = _dxfNum(bbox[2]); L[iMax + 4] = _dxfNum(bbox[3]);
  setAfter('$HANDSEED', '5', (0x20000 + xy.length).toString(16).toUpperCase().padStart(8, '0'));
  // Vista inicial centrada nos pontos (VPORT *Active: 12/22 = centro, 40 = altura).
  const vp = L.indexOf('*Active');
  if (vp > 0) {
    const h = Math.max(bbox[3] - bbox[1], bbox[2] - bbox[0]) * 1.2 || 10;
    setAfter('*Active', '12', _dxfNum((bbox[0] + bbox[2]) / 2), vp - 1);
    setAfter('*Active', '22', _dxfNum((bbox[1] + bbox[3]) / 2), vp - 1);
    const i40 = L.indexOf(' 40', vp); if (i40 > 0 && i40 < vp + 60) L[i40 + 1] = _dxfNum(h);
  }
  const ents = xy.map(([x, y], i) => ['  0', 'POINT', '  5', (0x20000 + i).toString(16).toUpperCase(), '100', 'AcDbEntity', '  8', '0', '100', 'AcDbPoint', ' 10', _dxfNum(x), ' 20', _dxfNum(y)].join('\n'));
  return L.join('\n') + '\n' + ents.join('\n') + '\n' + tpl.tail;
}

// ─── PACOTE ─────────────────────────────────────────────────────────────────
// points: [{Ponto, Codigo, lat, lng, PrecL, PrecN, PrecVt, PRECHOR, PDOP, Sate, H_GEO, OND_GEO, H_ORTO}]
async function buildOaeDeliverablesZip(baseName, points) {
  const zone = utmZoneFor(points[0].lng), south = points[0].lat < 0;
  const xy = points.map(p => {
    const u = geoToUtm(p.lat, p.lng, zone, south);
    return [Math.round(u.E * 1000) / 1000, Math.round(u.N * 1000) / 1000];
  });
  const { shp, shx, bbox } = buildOaeShpShx(xy);
  const files = [
    ['cpg', new Blob(['UTF-8'])],
    ['csv', new Blob([buildOaeCsv(points)], { type: 'text/csv' })],
    ['dbf', new Blob([buildOaeDbf(points)])],
    ['dxf', new Blob([await buildOaeDxf(xy, bbox)])],
    ['kml', new Blob([buildOaeKml(points)])],
    ['prj', new Blob([buildOaePrj(zone, south)])],
    ['qmd', new Blob([_OAE_QMD])],
    ['shp', new Blob([shp])],
    ['shx', new Blob([shx])]
  ];
  const entries = [];
  for (const [ext, blob] of files) {
    entries.push({ name: `${baseName}.${ext}`, blob, crc: await _crc32Blob(blob) });
  }
  return { zip: _buildStoreZip(entries), zone, south };
}
