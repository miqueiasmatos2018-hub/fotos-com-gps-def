# Gera snv_base.json: trechos SNV simplificados + sedes projetadas por BR + UL das OAEs
import csv, json, math, sys, collections
import openpyxl
csv.field_size_limit(10**9)
SNV, SEDES, CAPS, XLSX, OUT = sys.argv[1:6]
TOL = 0.00008      # ~9 m (Douglas-Peucker)
SCALE = 1e5        # 5 casas decimais (~1 m)
SEDE_MAX_KM = 5.0
CAP_MAX_KM = 10.0

def parse_ml(g):
    g = g[g.index('(') + 1:-1]
    return [[tuple(map(float, xy.split())) for xy in p.strip('()').split(', ')] for p in g.split('), (')]

def dp(pts, tol):
    if len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]; bx, by = pts[b]
        dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
        best, bi = -1, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if L == 0: d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > best: best, bi = d, i
        if best > tol * tol:
            keep[bi] = True; stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]

def km_xy(lat0):
    return 111.32 * math.cos(math.radians(lat0)), 110.57

def project(pts, lng, lat):
    """distância (km) do ponto à polilinha e fração ao longo dela"""
    kx, ky = km_xy(lat)
    best = (1e18, 0.0); acc = 0.0; total = 0.0; segl = []
    for i in range(len(pts) - 1):
        (x1, y1), (x2, y2) = pts[i], pts[i + 1]
        l = math.hypot((x2 - x1) * kx, (y2 - y1) * ky); segl.append(l); total += l
    for i in range(len(pts) - 1):
        (x1, y1), (x2, y2) = pts[i], pts[i + 1]
        ax, ay = (x1 - lng) * kx, (y1 - lat) * ky
        bx, by = (x2 - lng) * kx, (y2 - lat) * ky
        dx, dy = bx - ax, by - ay; L = dx * dx + dy * dy
        t = 0 if L == 0 else max(0, min(1, -(ax * dx + ay * dy) / L))
        d = math.hypot(ax + t * dx, ay + t * dy)
        if d < best[0]: best = (d, (acc + t * segl[i]) / total if total else 0)
        acc += segl[i]
    return best

segs = []; uls = []; ul_ix = {}
bseg = collections.defaultdict(list)   # (br, uf) -> [(kmi, kmf, pts)]
for row in csv.DictReader(open(SNV, encoding='utf-8')):
    parts = parse_ml(row['geom'])
    pts = [p for part in parts for p in part]
    simp = dp(pts, TOL)
    ul = row['Unidade_Local'].strip()
    if ul not in ul_ix: ul_ix[ul] = len(uls); uls.append(ul)
    kmi, kmf = float(row['Quilometragem_Inicio'] or 0), float(row['Quilometragem_Fim'] or 0)
    q = [(round(x * SCALE), round(y * SCALE)) for x, y in simp]
    flat = [q[0][0], q[0][1]]
    for (x0, y0), (x1, y1) in zip(q, q[1:]): flat += [x1 - x0, y1 - y0]
    segs.append([row['Codigo_BR'], row['Unidade_Federacao'], row['Sigla_Tipo_Trecho'], row['Codigo_SNV'], kmi, kmf, ul_ix[ul], flat])
    if row['Sigla_Tipo_Trecho'] == 'B':
        bseg[(row['Codigo_BR'], row['Unidade_Federacao'])].append((kmi, kmf, simp))

# adjacência entre UFs de uma mesma BR (pelas pontas dos trechos B)
def dkm(a, b):
    kx, ky = km_xy(a[1]); return math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky)
ends = {}
for k, l in bseg.items():
    l.sort(key=lambda s: s[0])
    ends[k] = (l[0][2][0], l[-1][2][-1])   # ponto no km mínimo, ponto no km máximo
adj = {}
for (br, uf), (s, e) in ends.items():
    rec = {}
    for side, pt in (('ini', s), ('fim', e)):
        best = None
        for (br2, uf2), (s2, e2) in ends.items():
            if br2 != br or uf2 == uf: continue
            for side2, pt2 in (('ini', s2), ('fim', e2)):
                d = dkm(pt, pt2)
                if d < 3 and (best is None or d < best[0]): best = (d, uf2, side2)
        if best: rec[side] = [best[1], best[2]]
    if rec: adj[f'{br}|{uf}'] = rec

# sedes + capitais
def read_points(path, name_col, extra=None):
    out = []
    for r in csv.DictReader(open(path, encoding='utf-8')):
        g = r['geom']; xy = g[g.index('((') + 2:g.index(')')].split()
        out.append((r[name_col].strip(), float(xy[0]), float(xy[1]), extra))
    return out
cities = read_points(SEDES, 'Nome_Sede') + read_points(CAPS, 'Nome', 'cap')
sedes_br = collections.defaultdict(list)
for name, lng, lat, cap in cities:
    maxd = CAP_MAX_KM if cap else SEDE_MAX_KM
    best_by_br = {}
    for (br, uf), l in bseg.items():
        for kmi, kmf, pts in l:
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            if lng < min(xs) - 0.1 or lng > max(xs) + 0.1 or lat < min(ys) - 0.1 or lat > max(ys) + 0.1: continue
            d, f = project(pts, lng, lat)
            if d <= maxd and (br not in best_by_br or d < best_by_br[br][0]):
                best_by_br[br] = (d, uf, round(kmi + (kmf - kmi) * f, 2))
    for br, (d, uf, km) in best_by_br.items():
        sedes_br[br].append([name, uf, km, round(d, 2), round(lat, 5), round(lng, 5), 1 if cap else 0])

# UL das OAEs (BASE_COLEP, coluna ul -> ul2 se vazia)
wb = openpyxl.load_workbook(XLSX, read_only=True, data_only=True)
rows = list(wb['BASE_COLEP'].iter_rows(values_only=True))
h = [str(c).strip() if c else '' for c in rows[0]]; ix = {c: i for i, c in enumerate(h) if c}
def clean(v):
    v = '' if v is None else str(v).strip()
    return '' if v in ('-', '#N/A') else v
oae_ul = []
for r in rows[1:]:
    cod = clean(r[ix['Código']]); ul = clean(r[ix['ul']]) or clean(r[ix['ul2']])
    try: lat = float(str(r[ix['Latitude']]).replace(',', '.')); lng = float(str(r[ix['Longitude']]).replace(',', '.'))
    except: lat = lng = None
    if cod and ul: oae_ul.append([cod, ul, None if lat is None else round(lat, 6), None if lng is None else round(lng, 6)])

out = {'versao': segs[0] and '202610A', 'scale': SCALE, 'uls': uls, 'segs': segs, 'adj': adj,
       'sedes': dict(sedes_br), 'oaeUl': oae_ul,
       'cidades': [[n, round(la, 5), round(lo, 5), 1 if c else 0] for n, lo, la, c in cities]}
json.dump(out, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('segs', len(segs), 'pts', sum(len(s[7]) // 2 for s in segs), 'brs com sedes', len(sedes_br),
      'sedes atribuidas', sum(len(v) for v in sedes_br.values()), 'oaeUl', len(oae_ul), 'adj', len(adj))
