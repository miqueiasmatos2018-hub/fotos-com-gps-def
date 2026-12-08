# Gera current.csv a partir da aba PL001_V10 do plano logístico (mesmas 18 colunas e formato)
import openpyxl, csv, sys, datetime
src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
rows = list(wb['PL001_V10'].iter_rows(values_only=True))
h = [str(c) if c is not None else '' for c in rows[0]]
ix = {c: i for i, c in enumerate(h) if c}
HDR = ['codigo_SGO','Identificacao_OAE','UF','Rodovia_(BR)','km','Extensao_(m)','Largura_(m)','Tipo_Estrutura','Latitude','Longitude','Nota_Atual_SGO_(2021)','Visita_SR_(Data_Realizada)','Data_Inspecao_Realizada','Visita_na_OAE','Faixa_Extensao_OAE','Corredor','Obs.:','Tipo_Inspecao ']
QUOTED = {'km','Extensao_(m)','Largura_(m)','Nota_Atual_SGO_(2021)'}   # como no current.csv original
def fmt(col, v):
    if v is None: return ''
    if isinstance(v, datetime.datetime): return v.strftime('%d/%m/%Y')
    if isinstance(v, float) and col in ('Latitude', 'Longitude'): return repr(v)
    if isinstance(v, float):
        s = '%.10g' % v
        return s.replace('.', ',') if col in QUOTED else s
    if isinstance(v, str) and col in ('Latitude', 'Longitude'): return v.strip().replace(',', '.')
    return str(v).strip()
n = skipped = 0
with open(out, 'w', encoding='utf-8', newline='') as f:
    f.write(','.join(HDR) + '\n')
    for r in rows[1:]:
        if r[ix['codigo_SGO']] in (None, ''): skipped += 1; continue
        cells = []
        for col in HDR:
            v = fmt(col, r[ix[col]] if ix.get(col) is not None and ix[col] < len(r) else None)
            need = col in QUOTED and v != '' or any(c in v for c in ',"\n')
            cells.append('"' + v.replace('"', '""') + '"' if need else v)
        f.write(','.join(cells) + '\n'); n += 1
print('linhas', n, 'ignoradas', skipped)
