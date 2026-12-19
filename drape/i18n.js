// UI language (en / ko). Choice: ?lang=ko|en, else saved choice, else browser language.
// Elements: data-i18n="key" sets textContent, data-i18n-html="key" sets innerHTML.
const DICT = {
  en: {
    title: 'Prepreg Draping Simulator',
    h1: '① Prepreg Draping Simulator',
    lang: 'Language',
    mold: 'Mold',
    sheet: 'Sheet',
    size: 'Size U × V (mm)',
    centre: 'Sheet centre X, Y (mm)',
    angle: 'Fiber orientation (°)',
    spacing: 'Grid spacing (mm)',
    material: 'Material',
    materialRef: 'Partner data (2026-12-18; some values from similar materials)',
    gsm: 'Areal density (g/m²)',
    thick: 'Ply thickness (mm)',
    lock: 'Max (locking) shear angle (°)',
    bend: 'Bending stiffness D (N·mm)',
    gt: 'Shear stiffness Gt (N/mm)',
    mu: 'Mold friction coefficient μ',
    hyp: 'hypothesis',
    materialNote: 'Source: material data from the project partner (2026-12-18); the partner notes some values are references for similar materials, not the exact product. Thickness 0.045 mm, max shear angle 0.403 rad (23.1°), friction 0.202 ± 0.011. Shear stiffness Gt = G × thickness, region 1 (0.134 MPa, 0–4.3°): 0.134 × 0.045 = 0.00603 N/mm. The model uses one linear shear stiffness up to the locking angle, so regions 2 (0.0201 MPa) and 3 (0.0478 MPa) are not used. Hypotheses: bending 473.34 N·mm² divided by an assumed 25 mm specimen width = 18.93 N·mm; areal density 645 g/m² is still the earlier 0.4 mm reference material (no data received); fibers effectively inextensible (Et 15000 N/mm).',
    process: 'Process: hand layup',
    startMode: 'Press start',
    startDeepest: 'Deepest point first',
    startCentre: 'Sheet centre',
    press: 'Hand pressure (kPa)',
    front: 'Pressed-area growth speed (mm/s)',
    processNote: 'Pressing starts at the deepest point under the sheet (user-specified) and is simplified as a pressed area growing as a circle from there. Holes narrower than about 30 mm and small notches at the mold edge are ignored when finding the deepest point.',
    run: 'Run',
    start: '▶ Start', pause: '❚❚ Pause', reset: '↺ Reset', save: 'Save result JSON',
    color: 'Color',
    colShear: 'Shear angle (fiber angle change)', colGap: 'Gap to mold (mm)', colStrain: 'Fiber strain', colNone: 'Plain carbon',
    regions: 'Mold region colors (Phase 1)',
    fibers: 'Fiber direction lines',
    disclaimer: 'All values are for demonstration. Until measured material properties are available, results are hypotheses for qualitative comparison only.',
    loadingMold: 'Loading mold…',
    startDeep: 'Press start (deepest): x {x}, y {y}, z {z} mm',
    startCtr: 'Press start: sheet centre',
    legShear: 'Shear angle |γ| (°)', legGap: 'Gap to mold (mm), over-mold area', legStrain: 'Fiber strain (%)', lockTag: ' (lock)',
    stats: 'Time {t} s · nodes {n}<br>Max shear angle <b>{shear}°</b> (lock {lock}°)<br>Area at lock (wrinkle risk) <b>{locked}%</b><br>Over-mold area with gap &gt;1.5 mm (bridging) <b>{gap}%</b><br>Max sheet-edge draw-in <b>{drawIn} mm</b><br>Max fiber strain (numerical error) {strain}%',
    loading: 'Loading {id}… (first load can take up to a minute)',
    error: 'Error: ',
    moldInfo: '{label}Mold {x} × {y} × {z} mm, depth range {d} mm (1 file unit = {s} mm)',
    noMolds: 'No STL files in the data/molds folder.',
    noServer: 'Cannot reach the server. Do not open index.html directly; start the server with run.command (Mac) and go to <b>http://localhost:8701</b>.',
    shape: 'Sheet shape', shapePattern: 'Flat pattern (simulator ②)', shapeRect: 'Rectangle', patK: 'Pattern: number of cuts',
    patInfo: 'Pattern {w} × {h} mm, {n} cuts ({d} darts, {s} slits), flattening p95 strain {p95}%. Placed on the mold by a rigid fit; fibres follow the pattern 0/90° grid. Cut lines separate the sheet.',
    patNone: 'No flat pattern for this mold: rectangle sheet.',
    fromFP: 'Sheet = flat pattern from simulator ② ({id}, {k} cuts). Press ▶ Start to test it.',
    toFP: '② Open this mold in the flat pattern simulator',
    grpExample: 'Example molds (pocket)', grpPLA: 'Real molds: PLA series', grpComplex: 'Real molds: complex (Ti/STS) series',
  },
  ko: {
    title: '프리프레그 드레이핑 시뮬레이터',
    h1: '① 프리프레그 드레이핑 시뮬레이터',
    lang: '언어',
    mold: '몰드',
    sheet: '시트',
    size: '크기 U × V (mm)',
    centre: '시트 중심 X, Y (mm)',
    angle: '섬유 방향 (°)',
    spacing: '격자 간격 (mm)',
    material: '소재',
    materialRef: '협력사 제공 물성 (2026-12-18, 일부 유사 소재 참고값)',
    gsm: '면밀도 (g/m²)',
    thick: '플라이 두께 (mm)',
    lock: '최대(잠금) 전단각 (°)',
    bend: '굽힘 강성 D (N·mm)',
    gt: '전단 강성 Gt (N/mm)',
    mu: '몰드 마찰계수 μ',
    hyp: '가설',
    materialNote: '출처: 협력사 제공 물성 (2026-12-18). 사용 제품과 정확히 일치하지 않는 유사 소재 참고값이 일부 포함됨. 두께 0.045 mm, 최대 전단각 0.403 rad (23.1°), 마찰계수 0.202 ± 0.011. 전단 강성 Gt = G × 두께, Region 1 (0.134 MPa, 0~4.3°) 기준 0.134 × 0.045 = 0.00603 N/mm. 모델은 잠금각까지 한 값의 선형 전단 강성을 쓰므로 Region 2 (0.0201 MPa), 3 (0.0478 MPa)은 쓰지 않음. 가설: 굽힘 473.34 N·mm²를 시편 폭 25 mm로 가정해 나눈 18.93 N·mm, 면밀도 645 g/m²는 받은 값이 없어 이전 0.4 mm 기준 소재 값 유지, 섬유 방향은 사실상 늘지 않음(Et 15000 N/mm).',
    process: '공정: 손 적층',
    startMode: '누르기 시작점',
    startDeepest: '가장 깊은 곳부터',
    startCentre: '시트 중앙',
    press: '손 누름 압력 (kPa)',
    front: '누름 영역 확장 속도 (mm/s)',
    processNote: '시트 아래에서 가장 깊은 곳부터 눌러 붙이며(사용자 지정), 그 점에서 원형으로 넓어지는 누름 영역으로 단순화했습니다. 가장 깊은 곳을 찾을 때 폭 약 30 mm보다 좁은 구멍과 몰드 가장자리의 작은 노치는 제외합니다.',
    run: '실행',
    start: '▶ 시작', pause: '❚❚ 일시정지', reset: '↺ 초기화', save: '결과 JSON 저장',
    color: '색상',
    colShear: '전단각 (섬유 각도 변화)', colGap: '몰드와의 틈 (mm)', colStrain: '섬유 변형률', colNone: '카본 단색',
    regions: '몰드 영역 색상 (Phase 1)',
    fibers: '섬유 방향선',
    disclaimer: '모든 수치는 데모용입니다. 소재 물성 측정값이 들어오기 전까지 결과는 정성적 비교용 가설입니다.',
    loadingMold: '몰드 불러오는 중…',
    startDeep: '누르기 시작점(가장 깊은 곳): x {x}, y {y}, z {z} mm',
    startCtr: '누르기 시작점: 시트 중앙',
    legShear: '전단각 |γ| (°)', legGap: '몰드와의 틈 (mm), 몰드 위 영역', legStrain: '섬유 변형률 (%)', lockTag: ' (잠금)',
    stats: '시간 {t} s · 노드 {n}<br>최대 전단각 <b>{shear}°</b> (잠금 {lock}°)<br>잠금 도달 면적(주름 위험) <b>{locked}%</b><br>몰드 위에서 틈 &gt;1.5 mm 면적(브리징) <b>{gap}%</b><br>시트 가장자리 최대 끌려들어감 <b>{drawIn} mm</b><br>최대 섬유 변형률(수치 오차) {strain}%',
    loading: '{id} 불러오는 중… (처음에는 최대 1분 걸릴 수 있음)',
    error: '오류: ',
    moldInfo: '{label}몰드 {x} × {y} × {z} mm, 깊이 범위 {d} mm (파일 1단위 = {s} mm)',
    noMolds: 'data/molds 폴더에 STL 파일이 없습니다.',
    noServer: '서버에 연결되지 않았습니다. index.html을 직접 열지 말고, run.command(맥)로 서버를 켠 뒤 <b>http://localhost:8701</b> 로 접속하세요.',
    shape: '시트 모양', shapePattern: '전개도 (시뮬레이터 ②)', shapeRect: '직사각형', patK: '전개도: 절개 수',
    patInfo: '전개도 {w} × {h} mm, 절개 {n}개 (다트 {d}, 슬릿 {s}), 전개 p95 변형률 {p95}%. 강체 정합으로 몰드 위에 배치하고 섬유는 전개도의 0/90° 격자를 따릅니다. 절개선에서 시트가 분리됩니다.',
    patNone: '이 몰드는 전개도가 없어 직사각형 시트를 씁니다.',
    fromFP: '시트 = 시뮬레이터 ②에서 가져온 전개도 ({id}, 절개 {k}개). ▶ 시작을 눌러 테스트하세요.',
    toFP: '② 이 몰드를 전개도 시뮬레이터에서 보기',
    grpExample: '예시 몰드 (포켓)', grpPLA: '실제 몰드: PLA 시리즈', grpComplex: '실제 몰드: complex (Ti/STS) 시리즈',
  },
};

const q = new URLSearchParams(location.search).get('lang');
export let LANG = (q && DICT[q]) ? q : (localStorage.getItem('prepreg-lang') || (navigator.language || 'en').slice(0, 2));
if (!DICT[LANG]) LANG = 'en';

export function t(key, vars = {}) {
  const s = (DICT[LANG] && DICT[LANG][key]) ?? DICT.en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));
}

export function applyI18n(root = document) {
  document.documentElement.lang = LANG;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.dataset.i18nHtml);
  if (DICT[LANG].title) document.title = t('title');
}

export function setLang(l, onChange) {
  if (!DICT[l]) return;
  LANG = l; localStorage.setItem('prepreg-lang', l); applyI18n(); if (onChange) onChange();
}
