# Extrai do egm96-universal (MIT) o recorte do Brasil da grade EGM96 15' -> js/28-geoide-egm96.js
import re, base64, struct, sys, math
src, out = sys.argv[1], sys.argv[2]
txt = open(src, encoding='utf-8').read()
data = base64.b64decode(re.search(r'var data = "([A-Za-z0-9+/=]+)"', txt).group(1))
NR, NC, STEP = 721, 1440, 0.25
def val(r, c): return struct.unpack_from('>h', data, (r * NC + c) * 2)[0]
LAT_N, LAT_S, LON_W, LON_E = 6.0, -34.5, -74.5, -28.0
r0, r1 = int((90 - LAT_N) / STEP), int(math.ceil((90 - LAT_S) / STEP))
c0, c1 = int((LON_W % 360) / STEP), int(math.ceil((LON_E % 360) / STEP))
rows = r1 - r0 + 1; cols = c1 - c0 + 1
buf = bytearray()
for r in range(r0, r1 + 1):
    for c in range(c0, c1 + 1):
        buf += struct.pack('<h', val(r, c))
def bil(lat, lon):
    lon %= 360; tr = int((90 - lat) / STEP); lc = int(lon / STEP)
    y = ((90 - tr * STEP) - lat) / STEP; x = (lon - lc * STEP) / STEP
    tl, tr_, bl, br = val(tr, lc), val(tr, lc + 1), val(tr + 1, lc), val(tr + 1, lc + 1)
    return ((tl + (tr_ - tl) * x) * (1 - y) + (bl + (br - bl) * x) * y) / 100
print('teste -7.5736,-63.1113:', round(bil(-7.5736, -63.1113), 3), '| -5.4135,-38.2730:', round(bil(-5.4135, -38.2730), 3))
js = f"""// ==========================================================================
// 28-geoide-egm96.js  (gerado por scripts/build_geoid.py -- não editar)
// Ondulação geoidal EGM96 (grade 15') recortada para o Brasil, em cm.
// Fonte: egm96-universal (MIT, Nicolas Vanhoren), dados NGA/NASA EGM96.
// Precisão típica ~0,5-1 m em relação ao MAPGEO2015 do IBGE.
// ==========================================================================
const _GEOIDE = {{ latN: {LAT_N}, lonW: {LON_W}, step: {STEP}, rows: {rows}, cols: {cols},
  data: "{base64.b64encode(bytes(buf)).decode()}" }};
let _geoideGrid = null;
function geoideEgm96(lat, lng) {{
  const G = _GEOIDE;
  if (!_geoideGrid) {{
    const bin = atob(G.data), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    _geoideGrid = new DataView(u8.buffer);
  }}
  const y = (G.latN - lat) / G.step, x = (lng - G.lonW) / G.step;
  const r = Math.floor(y), c = Math.floor(x);
  if (r < 0 || c < 0 || r >= G.rows - 1 || c >= G.cols - 1) return null;
  const v = (rr, cc) => _geoideGrid.getInt16((rr * G.cols + cc) * 2, true) / 100;
  const fy = y - r, fx = x - c;
  const top = v(r, c) + (v(r, c + 1) - v(r, c)) * fx;
  const bot = v(r + 1, c) + (v(r + 1, c + 1) - v(r + 1, c)) * fx;
  return top + (bot - top) * fy;
}}
"""
open(out, 'w', encoding='utf-8').write(js)
print('linhas', rows, 'colunas', cols, 'bytes js', len(js))
