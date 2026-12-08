# Fotos-com-GPS-TESTES
## Bases de dados

- `current.csv` — OAEs do mapa. Gerado da aba **PL001_V10** do plano logístico:
  `python3 scripts/build_current.py PLANO_LOGISTICO.xlsx current.csv`
- `snv_base.json` — SNV 202610A simplificado (Unidade Local, Código SNV de reserva),
  sedes municipais + capitais por BR (Cidade Antes/Depois) e a coluna `ul` da BASE_COLEP:
  `python3 scripts/build_snv.py vw_snv_rod.csv vw_sedes_municipais.csv vw_capitais.csv PLANO_LOGISTICO.xlsx snv_base.json`
  (requer `openpyxl`).

## Aparência

Os botões no canto do cabeçalho alternam o **modo claro / escuro** e a posição das **abas (topo / lateral)**.
A escolha fica salva no navegador. Cores e layout desses modos estão em `theme.css`
(tokens no topo do arquivo); `js/00-ui-prefs.js` aplica a preferência antes de a página aparecer.

## Criar OAE e entregáveis (aba Pontos)

"Criar OAE" gera LE/LD início, apoios (pelos vãos) e LE/LD final a partir do clique no LE início.
"Exportar entregáveis" monta um `.zip` por OAE com `cpg, csv, dbf, dxf, kml, prj, qmd, shp, shx`
no padrão do modelo `03_ENTREGAVEIS` (SIRGAS 2000 / UTM, fuso automático). O cabeçalho e o rodapé
do DXF ficam em `assets/oae/`.

Altitudes automáticas: terreno pelo MDE Copernicus GLO-90 (API Open-Meteo, uso não comercial gratuito;
atribuição: Copernicus DEM / Open-Meteo) e ondulação geoidal pela grade EGM96 embutida em
`js/28-geoide-egm96.js` (gerada por `scripts/build_geoid.py` a partir do pacote `egm96-universal`, MIT).
