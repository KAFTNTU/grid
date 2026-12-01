(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const projects = window.GridProjects;
  const els = {
    video: $('video'), overlay: $('overlay'), analysisCanvas: $('analysisCanvas'), cameraFrame: $('cameraFrame'),
    cameraPlaceholder: $('cameraPlaceholder'),
    startCameraBtn: $('startCameraBtn'), currentPoint: $('currentPoint'), dockPoint: $('dockPoint'),
    laserStatus: $('laserStatus'), rowsInput: $('rowsInput'), colsInput: $('colsInput'),
    antennaWidthMm: $('antennaWidthMm'), antennaHeightMm: $('antennaHeightMm'), gridPitchInfo: $('gridPitchInfo'),
    addFigureBtn: $('addFigureBtn'), shapeMenu: $('shapeMenu'), rectShapeBtn: $('rectShapeBtn'), circleShapeBtn: $('circleShapeBtn'), ellipseShapeBtn: $('ellipseShapeBtn'), figureLockInput: $('figureLockInput'), fullscreenBtn: $('fullscreenBtn'), antennaColorInput: $('antennaColorInput'),
    laserMode: $('laserMode'), laserThreshold: $('laserThreshold'), thresholdValue: $('thresholdValue'),
    captureRadiusInput: $('captureRadiusInput'), captureRadiusValue: $('captureRadiusValue'), showCaptureRadiusInput: $('showCaptureRadiusInput'),
    confirmPointBtn: $('confirmPointBtn'), gridCount: $('gridCount'), progressText: $('progressText'),
    showLinesInput: $('showLinesInput'), showLabelsInput: $('showLabelsInput'), autoCaptureToggle: $('autoCaptureToggle'), clipGridInput: $('clipGridInput'), toast: $('toast'),
  };

  const ctx = els.overlay.getContext('2d');
  const aCtx = els.analysisCanvas.getContext('2d', { willReadFrequently: true });

  const state = {
    stream: null,
    mirrorCamera: loadJSON('tn_mirror_camera', false) === true,
    running: false,
    shape: 'circle',
    showLines: loadJSON('tn_show_lines', true),
    showLabels: loadJSON('tn_show_labels_v2', false),
    autoCapture: false,
    clipGridToShape: false,
    captureRadiusScale: loadJSON('tn_capture_radius_scale_v1', 2.5),
    showCaptureRadius: loadJSON('tn_show_capture_radius_v1', false),
    calibration: [],
    calibrated: false,
    figureLocked: false,
    figure: null,
    anchors: [],
    anchorTemplates: [],
    grid: [],
    active: null,
    activeSeenAt: 0,
    laserCandidate: null,
    laserCandidateSince: 0,
    laserCandidateSeenAt: 0,
    lastAutoCaptureAt: 0,
    laser: null,
    done: new Set(),
    lastAnalysisAt: 0,
    lastTrackAt: 0,
    lastContourAt: 0,
    toastTimer: null,
    pointerEdit: null,
    cvPrevGray: null,
    cvPrevPoints: null,
    cvFeatureMode: false,
    antennaColor: null,
    kalman: null
  };
  let lastGridSizeKey = '';
  // Leica acquisition: fail closed; a visual hit alone is never a measured XYZ.
  const station = { tested:false, busy:false, armed:false, bg:null, epoch:0, request:null, reason:'', lastFrame:-1, lastFrameAt:0, dwell:null, lastSpot:null, mustMove:false, dataView:'xyz', records:[], logs:[] };
  const stationIsLeica=()=> $('stationMode').value==='leica';
  const gridKey=()=> [state.shape,getGridSize().rows,getGridSize().cols,Number(state.clipGridToShape),els.antennaWidthMm.value,els.antennaHeightMm.value].join('|');
  const recordsHere=()=>station.records.filter(r=>r.grid===gridKey());
  const visibleRecords=()=>station.records.filter(r=>r.source==='interval'||r.grid===gridKey());
  const interval = { active: false, timer: null, generation: 0, period: 3000 };
  const isDone=id=>{if(!stationIsLeica())return state.done.has(id);const key=gridKey();return station.records.some(r=>r.grid===key&&r.id===id);};
  const dwellMs=()=>1000*Math.max(0.2,Math.min(10,Number($('autoDwell').value)||0.25));
  const endmark=()=> $('serialEnding').value==='cr'?'\r':'\r\n';
  function stationLog(type,msg){station.logs.push(`${new Date().toLocaleTimeString()} [${type}] ${msg}`);station.logs=station.logs.slice(-120);$('serialLog').textContent=station.logs.join('\n');$('serialLog').scrollTop=$('serialLog').scrollHeight;}
  const serial=new Leica.SerialLink(stationLog, status=>{stopInterval();station.tested=false;disarm('Підключення змінено. Потрібен тест XYZ.'); if(status==='fault')station.reason='Помилка COM. Перепідключіть порт.'; renderStation();});
  function disarm(reason,dropBg=false){station.armed=false;station.epoch++;station.dwell=null;station.lastSpot=null;station.mustMove=false;if(dropBg)station.bg=null;if(station.request)station.request.valid=false;state.autoCapture=false;clearLaserCandidate();if(reason)station.reason=reason;}
  function invalidateGeometry(){disarm('',true);renderStation();}
  function autoReady(){return stationIsLeica()&&serial.ready&&station.tested&&state.running&&state.calibrated&&state.figureLocked&&station.bg&&els.laserMode.value==='red'&&!document.hidden;}
  function renderStation(){
    const leica=stationIsLeica(),connected=!!serial.port, status=$('serialStatus');status.textContent=serial.fault?'Помилка COM':serial.ready?(station.tested?'COM · XYZ перевірено':'COM підключено'):'Не підключено';status.className='pill '+(serial.fault?'error':serial.ready&&station.tested?'success':'warn');
    $('serialConnect').disabled=connected||serial.opening||!leica;$('serialDisconnect').disabled=!connected;$('serialTest').disabled=!serial.ready||station.busy||!leica;$('remoteMeasure').disabled=!leica||!serial.ready||!station.tested||station.busy||!state.active||!state.laser||isDone(state.active.id);$('laserBackground').disabled=station.busy||!state.running||!state.figureLocked;
    for(const id of ['serialBaud','serialBits','serialParity','serialStop','serialEnding','serialFlow'])$(id).disabled=connected||serial.opening;
    $('stationMode').disabled=station.busy||interval.active;
    $('serialCommand').disabled=station.busy||interval.active;
    $('clearXYZ').disabled=station.busy||interval.active;
    $('serialTest').disabled||=interval.active;
    $('remoteMeasure').disabled||=interval.active;
    els.autoCaptureToggle.disabled=interval.active||(stationIsLeica()&&!serial.ready);
    els.autoCaptureToggle.textContent=state.autoCapture?'Стоп · автовимір точки':'Автовимір точки';
    els.autoCaptureToggle.setAttribute('aria-pressed',String(state.autoCapture));
    els.autoCaptureToggle.classList.toggle('active',state.autoCapture);
    $('autoSafety').textContent=station.busy?'Вимірювання…':station.reason;
    const count = visibleRecords().length;
    $('activeProject').disabled = station.busy || interval.active;
    $('newProject').disabled = $('activeProject').disabled;
    $('exportXYZ').disabled = count === 0;
    $('exportGSI').disabled = count === 0;
    $('fitMeasuredSurface').disabled = count < 6;
    renderInterval();
  }
  function renderRecords(){
    const list=visibleRecords();
    $('xyzCount').textContent=String(list.length);
    $('xyzRows').replaceChildren();
    $('rawRows').replaceChildren();
    for(const r of list.slice().reverse()){
      const tr=document.createElement('tr');
      for(const v of [r.id,r.x.toFixed(4),r.y.toFixed(4),r.z.toFixed(4),new Date(r.time).toLocaleTimeString()]){
        const td=document.createElement('td');td.textContent=v;tr.append(td);
      }
      const actionCell=document.createElement('td'),removeButton=document.createElement('button');
      removeButton.textContent='↺';removeButton.title='Видалити вимірювання для повторного знімання';
      removeButton.addEventListener('click',()=>{
        if(station.busy||interval.active||!confirm(`Видалити ${r.id} для повторного вимірювання?`))return;
        disarm('Запис видалено. Увімкніть авто повторно.');
        station.records=station.records.filter(value=>value!==r);persistRecords();renderRecords();updateUI();
      });
      actionCell.append(removeButton);tr.append(actionCell);$('xyzRows').append(tr);

      const rawTr=document.createElement('tr');
      for(const value of [r.id,new Date(r.time).toLocaleTimeString(),r.raw||'—']){
        const td=document.createElement('td');td.textContent=value;
        if(value===r.raw){td.className='gsi-raw-cell';}
        rawTr.append(td);
      }
      $('rawRows').append(rawTr);
    }
    const showRaw=station.dataView==='gsi';
    $('xyzTableWrap').classList.toggle('hidden',showRaw);
    $('rawTableWrap').classList.toggle('hidden',!showRaw);
    $('showXYZData').setAttribute('aria-pressed',String(!showRaw));
    $('showRawGSI').setAttribute('aria-pressed',String(showRaw));
    $('showXYZData').classList.toggle('primary',!showRaw);
    $('showXYZData').classList.toggle('ghost',showRaw);
    $('showRawGSI').classList.toggle('primary',showRaw);
    $('showRawGSI').classList.toggle('ghost',!showRaw);
    renderStation();
  }
  function persistRecords(){localStorage.setItem(projects.key('tn_leica_records_v1'),JSON.stringify(station.records));}
  function setXYZ(r,label){$('lastXYZ').textContent=`${label}: E ${r.x.toFixed(4)} · N ${r.y.toFixed(4)} · H ${r.z.toFixed(4)} м`;}
  async function testStation(){if(interval.active||station.busy||!serial.ready)return;disarm('Тест без запису');station.tested=false;station.busy=true;renderStation();try{const r=await serial.measure($('serialCommand').value.trim(),endmark());station.tested=true;setXYZ(r,'Тест');station.reason='Тест XYZ успішний.';}catch(e){station.reason=e.message;stationLog('ERR',e.message);}finally{station.busy=false;renderStation();updateStatus();}}
  function validateLive(req,laser,candidate,ts){if(!req||!req.valid)return;if(!laser||!candidate||candidate.id!==req.id||Math.hypot(laser.x-req.x,laser.y-req.y)>req.tolerance||Math.hypot(candidate.x-req.gx,candidate.y-req.gy)>req.tolerance){req.valid=false;station.reason='Лазер або сітка змістилися під час вимірювання.';}req.last=ts;}
  async function measurePoint(automatic=false){
    if(interval.active||station.busy||!serial.ready||!station.tested||!state.running||!state.figureLocked||!state.active||!state.laser||document.hidden||performance.now()-station.lastFrameAt>450||isDone(state.active.id))return false;
    if(automatic&&!autoReady())return false;
    const p=state.active,l=state.laser,req={id:p.id,grid:gridKey(),row:p.row,col:p.col,x:l.x,y:l.y,gx:p.x,gy:p.y,tolerance:Math.max(2,Math.min(6,p.captureRadius*.45)),valid:true,epoch:station.epoch,last:station.lastFrameAt};
    station.request=req;station.busy=true;station.mustMove=true;station.lastSpot={x:l.x,y:l.y,id:p.id};station.dwell=null;clearLaserCandidate();renderStation();updateStatus();
    try{const r=await serial.measure($('serialCommand').value.trim(),endmark());
      if(!req.valid||req.epoch!==station.epoch||req.grid!==gridKey()||!state.running||document.hidden||performance.now()-req.last>450||isDone(req.id))throw Error('XYZ отримано, але прив’язка до точки втрачена. Запис відхилено.');
      const min=Math.max(0,Math.min(100,Number($('duplicateMm').value)||0))/1000;
      if(min>0&&recordsHere().some(q=>Math.hypot(q.x-r.x,q.y-r.y,q.z-r.z)<min))throw Error('XYZ майже збігається з іншою точкою. Запис відхилено.');
      const record={...r,id:req.id,grid:req.grid,row:req.row,col:req.col,time:new Date().toISOString(),pixelX:req.x,pixelY:req.y,automatic};
      station.records.push(record);try{persistRecords();}catch(e){station.records.pop();throw Error('Не вдалося зберегти XYZ у браузері: '+e.message);}
      setXYZ(r,req.id);station.reason=`${req.id} збережено. Наведіть лазер на інший вузол.`;toast(`${req.id}: XYZ збережено`);return true;
    }catch(e){disarm(e.message);stationLog('ERR',e.message);toast(e.message);return false;}
    finally{station.request=null;station.busy=false;state.lastAutoCaptureAt=performance.now();renderRecords();updateUI();}
  }
  function stationAuto(candidate,laser,ts){
    validateLive(station.request,laser,candidate,ts);
    if(station.busy)return;
    if(!station.armed||!autoReady()){station.dwell=null;clearLaserCandidate();return;}
    if(!candidate||!laser||isDone(candidate.id)){station.dwell=null;clearLaserCandidate();return;}
    if(station.mustMove&&station.lastSpot){if(candidate.id===station.lastSpot.id||Math.hypot(laser.x-station.lastSpot.x,laser.y-station.lastSpot.y)<Math.max(4,candidate.captureRadius*.6))return;station.mustMove=false;}
    const t=Math.max(2,Math.min(6,candidate.captureRadius*.45));const d=station.dwell;
    if(!d||d.id!==candidate.id||ts-d.last>350||Math.hypot(laser.x-d.x,laser.y-d.y)>t||Math.hypot(candidate.x-d.gx,candidate.y-d.gy)>t){station.dwell={id:candidate.id,x:laser.x,y:laser.y,gx:candidate.x,gy:candidate.y,start:ts,last:ts,frames:1};state.laserCandidate=candidate;state.laserCandidateSince=ts;return;}
    d.last=ts;d.frames++;state.laserCandidateSeenAt=ts;
    if(ts-d.start>=dwellMs()&&d.frames>=2)void measurePoint(true);
  }
  function strictLaser(img){
    if(!state.calibrated||!state.grid.length)return null;
    const sx=img.width/els.overlay.width,sy=img.height/els.overlay.height, xs=state.grid.map(p=>p.x),ys=state.grid.map(p=>p.y),pad=Math.max(8,...state.grid.map(p=>p.captureRadius||0));
    const result=Leica.findSpot(img,station.bg,{x0:(Math.min(...xs)-pad)*sx,x1:(Math.max(...xs)+pad)*sx,y0:(Math.min(...ys)-pad)*sy,y1:(Math.max(...ys)+pad)*sy},+els.laserThreshold.value,els.laserMode.value);
    station.reason=station.armed?`Авто: ${result.reason}`:station.reason;
    if(!result.spot)return null;const p=analysisToVideo(result.spot);return {...p,nx:p.x/els.overlay.width,ny:p.y/els.overlay.height};
  }
  function renderInterval() {
    const button = $('intervalToggle');
    button.disabled = !interval.active && (!stationIsLeica() || !serial.ready || station.busy || state.autoCapture);
    button.textContent = interval.active ? 'Стоп · автовимір' : 'Автовимір';
    button.setAttribute('aria-pressed', String(interval.active));
    $('intervalSeconds').disabled = interval.active;
  }

  function stopInterval(message = '') {
    clearTimeout(interval.timer);
    interval.active = false;
    interval.generation++;
    $('intervalStatus').textContent = message;
  }

  function toggleInterval() {
    if (interval.active) {
      stopInterval();
    } else {
      if (!serial.ready || station.busy || document.hidden || !stationIsLeica()) return;
      const seconds = $('intervalSeconds');
      if (!seconds.reportValidity()) return;
      disarm('');
      interval.active = true;
      interval.period = seconds.valueAsNumber * 1000;
      const generation = ++interval.generation;
      $('intervalStatus').textContent = `Перший запит через ${seconds.value} с`;
      interval.timer = setTimeout(() => void measureInterval(generation), interval.period);
    }
    renderStation();
    updateStatus();
  }

  async function measureInterval(generation) {
    if (!interval.active || generation !== interval.generation) return;
    const started = performance.now();
    station.busy = true;
    $('intervalStatus').textContent = 'Вимірювання…';
    renderStation();
    updateStatus();
    try {
      const result = await serial.measure($('serialCommand').value.trim(), endmark());
      if (!interval.active || generation !== interval.generation || document.hidden) return;
      const id = 'COM-' + (station.records.reduce((max, row) =>
        row.source === 'interval' ? Math.max(max, Number(row.id.slice(4)) || 0) : max, 0) + 1);
      const record = { ...result, id, time: new Date().toISOString(), source: 'interval' };
      station.records.push(record);
      try { persistRecords(); }
      catch (error) {
        station.records.pop();
        throw error;
      }
      setXYZ(result, id);
      $('intervalStatus').textContent = `${id} збережено`;
    } catch (error) {
      if (generation === interval.generation || serial.fault) stopInterval(error.message);
      stationLog('ERR', error.message);
    } finally {
      station.busy = false;
      renderRecords();
      updateStatus();
      if (interval.active && generation === interval.generation) {
        const delay = Math.max(0, interval.period - (performance.now() - started));
        interval.timer = setTimeout(() => void measureInterval(generation), delay);
      }
    }
  }

  function initStation(){
    disarm('');
    $('intervalToggle').addEventListener('click', toggleInterval);
    $('serialConnect').addEventListener('click',async()=>{if(!navigator.serial){station.reason='Web Serial недоступний. Відкрийте Chrome/Edge на ПК через HTTPS або localhost.';renderStation();return;}try{const promise=serial.connect({baudRate:+$('serialBaud').value,dataBits:+$('serialBits').value,stopBits:+$('serialStop').value,parity:$('serialParity').value,flowControl:$('serialFlow').value});renderStation();await promise;}catch(e){station.reason=e.message;stationLog('ERR',e.message);}finally{renderStation();}});
    $('serialDisconnect').addEventListener('click',()=>{stopInterval();disarm('Порт відключено.');void serial.close();});
    $('serialTest').addEventListener('click',testStation);
    $('showXYZData').addEventListener('click',()=>{station.dataView='xyz';renderRecords();});
    $('showRawGSI').addEventListener('click',()=>{station.dataView='gsi';renderRecords();});
    $('remoteMeasure').addEventListener('click',()=>void measurePoint(false));
    $('laserBackground').addEventListener('click',()=>{if(!state.running||!state.figureLocked||station.busy)return;const img=captureAnalysisFrame();if(!img)return;disarm('Фон збережено. Увімкніть лазер та автознімання.');station.bg=img;renderStation();toast('Фон без лазера збережено');});
    $('stationMode').addEventListener('change',()=>{stopInterval();disarm('Режим змінено. Автознімання вимкнено.');renderRecords();updateUI();});
    for(const id of ['laserMode','laserThreshold','captureRadiusInput','autoDwell','duplicateMm','serialCommand'])$(id).addEventListener('change',()=>{if(id==='serialCommand')station.tested=false;disarm('Налаштування змінено. Перевірте та увімкніть авто повторно.');renderStation();});
    $('clearSerialLog').addEventListener('click',()=>{station.logs=[];$('serialLog').textContent='';});
    $('fitMeasuredSurface').addEventListener('click', () => {
      const points = visibleRecords();
      if (points.length < 6) return;
      const csv = ['point,x,y,z', ...points.map(p => [p.id, p.x, p.y, p.z].join(','))].join('\n');
      sessionStorage.setItem('grid_master_surface_input', csv);
      sessionStorage.setItem('grid_master_surface_project', projects.active().id);
      location.assign('./surface-fit.html?source=measurements');
    });
    $('exportXYZ').addEventListener('click', () => {
      const headers = ['point', 'row', 'col', 'X_E_m', 'Y_N_m', 'Z_H_m', 'slope_m', 'leica_id', 'timestamp', 'mode', 'raw_gsi'];
      const records = visibleRecords().map(r => [
        r.id, r.row, r.col, r.x, r.y, r.z, r.slope, r.ptId, r.time,
        r.source === 'interval' ? 'interval' : r.automatic ? 'auto' : 'remote', r.raw
      ]);
      // Eight decimal places preserve the finest GSI unit after conversion to meters.
      const numberFormat = new Intl.NumberFormat('uk-UA', { useGrouping: false, maximumFractionDigits: 8 });
      const cell = value => {
        if (value == null) return '';
        if (Number.isFinite(value)) return numberFormat.format(value);
        return '"' + String(value).replaceAll('"', '""') + '"';
      };
      const csv = [headers, ...records].map(row => row.map(cell).join(';')).join('\r\n');
      const blob = new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' });
      exportProjectFile('grid-master-xyz', '.csv', blob);
    });
    $('exportGSI').addEventListener('click',()=>{
      const lines=visibleRecords().map(r=>r.raw).filter(line=>typeof line==='string'&&line.length);
      if(!lines.length){toast('Немає збережених сирих рядків GSI');return;}
      const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain;charset=utf-8' });
      exportProjectFile('grid-master-original-gsi', '.txt', blob);
    });
    $('clearXYZ').addEventListener('click',()=>{if(station.busy||interval.active||!confirm('Очистити показані вимірювання XYZ? Спочатку експортуйте CSV.'))return;disarm('Нова серія. Перевірте налаштування й увімкніть авто.');station.records=station.records.filter(r=>r.source!=='interval'&&r.grid!==gridKey());persistRecords();renderRecords();updateUI();});
    document.addEventListener('visibilitychange',()=>{if(document.hidden){stopInterval();disarm('Вкладка прихована. Авто вимкнено.');renderStation();}});
    navigator.serial?.addEventListener('disconnect',e=>{if(e.target===serial.port){disarm('Прилад від’єднано.');void serial.close();}});
    renderRecords();
  }


  function loadJSON(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  }

  function exportProjectFile(prefix, suffix, blob) {
    const project = projects.active();
    const name = project.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[ .]+$/, '') || 'project';
    const date = new Date().toISOString().slice(0, 10);
    void projects.exportFile(project, [prefix, name, date].join('-') + suffix, blob)
      .catch(() => toast('Файл завантажено, але копію в проєкті зберегти не вдалося.'));
  }

  function renderProjectChoices() {
    const select = $('activeProject');
    select.replaceChildren(...projects.list().map(project => new Option(project.name, project.id)));
    select.value = projects.active().id;
  }

  function loadProject() {
    const records = loadJSON(projects.key('tn_leica_records_v1'), []);
    const done = loadJSON(projects.key('tn_done'), []);
    station.records = Array.isArray(records) ? records : [];
    state.done = new Set(Array.isArray(done) ? done : []);
    state.shape = localStorage.getItem(projects.key('tn_shape')) || 'circle';
    state.clipGridToShape = loadJSON(projects.key('tn_clip_grid_v1'), false) === true;
    els.clipGridInput.checked = state.clipGridToShape;
    els.antennaWidthMm.value = localStorage.getItem(projects.key('tn_antenna_width_mm')) || '';
    els.antennaHeightMm.value = localStorage.getItem(projects.key('tn_antenna_height_mm')) || '';

    // Older versions didn't save the grid size. Recover it from matching measurements.
    const geometry = [Number(state.clipGridToShape), els.antennaWidthMm.value, els.antennaHeightMm.value].join('|');
    const legacyGrid = station.records.findLast(record => {
      const [shape, , , ...dimensions] = (record.grid || '').split('|');
      return shape === state.shape && dimensions.join('|') === geometry;
    })?.grid.split('|');
    const savedSize = loadJSON(projects.key('tn_grid_size_v1'), null);
    els.rowsInput.value = savedSize?.rows ?? legacyGrid?.[1] ?? 8;
    els.colsInput.value = savedSize?.cols ?? legacyGrid?.[2] ?? 8;
    const { rows, cols } = getGridSize();
    lastGridSizeKey = rows + 'x' + cols;

    renderShape();
    stopInterval();
    station.reason = '';
    station.lastFrame = -1;
    station.lastFrameAt = 0;
    state.laser = null;
    state.pointerEdit = null;
    els.antennaColorInput.checked = false;
    resetCalibration(false, false);
    if (state.running && restoreCalibration()) captureAnchorTemplates();

    const last = visibleRecords().at(-1);
    if (last) setXYZ(last, last.id);
    else $('lastXYZ').textContent = 'XYZ: —';
    updateGridPitchInfo();
    renderRecords();
    updateUI();
  }

  function initProjects() {
    const newDialog = $('newProjectDialog');
    const filesDialog = $('projectFilesDialog');
    const filesStatus = $('projectFilesStatus');
    const fileInput = $('projectFileInput');
    const dateTime = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeStyle: 'medium' });
    const fileSize = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 1 });
    let fileLoad = 0;

    const timeElement = value => {
      const time = document.createElement('time');
      time.dateTime = value;
      time.textContent = dateTime.format(new Date(value));
      return time;
    };

    async function renderFiles() {
      const request = ++fileLoad;
      const project = projects.active();
      const table = $('projectFileTable');
      const empty = $('projectFilesEmpty');
      try {
        const files = await projects.files(project.id);
        if (request !== fileLoad || !filesDialog.open) return;
        $('projectFileRows').replaceChildren(...files.map(file => {
          const row = document.createElement('tr');
          const name = document.createElement('button');
          name.type = 'button';
          name.className = 'file-download';
          name.textContent = file.name;
          name.title = 'Завантажити ' + file.name;
          name.addEventListener('click', () => projects.download(file.name, file.blob));

          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'btn ghost file-remove';
          remove.textContent = 'Видалити';
          remove.setAttribute('aria-label', 'Видалити ' + file.name);
          remove.addEventListener('click', async () => {
            if (!confirm('Видалити з проєкту файл «' + file.name + '»?')) return;
            remove.disabled = true;
            try {
              await projects.removeFile(file.id);
              if (projects.active().id !== project.id || !filesDialog.open) return;
              filesStatus.textContent = '';
              await renderFiles();
            } catch {
              if (projects.active().id === project.id && filesDialog.open) {
                filesStatus.textContent = 'Не вдалося видалити файл.';
              }
              remove.disabled = false;
            }
          });

          const bytes = file.blob.size;
          const size = bytes >= 1024 ** 2 ? fileSize.format(bytes / 1024 ** 2) + ' МБ'
            : bytes >= 1024 ? fileSize.format(bytes / 1024) + ' КБ' : bytes + ' Б';
          for (const value of [name, timeElement(file.createdAt), file.author || '—', size, remove]) {
            row.insertCell().append(value);
          }
          return row;
        }));
        table.hidden = !files.length;
        empty.hidden = !!files.length;
      } catch {
        if (request === fileLoad && filesDialog.open) filesStatus.textContent = 'Не вдалося відкрити список файлів.';
      }
    }

    $('activeProject').addEventListener('change', event => {
      if (station.busy || interval.active) {
        renderProjectChoices();
        return;
      }
      try { projects.select(event.target.value); }
      catch (error) {
        renderProjectChoices();
        toast(error.message);
        return;
      }
      loadProject();
    });

    $('newProject').addEventListener('click', () => {
      $('newProjectForm').reset();
      $('newProjectStatus').textContent = '';
      $('newProjectAuthor').value = projects.active().author;
      newDialog.showModal();
    });
    $('cancelNewProject').addEventListener('click', () => newDialog.close());
    $('newProjectForm').addEventListener('submit', event => {
      event.preventDefault();
      const status = $('newProjectStatus');
      const name = $('newProjectName').value.trim();
      const author = $('newProjectAuthor').value.trim();
      if (!name || !author) {
        status.textContent = 'Вкажи назву й автора.';
        return;
      }
      if (station.busy || interval.active) {
        status.textContent = 'Спочатку зупини вимірювання.';
        return;
      }
      try { projects.create(name, author); }
      catch {
        status.textContent = 'Не вдалося створити проєкт у браузері.';
        return;
      }
      renderProjectChoices();
      loadProject();
      newDialog.close();
    });

    $('manageFiles').addEventListener('click', () => {
      const project = projects.active();
      $('projectFilesTitle').textContent = 'Файли проєкту «' + project.name + '»';
      $('projectName').value = project.name;
      $('projectAuthor').value = project.author;
      const created = $('projectCreated');
      created.dateTime = project.createdAt;
      created.textContent = dateTime.format(new Date(project.createdAt));
      filesStatus.textContent = '';
      $('projectFileTable').hidden = true;
      $('projectFilesEmpty').hidden = true;
      filesDialog.showModal();
      void renderFiles();
    });
    filesDialog.addEventListener('close', () => { fileLoad++; });

    $('projectDetailsForm').addEventListener('submit', event => {
      event.preventDefault();
      const name = $('projectName').value.trim();
      const author = $('projectAuthor').value.trim();
      if (!name) {
        filesStatus.textContent = 'Вкажи назву проєкту.';
        return;
      }
      try {
        projects.update(projects.active().id, name, author);
        renderProjectChoices();
        $('projectFilesTitle').textContent = 'Файли проєкту «' + name + '»';
        filesStatus.textContent = 'Дані проєкту збережено.';
      } catch {
        filesStatus.textContent = 'Не вдалося зберегти дані проєкту.';
      }
    });

    $('addProjectFiles').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const files = [...fileInput.files].map(blob => ({ name: blob.name, blob }));
      fileInput.value = '';
      if (!files.length) return;
      const project = projects.active();
      try {
        await projects.addFiles(project, files);
        if (projects.active().id !== project.id || !filesDialog.open) return;
        filesStatus.textContent = '';
        await renderFiles();
      } catch {
        if (projects.active().id === project.id && filesDialog.open) {
          filesStatus.textContent = 'Не вдалося додати файли. Перевір вільне місце у браузері.';
        }
      }
    });

    renderProjectChoices();
  }

  function saveState() {
    localStorage.setItem(projects.key('tn_done'), JSON.stringify([...state.done]));
    localStorage.setItem(projects.key('tn_shape'), state.shape);
    localStorage.setItem(projects.key('tn_grid_size_v1'), JSON.stringify(getGridSize()));
    localStorage.setItem('tn_show_lines', JSON.stringify(state.showLines));
    localStorage.setItem('tn_show_labels_v2', JSON.stringify(state.showLabels));
    localStorage.setItem('tn_auto_capture_v1', JSON.stringify(state.autoCapture));
    localStorage.setItem(projects.key('tn_clip_grid_v1'), JSON.stringify(state.clipGridToShape));
    localStorage.setItem(projects.key('tn_antenna_width_mm'), els.antennaWidthMm.value);
    localStorage.setItem(projects.key('tn_antenna_height_mm'), els.antennaHeightMm.value);
  }

  function saveCalibration() {
    if (!state.figureLocked || state.anchors.length !== 4 || !els.overlay.width || !els.overlay.height) return;
    const p = shapeParams(state.anchors);
    localStorage.setItem(projects.key('tn_calibration'), JSON.stringify({
      shape: state.shape,
      params: {
        cx: p.cx / els.overlay.width,
        cy: p.cy / els.overlay.height,
        rx: p.rx / els.overlay.width,
        ry: p.ry / els.overlay.height
      },
      colorEnabled: !!els.antennaColorInput?.checked,
      color: state.antennaColor
    }));
  }

  function clearSavedCalibration() {
    localStorage.removeItem(projects.key('tn_calibration'));
  }

  function restoreCalibration() {
    const saved = loadJSON(projects.key('tn_calibration'), null);
    if (!saved || saved.shape !== state.shape || !saved.params || !els.overlay.width || !els.overlay.height) return false;
    const p = {
      cx: saved.params.cx * els.overlay.width,
      cy: saved.params.cy * els.overlay.height,
      rx: saved.params.rx * els.overlay.width,
      ry: saved.params.ry * els.overlay.height
    };
    if (!Object.values(p).every(Number.isFinite) || p.rx < 12 || p.ry < 12) return false;
    state.figure = { ...p };
    state.anchors = anchorsFromParams(p);
    state.calibration = state.anchors.map(point => ({ ...point }));
    state.calibrated = true;
    state.figureLocked = true;
    state.antennaColor = saved.color || null;
    if (els.antennaColorInput) els.antennaColorInput.checked = !!saved.colorEnabled;
    initKalman(state.anchors);
    if (els.figureLockInput) els.figureLockInput.checked = true;
    rebuildGrid();
    return true;
  }

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2300);
  }

  function renderShape() {
    els.rectShapeBtn.classList.toggle('active', state.shape === 'rect');
    els.circleShapeBtn.classList.toggle('active', state.shape === 'circle');
    els.ellipseShapeBtn.classList.toggle('active', state.shape === 'ellipse');
  }

  function setShape(shape) {
    state.shape = shape;
    renderShape();
    resetCalibration(false);
    els.shapeMenu.classList.add('hidden');
    els.addFigureBtn.setAttribute('aria-expanded', 'false');
    saveState();
    updateGridPitchInfo();
    renderRecords();
  }

  function cameraErrorMessage(err) {
    switch (err?.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Доступ до камери заборонений. Натисніть замок біля адреси → Камера → Дозволити, потім оновіть сторінку.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'Камеру не знайдено. Перевірте, чи підключена вебкамера до ПК.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'Камера зайнята іншою програмою. Закрийте Teams, Zoom, OBS або іншу вкладку.';
      case 'SecurityError':
        return 'Браузер заблокував камеру. Відкрийте сайт через HTTPS і дозвольте доступ.';
      case 'OverconstrainedError':
        return 'Камера не підтримує вибраний режим. Спробуйте іншу вебкамеру.';
      default:
        return `Не вдалося відкрити камеру${err?.name ? ` (${err.name})` : ''}. Перевірте дозвіл браузера.`;
    }
  }

  async function requestCameraStream() {
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const preferred = {
      video: isMobile
        ? { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    };

    try {
      return await navigator.mediaDevices.getUserMedia(preferred);
    } catch (firstError) {
      if (firstError?.name === 'NotAllowedError' || firstError?.name === 'SecurityError' || firstError?.name === 'NotReadableError') {
        throw firstError;
      }
      return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
  }

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('Цей браузер не підтримує доступ до камери.');
      return;
    }
    if (!window.isSecureContext && !['localhost', '127.0.0.1'].includes(location.hostname)) {
      toast('Камера працює тільки через HTTPS. Відкрийте адресу з https:// і дозвольте доступ.');
      return;
    }
    try {
      state.stream = await requestCameraStream();
      state.stream.getVideoTracks().forEach(t=>t.addEventListener('ended',()=>{if(state.running)stopCamera();}));
      els.video.srcObject = state.stream;
      await els.video.play();
      await new Promise((resolve, reject) => {
        if (els.video.videoWidth) return resolve();
        const timer = setTimeout(() => reject(new Error('VIDEO_METADATA_TIMEOUT')), 6000);
        els.video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
      });
      const vw = els.video.videoWidth || 1280;
      const vh = els.video.videoHeight || 720;
      els.cameraFrame.classList.add('live');
      els.cameraFrame.style.aspectRatio = `${vw} / ${vh}`;
      els.overlay.width = vw;
      els.overlay.height = vh;
      const analysisWidth = Math.min(vw, 960);
      els.analysisCanvas.width = analysisWidth;
      els.analysisCanvas.height = Math.max(180, Math.round(analysisWidth * vh / vw));
      els.cameraPlaceholder.classList.add('hidden');
      els.addFigureBtn.disabled = false;
      els.figureLockInput.disabled = !state.figure;
      els.startCameraBtn.textContent = 'Вимкнути камеру';
      state.running = true;
      if (restoreCalibration()) captureAnchorTemplates();
      updateUI();
      renderStation();
      requestAnimationFrame(loop);
    } catch (err) {
      if (state.stream) state.stream.getTracks().forEach(t => t.stop());
      state.stream = null;
      els.video.srcObject = null;
      toast(err?.message === 'VIDEO_METADATA_TIMEOUT' ? 'Камера не передала відео. Перевірте підключення вебкамери.' : cameraErrorMessage(err));
    }
  }

  function stopCamera() {
    invalidateGeometry();
    state.running = false;
    station.lastFrame=-1;station.lastFrameAt=0;
    releaseCvTracking();
    if (state.stream) state.stream.getTracks().forEach(t => t.stop());
    state.stream = null;
    els.video.srcObject = null;
    els.startCameraBtn.textContent = 'Увімкнути камеру';
    els.cameraPlaceholder.classList.remove('hidden');
    els.cameraFrame.classList.remove('live');
    els.figureLockInput.disabled = !state.figure;
    els.figureLockInput.checked = state.figureLocked;
    els.addFigureBtn.disabled = true;
    els.shapeMenu.classList.add('hidden');
    els.addFigureBtn.setAttribute('aria-expanded', 'false');
    state.anchorTemplates = [];
    state.kalman = null;
    state.laser = null;
    state.active = null;
    state.activeSeenAt = 0;
    clearLaserCandidate();
    updateStatus();
    renderStation();
    draw();
  }

  function canvasPointFromEvent(ev) {
    const r = els.overlay.getBoundingClientRect();
    const fractionX = (ev.clientX - r.left) / r.width;
    return {
      x: (state.mirrorCamera ? 1 - fractionX : fractionX) * els.overlay.width,
      y: (ev.clientY - r.top) * els.overlay.height / r.height
    };
  }

  function ensureFigure() {
    if (state.figure || !els.overlay.width || !els.overlay.height) return;
    state.figure = {
      cx: els.overlay.width * .5,
      cy: els.overlay.height * .5,
      rx: els.overlay.width * .32,
      ry: els.overlay.height * .32
    };
    if (state.shape === 'circle') state.figure.ry = state.figure.rx = Math.min(state.figure.rx, state.figure.ry);
  }

  function toggleFigureMenu() {
    if (!state.running) return toast('Спочатку увімкніть камеру.');
    if (state.figureLocked) resetCalibration(false);
    const opened = els.shapeMenu.classList.toggle('hidden') === false;
    els.addFigureBtn.setAttribute('aria-expanded', String(opened));
  }

  function figureAnchors() {
    const f = state.figure;
    if (!f) return [];
    if (state.shape === 'rect') {
      return [
        { x: f.cx - f.rx, y: f.cy - f.ry },
        { x: f.cx + f.rx, y: f.cy - f.ry },
        { x: f.cx + f.rx, y: f.cy + f.ry },
        { x: f.cx - f.rx, y: f.cy + f.ry }
      ];
    }
    if (state.shape === 'circle') {
      const r = (f.rx + f.ry) / 2;
      f.rx = f.ry = r;
    }
    return [
      { x: f.cx, y: f.cy - f.ry },
      { x: f.cx + f.rx, y: f.cy },
      { x: f.cx, y: f.cy + f.ry },
      { x: f.cx - f.rx, y: f.cy }
    ];
  }

  function lockFigure(locked) {
    invalidateGeometry();
    if (locked) {
      if (!state.running) {
        els.figureLockInput.checked = false;
        return toast('Спочатку увімкніть камеру.');
      }
      ensureFigure();
      const lockedAnchors = figureAnchors();
      if (!validAnchors(lockedAnchors)) {
        els.figureLockInput.checked = false;
        return toast('Не вдалося зафіксувати фігуру. Перемістіть її на камері й спробуйте ще раз.');
      }
      state.anchors = lockedAnchors;
      state.calibration = state.anchors.map(p => ({ ...p }));
      state.calibrated = true;
      state.figureLocked = true;
      const frame = captureAnalysisFrame();
      state.antennaColor = frame ? captureAntennaColor(frame) : null;
      initKalman(state.anchors);
      captureAnchorTemplates();
      const lockedGrid = buildGridPoints(state.anchors);
      if (lockedGrid.length) state.grid = lockedGrid;
      rebuildGrid();
      saveCalibration();
      toast('Фігуру зафіксовано. Сітка стежить за антеною.');
    } else {
      state.figureLocked = false;
      state.calibrated = false;
      state.anchors = [];
      state.calibration = [];
      state.anchorTemplates = [];
      state.kalman = null;
      state.grid = [];
      state.active = null;
      state.activeSeenAt = 0;
      clearLaserCandidate();
      state.antennaColor = null;
      clearSavedCalibration();
      updateUI();
    }
  }

  function resetCalibration(showToast = true, clearSaved = true) {
    invalidateGeometry();
    releaseCvTracking();
    state.calibration = [];
    state.anchors = [];
    state.anchorTemplates = [];
    state.kalman = null;
    state.calibrated = false;
    state.figureLocked = false;
    state.figure = null;
    state.grid = [];
    state.active = null;
    state.activeSeenAt = 0;
    clearLaserCandidate();
    state.antennaColor = null;
    if (clearSaved) clearSavedCalibration();
    if (els.figureLockInput) els.figureLockInput.checked = false;
    ensureFigure();
    if (els.figureLockInput) els.figureLockInput.disabled = !state.figure;
    if (showToast) toast('Калібрування скинуто.');
    updateUI();
  }

  function getGridSize() {
    return {
      rows: clamp(parseInt(els.rowsInput.value, 10) || 8, 2, 50),
      cols: clamp(parseInt(els.colsInput.value, 10) || 8, 2, 50)
    };
  }

  function handleGridSizeChange() {
    invalidateGeometry();
    const { rows, cols } = getGridSize();
    const nextKey = `${rows}x${cols}`;
    if (nextKey !== lastGridSizeKey) {
      lastGridSizeKey = nextKey;
      const hadRecords = state.done.size > 0;
      state.done.clear();
      state.active = null;
      state.activeSeenAt = 0;
      clearLaserCandidate();
      saveState();
      if (hadRecords) toast('Розмір сітки змінено — попередні записи точок очищено.');
    }
    rebuildGrid();
    updateGridPitchInfo();
    renderRecords();
  }

  function updateGridPitchInfo() {
    const width = Number.parseFloat(els.antennaWidthMm.value);
    const height = Number.parseFloat(els.antennaHeightMm.value);
    const { rows, cols } = getGridSize();
    if (!(width > 0) || !(height > 0)) {
      els.gridPitchInfo.textContent = '';
      return;
    }
    const pitchX = width / (cols - 1);
    const pitchY = height / (rows - 1);
    const fmt = value => new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 }).format(value);
    const kind = state.shape === 'rect' ? 'антена' : state.shape === 'circle'
      ? (Math.abs(width - height) < 0.01 ? 'кругла антена' : 'круг: X і Y мають бути однакові')
      : (Math.abs(width - height) < 0.01 ? 'кругла антена' : 'еліпс');
    els.gridPitchInfo.textContent = `${kind} · номінальний крок X ${fmt(pitchX)} мм, Y ${fmt(pitchY)} мм. На еліпсі фактичний крок локально змінюється.`;
  }

  function updateFullscreenButton() {
    const active = document.fullscreenElement === els.cameraFrame || els.cameraFrame.classList.contains('fullscreen-fallback');
    if (!els.fullscreenBtn) return;
    els.fullscreenBtn.textContent = active ? '×' : '⛶';
    els.fullscreenBtn.title = active ? 'Вийти з повного екрана' : 'На весь екран';
    els.fullscreenBtn.setAttribute('aria-pressed', String(active));
  }

  async function toggleFullscreen() {
    const active = document.fullscreenElement === els.cameraFrame || els.cameraFrame.classList.contains('fullscreen-fallback');
    try {
      if (active) {
        if (document.fullscreenElement) await document.exitFullscreen();
        els.cameraFrame.classList.remove('fullscreen-fallback');
        document.body.classList.remove('fullscreen-fallback-active');
      } else if (els.cameraFrame.requestFullscreen) {
        await els.cameraFrame.requestFullscreen();
      } else {
        els.cameraFrame.classList.add('fullscreen-fallback');
        document.body.classList.add('fullscreen-fallback-active');
      }
    } catch {
      els.cameraFrame.classList.toggle('fullscreen-fallback', !active);
      document.body.classList.toggle('fullscreen-fallback-active', !active);
    }
    updateFullscreenButton();
    requestAnimationFrame(draw);
  }

  function getExpectedGridCount() {
    const { rows, cols } = getGridSize();
    if (state.shape === 'rect' || !state.clipGridToShape) return rows * cols;

    let count = 0;
    for (let r = 0; r < rows; r++) {
      const v = rows === 1 ? 0 : -1 + 2 * r / (rows - 1);
      for (let c = 0; c < cols; c++) {
        const u = cols === 1 ? 0 : -1 + 2 * c / (cols - 1);
        if (u * u + v * v <= 1.0001) count++;
      }
    }
    return count;
  }

  function rebuildGrid() {
    if (!state.calibrated) {
      state.grid = [];
      updateUI();
      return;
    }
    if (!validAnchors(state.anchors)) return;

    const nextGrid = buildGridPoints(state.anchors);
    if (!nextGrid.length) return;
    state.grid = nextGrid;
    if (state.active && !state.grid.some(p => p.id === state.active.id)) state.active = null;
    updateUI();
  }

  function buildGridPoints(anchors) {
    if (!validAnchors(anchors)) return [];

    const { rows, cols } = getGridSize();
    const pts = [];
    let number = 1;

    if (state.shape === 'rect') {
      const [tl, tr, br, bl] = anchors;
      for (let r = 0; r < rows; r++) {
        const v = rows === 1 ? 0 : r / (rows - 1);
        for (let c = 0; c < cols; c++) {
          const u = cols === 1 ? 0 : c / (cols - 1);
          const x = bilerp(tl, tr, br, bl, u, v).x;
          const y = bilerp(tl, tr, br, bl, u, v).y;
          pts.push({ id: `P${number++}`, row: r + 1, col: c + 1, x, y, u, v });
        }
      }
    } else {
      const basis = ellipseBasis(anchors);
      if (!basis) {
        return [];
      }
      for (let r = 0; r < rows; r++) {
        const v = rows === 1 ? 0 : -1 + 2 * r / (rows - 1);
        for (let c = 0; c < cols; c++) {
          const u = cols === 1 ? 0 : -1 + 2 * c / (cols - 1);
          if (state.clipGridToShape && u * u + v * v > 1.0001) continue;
          const disk = state.clipGridToShape ? { x: u, y: v } : squareToDisk(u, v);
          const p = ellipsePointFromNormalized(disk.x, disk.y, basis);
          pts.push({ id: `P${number++}`, row: r + 1, col: c + 1, x: p.x, y: p.y, u, v, nx: disk.x, ny: disk.y });
        }
      }
    }
    const markerRadius = Math.max(4, Math.min(els.overlay.width, els.overlay.height) / 180);
    for (const p of pts) p.captureRadius = markerRadius * state.captureRadiusScale;
    return pts;
  }

  function squareToDisk(u, v) {
    if (Math.abs(u) < 1e-9 && Math.abs(v) < 1e-9) return { x: 0, y: 0 };
    if (Math.abs(u) > Math.abs(v)) {
      const r = u;
      const phi = Math.PI / 4 * (v / u);
      return { x: r * Math.cos(phi), y: r * Math.sin(phi) };
    }
    const r = v;
    const phi = Math.PI / 2 - Math.PI / 4 * (u / v);
    return { x: r * Math.cos(phi), y: r * Math.sin(phi) };
  }

  function validAnchors(anchors) {
    return Array.isArray(anchors) && anchors.length === 4
      && anchors.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  }

  function bilerp(tl, tr, br, bl, u, v) {
    return {
      x: (1-u)*(1-v)*tl.x + u*(1-v)*tr.x + u*v*br.x + (1-u)*v*bl.x,
      y: (1-u)*(1-v)*tl.y + u*(1-v)*tr.y + u*v*br.y + (1-u)*v*bl.y
    };
  }

  function ellipseBasis(anchors = state.anchors) {
    if (anchors.length !== 4) return null;
    const [top, right, bottom, left] = anchors;
    const center = {
      x: (top.x + right.x + bottom.x + left.x) / 4,
      y: (top.y + right.y + bottom.y + left.y) / 4
    };
    const ax = { x: (right.x - left.x) / 2, y: (right.y - left.y) / 2 };
    const ay = { x: (bottom.x - top.x) / 2, y: (bottom.y - top.y) / 2 };
    return { center, ax, ay };
  }

  function ellipsePointFromNormalized(nx, ny, basis = ellipseBasis()) {
    return {
      x: basis.center.x + nx * basis.ax.x + ny * basis.ay.x,
      y: basis.center.y + nx * basis.ax.y + ny * basis.ay.y
    };
  }

  function captureAnalysisFrame() {
    if (!state.running || !els.video.videoWidth) return null;
    const w = els.analysisCanvas.width;
    const h = els.analysisCanvas.height;
    aCtx.drawImage(els.video, 0, 0, w, h);
    try { return aCtx.getImageData(0, 0, w, h); } catch { return null; }
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
      if (h < 0) h += 1;
    }
    return { h, s: max ? d / max : 0, v: max };
  }

  function colorToHex(r, g, b) {
    return `#${[r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  }

  function captureAntennaColor(img) {
    if (!els.antennaColorInput?.checked || !img || !validAnchors(state.anchors)) return null;
    const rs = [], gs = [], bs = [];
    const step = Math.max(2, Math.round(Math.min(img.width, img.height) / 120));
    for (let y = 0; y < img.height; y += step) {
      for (let x = 0; x < img.width; x += step) {
        if (!insideAntenna(analysisToVideo({ x, y }))) continue;
        const i = (y * img.width + x) * 4;
        rs.push(img.data[i]); gs.push(img.data[i + 1]); bs.push(img.data[i + 2]);
      }
    }
    if (rs.length < 20) return null;
    const r = median(rs), g = median(gs), b = median(bs);
    return { r, g, b, ...rgbToHsv(r, g, b), hex: colorToHex(r, g, b), samples: rs.length };
  }

  function colorSimilarityAt(img, x, y) {
    const profile = state.antennaColor;
    if (!profile) return .5;
    const radius = 3;
    let r = 0, g = 0, b = 0, count = 0;
    for (let yy = Math.max(0, Math.floor(y - radius)); yy <= Math.min(img.height - 1, Math.ceil(y + radius)); yy++) {
      for (let xx = Math.max(0, Math.floor(x - radius)); xx <= Math.min(img.width - 1, Math.ceil(x + radius)); xx++) {
        const i = (yy * img.width + xx) * 4;
        r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; count++;
      }
    }
    if (!count) return 0;
    const hsv = rgbToHsv(r / count, g / count, b / count);
    const hueDistance = Math.min(Math.abs(hsv.h - profile.h), 1 - Math.abs(hsv.h - profile.h));
    if (profile.s > .18 && hsv.s < profile.s * .35) return .05;
    const hueScore = 1 - clamp(hueDistance / .22, 0, 1);
    const satScore = 1 - clamp(Math.abs(hsv.s - profile.s) / .55, 0, 1);
    const valueScore = 1 - clamp(Math.abs(hsv.v - profile.v) / .7, 0, 1);
    return hueScore * .5 + satScore * .3 + valueScore * .2;
  }

  function captureAnchorTemplates() {
    const img = captureAnalysisFrame();
    if (!img || !state.anchors.length) return;
    state.anchorTemplates = state.anchors.map(a => makeTemplate(img, videoToAnalysis(a), 4));
    initializeCvTracking(img);
  }

  function cvReady() {
    const opencv = window.cv;
    return !!(opencv && opencv.Mat && opencv.calcOpticalFlowPyrLK && opencv.goodFeaturesToTrack && opencv.cvtColor);
  }

  function imageDataToGray(img) {
    const rgba = new cv.Mat(img.height, img.width, cv.CV_8UC4);
    rgba.data.set(img.data);
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    rgba.delete();
    return gray;
  }

  function releaseCvTracking() {
    state.cvPrevGray?.delete();
    state.cvPrevPoints?.delete();
    state.cvPrevGray = null;
    state.cvPrevPoints = null;
    state.cvFeatureMode = false;
  }

  function initializeCvTracking(img) {
    if (!cvReady() || !img || state.anchors.length !== 4) return false;
    releaseCvTracking();
    state.cvPrevGray = imageDataToGray(img);
    const corners = new cv.Mat();
    const points = [];
    try {
      cv.goodFeaturesToTrack(state.cvPrevGray, corners, 80, 0.01, 8);
      const values = corners.data32F;
      for (let i = 0; i < corners.rows; i++) {
        const p = analysisToVideo({ x: values[i * 2], y: values[i * 2 + 1] });
        if (insideAntenna(p)) points.push({ x: values[i * 2], y: values[i * 2 + 1] });
      }
    } finally {
      corners.delete();
    }
    if (points.length < 6) {
      points.length = 0;
      state.anchors.forEach(p => {
        const a = videoToAnalysis(p);
        points.push({ x: a.x, y: a.y });
      });
    }
    state.cvFeatureMode = points.length > 4;
    const flat = points.flatMap(p => [p.x, p.y]);
    state.cvPrevPoints = cv.matFromArray(points.length, 1, cv.CV_32FC2, flat);
    return true;
  }

  function makeTemplate(img, p, radius) {
    const out = [];
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = clamp(Math.round(p.x + dx), 0, img.width - 1);
        const y = clamp(Math.round(p.y + dy), 0, img.height - 1);
        const i = (y * img.width + x) * 4;
        out.push((img.data[i] * 0.299 + img.data[i+1] * 0.587 + img.data[i+2] * 0.114) | 0);
      }
    }
    return { radius, data: out };
  }

  function videoToAnalysis(p) {
    return { x: p.x * els.analysisCanvas.width / els.overlay.width, y: p.y * els.analysisCanvas.height / els.overlay.height };
  }
  function analysisToVideo(p) {
    return { x: p.x * els.overlay.width / els.analysisCanvas.width, y: p.y * els.overlay.height / els.analysisCanvas.height };
  }

  function trackAnchors(img) {
    if (!state.calibrated || state.anchorTemplates.length !== 4) return;
    if (cvReady() && trackAnchorsWithOpenCv(img)) return;
    trackAnchorsWithTemplates(img);
  }

  function trackAnchorsWithOpenCv(img) {
    if (!state.cvPrevGray || !state.cvPrevPoints) {
      return initializeCvTracking(img);
    }
    let nextGray = null, nextPoints = null, status = null, error = null;
    try {
      nextGray = imageDataToGray(img);
      nextPoints = new cv.Mat();
      status = new cv.Mat();
      error = new cv.Mat();
      const criteria = new cv.TermCriteria(cv.TermCriteria_COUNT + cv.TermCriteria_EPS, 30, 0.01);
      cv.calcOpticalFlowPyrLK(
        state.cvPrevGray,
        nextGray,
        state.cvPrevPoints,
        nextPoints,
        status,
        error,
        new cv.Size(21, 21),
        3,
        criteria,
        0,
        0.0001
      );
      const values = nextPoints.data32F;
      const prev = state.cvPrevPoints.data32F;
      const matches = [];
      for (let i = 0; i < state.cvPrevPoints.rows; i++) {
        const flowError = error.data32F?.[i] ?? 0;
        if (status.data[i] !== 1 || flowError > 65) continue;
        const px = prev[i * 2], py = prev[i * 2 + 1];
        const nx = values[i * 2], ny = values[i * 2 + 1];
        if (![px, py, nx, ny].every(Number.isFinite)) continue;
        matches.push({ px, py, nx, ny });
      }
      if (matches.length < 4) {
        releaseCvTracking();
        return false;
      }
      const transform = robustSimilarity(matches);
      if (!transform || transform.scale < .72 || transform.scale > 1.38) {
        releaseCvTracking();
        return false;
      }
      const updated = state.anchors.map(p => {
        const a = videoToAnalysis(p);
        return analysisToVideo(applySimilarity(a, transform));
      });
      state.anchors = stabilizeAnchors(updated);
      state.cvPrevGray.delete();
      state.cvPrevPoints.delete();
      state.cvPrevGray = nextGray;
      state.cvPrevPoints = nextPoints;
      nextGray = null;
      nextPoints = null;
      rebuildGrid();
      return true;
    } catch (err) {
      releaseCvTracking();
      return false;
    } finally {
      nextGray?.delete();
      nextPoints?.delete();
      status?.delete();
      error?.delete();
    }
  }

  function robustSimilarity(matches) {
    const prevCenter = centroid(matches.map(m => ({ x: m.px, y: m.py })));
    const nextCenter = centroid(matches.map(m => ({ x: m.nx, y: m.ny })));
    const scales = [], angles = [];
    for (const m of matches) {
      const ax = m.px - prevCenter.x, ay = m.py - prevCenter.y;
      const bx = m.nx - nextCenter.x, by = m.ny - nextCenter.y;
      const an = Math.hypot(ax, ay), bn = Math.hypot(bx, by);
      if (an < 2 || bn < 2) continue;
      scales.push(bn / an);
      angles.push(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
    }
    if (scales.length < 3) return null;
    const scale = median(scales);
    const angle = median(angles);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return {
      scale,
      angle,
      tx: nextCenter.x - scale * (cos * prevCenter.x - sin * prevCenter.y),
      ty: nextCenter.y - scale * (sin * prevCenter.x + cos * prevCenter.y)
    };
  }

  function applySimilarity(p, t) {
    return {
      x: t.scale * (Math.cos(t.angle) * p.x - Math.sin(t.angle) * p.y) + t.tx,
      y: t.scale * (Math.sin(t.angle) * p.x + Math.cos(t.angle) * p.y) + t.ty
    };
  }

  function centroid(points) {
    return points.reduce((s, p) => ({ x: s.x + p.x / points.length, y: s.y + p.y / points.length }), { x: 0, y: 0 });
  }

  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function shapeParams(anchors) {
    const center = centroid(anchors);
    if (state.shape === 'rect') {
      const width = (Math.hypot(anchors[1].x - anchors[0].x, anchors[1].y - anchors[0].y) + Math.hypot(anchors[2].x - anchors[3].x, anchors[2].y - anchors[3].y)) / 2;
      const height = (Math.hypot(anchors[3].x - anchors[0].x, anchors[3].y - anchors[0].y) + Math.hypot(anchors[2].x - anchors[1].x, anchors[2].y - anchors[1].y)) / 2;
      return { cx: center.x, cy: center.y, rx: width / 2, ry: height / 2 };
    }
    let rx = Math.hypot(anchors[1].x - anchors[3].x, anchors[1].y - anchors[3].y) / 2;
    let ry = Math.hypot(anchors[2].x - anchors[0].x, anchors[2].y - anchors[0].y) / 2;
    if (state.shape === 'circle') rx = ry = (rx + ry) / 2;
    return { cx: center.x, cy: center.y, rx, ry };
  }

  function anchorsFromParams(p) {
    if (state.shape === 'rect') {
      return [
        { x: p.cx - p.rx, y: p.cy - p.ry },
        { x: p.cx + p.rx, y: p.cy - p.ry },
        { x: p.cx + p.rx, y: p.cy + p.ry },
        { x: p.cx - p.rx, y: p.cy + p.ry }
      ];
    }
    return [
      { x: p.cx, y: p.cy - p.ry },
      { x: p.cx + p.rx, y: p.cy },
      { x: p.cx, y: p.cy + p.ry },
      { x: p.cx - p.rx, y: p.cy }
    ];
  }

  function initKalman(anchors) {
    const p = shapeParams(anchors);
    state.kalman = {
      ...p,
      vx: 0, vy: 0, vrx: 0, vry: 0,
      variance: { cx: 4, cy: 4, rx: 4, ry: 4 }
    };
  }

  function kalmanAnchors(measured) {
    if (!state.kalman) initKalman(measured);
    const m = shapeParams(measured);
    const next = { ...state.kalman, variance: { ...state.kalman.variance } };
    for (const key of ['cx', 'cy', 'rx', 'ry']) {
      const velocityKey = `v${key}`;
      const prediction = state.kalman[key] + state.kalman[velocityKey];
      const processNoise = key === 'cx' || key === 'cy' ? 1.5 : 0.8;
      const measurementNoise = key === 'rx' || key === 'ry' ? 8 : 5;
      const variance = state.kalman.variance[key] + processNoise;
      const gain = variance / (variance + measurementNoise);
      next[key] = prediction + gain * (m[key] - prediction);
      next[velocityKey] = state.kalman[velocityKey] * .82 + (next[key] - state.kalman[key]) * .18;
      next.variance[key] = (1 - gain) * variance;
    }
    if (state.shape === 'circle') next.rx = next.ry = (next.rx + next.ry) / 2;
    next.rx = Math.max(12, next.rx);
    next.ry = Math.max(12, next.ry);
    state.kalman = next;
    return anchorsFromParams(next);
  }

  function stabilizeAnchors(anchors) {
    return kalmanAnchors(anchors);
  }

  function trackAnchorsWithTemplates(img) {
    const updated = [];
    for (let k = 0; k < 4; k++) {
      const tpl = state.anchorTemplates[k];
      const prev = videoToAnalysis(state.anchors[k]);
      let best = { score: Infinity, x: prev.x, y: prev.y };
      const search = 10;
      for (let sy = -search; sy <= search; sy += 2) {
        for (let sx = -search; sx <= search; sx += 2) {
          const cx = Math.round(prev.x + sx), cy = Math.round(prev.y + sy);
          if (cx < tpl.radius || cy < tpl.radius || cx >= img.width - tpl.radius || cy >= img.height - tpl.radius) continue;
          let score = 0, n = 0;
          for (let dy = -tpl.radius; dy <= tpl.radius; dy++) {
            for (let dx = -tpl.radius; dx <= tpl.radius; dx++) {
              const i = ((cy + dy) * img.width + (cx + dx)) * 4;
              const g = img.data[i] * 0.299 + img.data[i+1] * 0.587 + img.data[i+2] * 0.114;
              score += Math.abs(g - tpl.data[n++]);
            }
          }
          score /= tpl.data.length;
          if (score < best.score) best = { score, x: cx, y: cy };
        }
      }
      const candidate = best.score < 28 ? analysisToVideo(best) : state.anchors[k];
      updated.push({
        x: state.anchors[k].x * 0.65 + candidate.x * 0.35,
        y: state.anchors[k].y * 0.65 + candidate.y * 0.35
      });
    }
    state.anchors = stabilizeAnchors(updated);
    rebuildGrid();
  }

  function detectLaser(img) {
    if (!img || !state.calibrated || !state.grid.length) return null;
    const threshold = +els.laserThreshold.value;
    const mode = els.laserMode.value;
    let best = null;
    const scaleX = img.width / els.overlay.width;
    const scaleY = img.height / els.overlay.height;
    const neighborOffsets = [[-3,0],[3,0],[0,-3],[0,3]];

    for (const point of state.grid) {
      const radius = point.captureRadius || Math.max(4, Math.min(els.overlay.width, els.overlay.height) / 180) * state.captureRadiusScale;
      const centerX = point.x * scaleX, centerY = point.y * scaleY;
      const radiusX = Math.max(1, radius * scaleX), radiusY = Math.max(1, radius * scaleY);
      const minX = clamp(Math.floor(centerX - radiusX), 1, img.width - 2);
      const maxX = clamp(Math.ceil(centerX + radiusX), minX + 1, img.width - 2);
      const minY = clamp(Math.floor(centerY - radiusY), 1, img.height - 2);
      const maxY = clamp(Math.ceil(centerY + radiusY), minY + 1, img.height - 2);
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const dx = (x / scaleX) - point.x, dy = (y / scaleY) - point.y;
          if ((dx * dx + dy * dy) > radius * radius) continue;
          const i = (y * img.width + x) * 4;
          const r = img.data[i], g = img.data[i+1], b = img.data[i+2];
          const brightScore = Math.max(r, g, b);
          const redScore = r - (g + b) * 0.48;
          const isBright = brightScore >= threshold && (r + g + b) / 3 >= threshold - 18;
          const isRed = r >= Math.max(150, threshold - 20) && r > g * 1.35 && r > b * 1.25 && redScore > 60;
          const ok = mode === 'bright' ? isBright : isRed;
          if (!ok) continue;
          let neighborLuma = 0;
          for (const [ox, oy] of neighborOffsets) {
            const nx = clamp(x + ox, 0, img.width - 1);
            const ny = clamp(y + oy, 0, img.height - 1);
            const ni = (ny * img.width + nx) * 4;
            neighborLuma += (img.data[ni] + img.data[ni+1] + img.data[ni+2]) / 3;
          }
          const localContrast = (r + g + b) / 3 - neighborLuma / neighborOffsets.length;
          const score = (isRed ? redScore + r : 0) + (isBright ? brightScore * 0.7 + Math.max(0, localContrast) * 2 : 0);
          if (!best || score > best.score) best = { x, y, score };
        }
      }
    }
    if (!best) return null;

    let sx = 0, sy = 0, sw = 0;
    const rad = 5;
    for (let y = Math.max(0, best.y-rad); y <= Math.min(img.height-1, best.y+rad); y++) {
      for (let x = Math.max(0, best.x-rad); x <= Math.min(img.width-1, best.x+rad); x++) {
        const i = (y * img.width + x) * 4;
        const r = img.data[i], g = img.data[i+1], b = img.data[i+2];
        const lum = Math.max(r,g,b);
        const red = r > g*1.3 && r > b*1.2 ? r : 0;
        const matchesMode = mode === 'bright'
          ? lum >= threshold && (r + g + b) / 3 >= threshold - 18
          : red > 0;
        const w = matchesMode ? Math.max(1, lum - threshold + 25) + red : 0;
        if (w > 0) { sx += x*w; sy += y*w; sw += w; }
      }
    }
    const p = analysisToVideo(sw ? { x: sx/sw, y: sy/sw } : best);
    return { x: p.x, y: p.y, nx: p.x / els.overlay.width, ny: p.y / els.overlay.height };
  }

  function refineContourWithOpenCv(img) {
    if (!cvReady() || !state.calibrated || state.anchors.length !== 4) return;
    const current = state.anchors.map(videoToAnalysis);
    const pad = Math.max(12, Math.round(Math.min(img.width, img.height) * .06));
    const x0 = clamp(Math.floor(Math.min(...current.map(p => p.x)) - pad), 0, img.width - 2);
    const y0 = clamp(Math.floor(Math.min(...current.map(p => p.y)) - pad), 0, img.height - 2);
    const x1 = clamp(Math.ceil(Math.max(...current.map(p => p.x)) + pad), x0 + 2, img.width);
    const y1 = clamp(Math.ceil(Math.max(...current.map(p => p.y)) + pad), y0 + 2, img.height);
    const rect = new cv.Rect(x0, y0, x1 - x0, y1 - y0);
    let gray = null, roi = null, blurred = null, edges = null, contours = null, hierarchy = null;
    try {
      gray = imageDataToGray(img);
      roi = gray.roi(rect);
      blurred = new cv.Mat();
      edges = new cv.Mat();
      cv.GaussianBlur(roi, blurred, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
      cv.Canny(blurred, edges, 42, 110);
      contours = new cv.MatVector();
      hierarchy = new cv.Mat();
      cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

      const params = shapeParams(state.anchors);
      const expectedAreaVideo = state.shape === 'rect' ? params.rx * params.ry * 4 : Math.PI * params.rx * params.ry;
      const videoToAnalysisScale = els.analysisCanvas.width / els.overlay.width;
      const expectedArea = expectedAreaVideo * videoToAnalysisScale * videoToAnalysisScale;
      const expectedCenter = centroid(current);
      let best = null;
      for (let i = 0; i < contours.size(); i++) {
        const contour = contours.get(i);
        const area = Math.abs(cv.contourArea(contour));
        const perimeter = cv.arcLength(contour, true);
        if (area < expectedArea * .22 || area > expectedArea * 2.8 || perimeter < 20) {
          contour.delete();
          continue;
        }
        const moments = cv.moments(contour, false);
        if (!moments.m00) {
          contour.delete();
          continue;
        }
        const center = { x: moments.m10 / moments.m00 + x0, y: moments.m01 / moments.m00 + y0 };
        const distance = Math.hypot(center.x - expectedCenter.x, center.y - expectedCenter.y);
        const circularity = perimeter ? (4 * Math.PI * area) / (perimeter * perimeter) : 0;
        const areaScore = Math.exp(-Math.abs(Math.log(area / expectedArea)));
        const centerScore = Math.exp(-distance / Math.max(18, Math.sqrt(expectedArea) * .8));
        const shapeScore = state.shape === 'circle' ? clamp(circularity / .78, 0, 1) : state.shape === 'ellipse' ? clamp(circularity / .62, 0, 1) : .65;
        const colorScore = state.antennaColor ? colorSimilarityAt(img, center.x, center.y) : .5;
        const score = areaScore * .35 + centerScore * .28 + shapeScore * .17 + colorScore * .20;
        if (!best || score > best.score) {
          best?.contour.delete();
          let fit = null;
          if (contour.rows >= 5) {
            try { fit = cv.fitEllipse(contour); } catch {}
          }
          best = { score, contour, area, center, fit, rect: cv.boundingRect(contour) };
        } else {
          contour.delete();
        }
      }

      if (!best || best.score < .52) return;
      const b = best.rect;
      const bx = b.x + x0, by = b.y + y0;
      let cx = best.fit ? best.fit.center.x + x0 : best.center.x;
      let cy = best.fit ? best.fit.center.y + y0 : best.center.y;
      let rx = best.fit ? best.fit.size.width / 2 : b.width / 2;
      let ry = best.fit ? best.fit.size.height / 2 : b.height / 2;
      if (state.shape === 'circle') rx = ry = (rx + ry) / 2;
      const measured = state.shape === 'rect'
        ? [{ x: bx, y: by }, { x: bx + b.width, y: by }, { x: bx + b.width, y: by + b.height }, { x: bx, y: by + b.height }].map(analysisToVideo)
        : [{ x: cx, y: cy - ry }, { x: cx + rx, y: cy }, { x: cx, y: cy + ry }, { x: cx - rx, y: cy }].map(analysisToVideo);
      state.anchors = stabilizeAnchors(measured);
      initializeCvTracking(img);
      rebuildGrid();
    } catch (err) {
    } finally {
      gray?.delete();
      roi?.delete();
      blurred?.delete();
      edges?.delete();
      hierarchy?.delete();
      if (contours) {
        for (let i = 0; i < contours.size(); i++) {
          try { contours.get(i).delete(); } catch {}
        }
        contours.delete();
      }
    }
  }

  function insideAntenna(p) {
    if (state.anchors.length !== 4) return false;
    if (state.shape === 'rect') return pointInPolygon(p, state.anchors);
    const basis = ellipseBasis();
    if (!basis) return false;
    const det = basis.ax.x * basis.ay.y - basis.ax.y * basis.ay.x;
    if (Math.abs(det) < 1e-6) return false;
    const dx = p.x - basis.center.x, dy = p.y - basis.center.y;
    const nx = (dx * basis.ay.y - dy * basis.ay.x) / det;
    const ny = (basis.ax.x * dy - basis.ax.y * dx) / det;
    return nx * nx + ny * ny <= 1.06;
  }

  function pointInPolygon(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      const hit = ((a.y > p.y) !== (b.y > p.y)) && (p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y + 1e-9) + a.x);
      if (hit) inside = !inside;
    }
    return inside;
  }

  function nearestGridPoint(laser) {
    if (!laser || !state.grid.length) return null;
    let best = null, bestD = Infinity;
    for (const p of state.grid) {
      const dx = p.x - laser.x, dy = p.y - laser.y, d = dx * dx + dy * dy;
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (!best) return null;
    const distance = Math.sqrt(bestD);
    if (distance > best.captureRadius) return null;
    return { ...best, distance };
  }

  function clearLaserCandidate() {
    state.laserCandidate = null;
    state.laserCandidateSince = 0;
    state.laserCandidateSeenAt = 0;
  }

  function confirmActive({ automatic = false } = {}) {
    if(stationIsLeica()){void measurePoint(automatic);return false;}
    if (!state.active || !state.laser) {
      if (!automatic) toast('Немає активної точки.');
      return false;
    }
    const id = state.active.id;
    if (state.done.has(id)) {
      if (!automatic) toast(`${id} уже була позначена як знята.`);
      return false;
    }
    state.done.add(id);
    saveState();
    toast(automatic ? `${id}: лазер зафіксовано, точку знято автоматично.` : `${id}: точку знято.`);
    updateUI();
    return true;
  }

  function autoCaptureCandidate(candidate, ts) {
    if (!state.autoCapture || !candidate || state.done.has(candidate.id)) {
      clearLaserCandidate();
      return;
    }
    if (state.laserCandidate?.id !== candidate.id) {
      state.laserCandidate = candidate;
      state.laserCandidateSince = ts;
    }
    state.laserCandidateSeenAt = ts;
    const stableFor = ts - state.laserCandidateSince;
    const cooldown = ts - state.lastAutoCaptureAt;
    if (stableFor < 2000 || cooldown < 600) return;
    if (confirmActive({ automatic: true })) {
      state.lastAutoCaptureAt = ts;
      clearLaserCandidate();
    }
  }

  function draw() {
    const w = els.overlay.width, h = els.overlay.height;
    ctx.clearRect(0, 0, w, h);
    if (!w || !h) return;

    if (!state.figureLocked && state.figure) {
      drawEditableFigure();
    }

    const displayAnchors = state.calibrated && usableAnchors(state.anchors)
      ? state.anchors
      : state.calibrated && usableAnchors(state.calibration)
        ? state.calibration
        : state.figure ? figureAnchors() : [];
    const previewGrid = buildGridPoints(displayAnchors);
    const displayGrid = state.grid.length ? state.grid : previewGrid;
    if (state.calibrated && !state.grid.length && previewGrid.length) state.grid = previewGrid;

    if (displayAnchors.length === 4) {
      ctx.save();
      ctx.lineWidth = Math.max(2, w / 650);
      ctx.strokeStyle = 'rgba(220, 226, 235, .95)';
      if (state.shape === 'rect') {
        ctx.beginPath();
        ctx.moveTo(displayAnchors[0].x, displayAnchors[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(displayAnchors[i].x, displayAnchors[i].y);
        ctx.closePath();
        ctx.stroke();
      } else {
        drawEllipseBoundary(displayAnchors);
      }
      ctx.restore();

      if (state.showLines) drawGridLines(displayAnchors);

      const baseR = Math.max(4, Math.min(w, h) / 180);
      for (const p of displayGrid) {
        const done = isDone(p.id);
        const active = state.active?.id === p.id;
        if (state.showCaptureRadius) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.captureRadius || baseR * state.captureRadiusScale, 0, Math.PI * 2);
          ctx.lineWidth = Math.max(1, baseR * .2);
          ctx.setLineDash([Math.max(3, baseR * .7), Math.max(2, baseR * .45)]);
          ctx.strokeStyle = active ? 'rgba(105,183,255,.95)' : 'rgba(255,255,255,.58)';
          ctx.stroke();
          ctx.setLineDash([]);
        }
        const pointRadius = active ? baseR * 1.65 : baseR;
        const glowRadius = pointRadius * 1.2;
        const glowColor = done ? '78,210,138' : '244,200,74';
        const glow = ctx.createRadialGradient(p.x, p.y, pointRadius * 0.76, p.x, p.y, glowRadius);
        glow.addColorStop(0, `rgba(${glowColor},0)`);
        glow.addColorStop(0.55, `rgba(${glowColor},0.16)`);
        glow.addColorStop(1, `rgba(${glowColor},0)`);
        ctx.beginPath();
        ctx.arc(p.x, p.y, glowRadius, 0, Math.PI * 2);
        ctx.fillStyle = glow;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(p.x, p.y, pointRadius, 0, Math.PI * 2);
        ctx.fillStyle = done ? '#4ed28a' : '#f4c84a';
        ctx.fill();
        if (active) {
          ctx.lineWidth = Math.max(2, baseR * .35);
          ctx.strokeStyle = '#fff';
          ctx.stroke();
        }
        if (state.showLabels) label(p.id, p.x + baseR + 3, p.y - baseR - 1, done ? '#b4f5d1' : active ? '#fff' : '#ffea9a');
      }
    }

    if (state.laser) {
      const r = Math.max(10, Math.min(w, h) / 70);
      ctx.save();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(2, w / 600);
      ctx.beginPath();
      ctx.arc(state.laser.x, state.laser.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(state.laser.x - r * 1.5, state.laser.y);
      ctx.lineTo(state.laser.x + r * 1.5, state.laser.y);
      ctx.moveTo(state.laser.x, state.laser.y - r * 1.5);
      ctx.lineTo(state.laser.x, state.laser.y + r * 1.5);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawEditableFigure() {
    const f = state.figure;
    if (!f) return;
    ctx.save();
    ctx.lineWidth = Math.max(3, els.overlay.width / 360);
    ctx.strokeStyle = '#69b7ff';
    ctx.fillStyle = 'rgba(65, 156, 255, .12)';
    ctx.setLineDash([12, 8]);
    if (state.shape === 'rect') {
      ctx.beginPath();
      ctx.rect(f.cx - f.rx, f.cy - f.ry, f.rx * 2, f.ry * 2);
    } else if (state.shape === 'circle') {
      ctx.beginPath();
      const radius = Math.min(f.rx, f.ry);
      ctx.arc(f.cx, f.cy, radius, 0, Math.PI * 2);
    } else {
      ctx.beginPath();
      ctx.ellipse(f.cx, f.cy, f.rx, f.ry, 0, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#69b7ff';
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(f.cx + f.rx, f.cy + f.ry, Math.max(10, els.overlay.width / 90), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function figureContains(p) {
    if (!state.figure) return false;
    const f = state.figure;
    if (state.shape === 'rect') {
      return Math.abs(p.x - f.cx) <= f.rx && Math.abs(p.y - f.cy) <= f.ry;
    }
    const radius = state.shape === 'circle' ? Math.min(f.rx, f.ry) : null;
    const nx = (p.x - f.cx) / (radius || f.rx);
    const ny = (p.y - f.cy) / (radius || f.ry);
    return nx * nx + ny * ny <= 1;
  }

  function figureHandleHit(p) {
    if (!state.figure) return false;
    const f = state.figure;
    const radius = Math.max(24, Math.min(els.overlay.width, els.overlay.height) / 16);
    return Math.hypot(p.x - (f.cx + f.rx), p.y - (f.cy + f.ry)) <= radius;
  }

  function beginFigureEdit(ev) {
    if (!state.running || state.figureLocked) return;
    ensureFigure();
    const p = canvasPointFromEvent(ev);
    if (!figureHandleHit(p) && !figureContains(p)) return;
    ev.preventDefault();
    els.overlay.setPointerCapture?.(ev.pointerId);
    state.pointerEdit = {
      mode: figureHandleHit(p) ? 'resize' : 'move',
      start: p,
      base: { ...state.figure }
    };
  }

  function moveFigure(ev) {
    if (!state.pointerEdit || state.figureLocked) return;
    ev.preventDefault();
    const p = canvasPointFromEvent(ev);
    const d = { x: p.x - state.pointerEdit.start.x, y: p.y - state.pointerEdit.start.y };
    const base = state.pointerEdit.base;
    const minRadius = Math.max(32, Math.min(els.overlay.width, els.overlay.height) * .04);
    if (state.pointerEdit.mode === 'move') {
      state.figure.cx = clamp(base.cx + d.x, base.rx, els.overlay.width - base.rx);
      state.figure.cy = clamp(base.cy + d.y, base.ry, els.overlay.height - base.ry);
    } else {
      const nextRx = clamp(base.rx + d.x, minRadius, els.overlay.width * .48);
      const nextRy = clamp(base.ry + d.y, minRadius, els.overlay.height * .48);
      if (state.shape === 'circle') {
        const radius = clamp((nextRx + nextRy) / 2, minRadius, Math.min(els.overlay.width, els.overlay.height) * .48);
        state.figure.rx = state.figure.ry = radius;
      } else {
        state.figure.rx = nextRx;
        state.figure.ry = nextRy;
      }
      state.figure.cx = clamp(base.cx, state.figure.rx, els.overlay.width - state.figure.rx);
      state.figure.cy = clamp(base.cy, state.figure.ry, els.overlay.height - state.figure.ry);
    }
    draw();
  }

  function endFigureEdit(ev) {
    if (!state.pointerEdit) return;
    ev?.preventDefault();
    state.pointerEdit = null;
  }

  function drawGridLines(anchors = state.anchors) {
    const { rows, cols } = getGridSize();
    ctx.save();
    ctx.strokeStyle = 'rgba(223, 229, 236, .52)';
    ctx.lineWidth = Math.max(1.2, Math.min(els.overlay.width, els.overlay.height) / 800);

    if (state.shape === 'rect') {
      const [tl, tr, br, bl] = anchors;
      for (let r = 0; r < rows; r++) {
        const v = rows === 1 ? 0 : r / (rows - 1);
        const a = bilerp(tl, tr, br, bl, 0, v);
        const b = bilerp(tl, tr, br, bl, 1, v);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (let c = 0; c < cols; c++) {
        const u = cols === 1 ? 0 : c / (cols - 1);
        const a = bilerp(tl, tr, br, bl, u, 0);
        const b = bilerp(tl, tr, br, bl, u, 1);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    } else {
      const basis = ellipseBasis(anchors);
      if (!basis) return;

      ctx.save();
      drawEllipsePath(basis);
      ctx.clip();

      if (state.clipGridToShape) {
        for (let r = 0; r < rows; r++) {
          const v = rows === 1 ? 0 : -1 + 2 * r / (rows - 1);
          const span = Math.sqrt(Math.max(0, 1 - v * v));
          const a = ellipsePointFromNormalized(-span, v, basis);
          const b = ellipsePointFromNormalized(span, v, basis);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        for (let c = 0; c < cols; c++) {
          const u = cols === 1 ? 0 : -1 + 2 * c / (cols - 1);
          const span = Math.sqrt(Math.max(0, 1 - u * u));
          const a = ellipsePointFromNormalized(u, -span, basis);
          const b = ellipsePointFromNormalized(u, span, basis);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      } else {
        const steps = Math.max(32, rows * cols * 2);
        for (let r = 0; r < rows; r++) {
          const v = rows === 1 ? 0 : -1 + 2 * r / (rows - 1);
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const u = -1 + 2 * i / steps;
            const disk = squareToDisk(u, v);
            const p = ellipsePointFromNormalized(disk.x, disk.y, basis);
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
        for (let c = 0; c < cols; c++) {
          const u = cols === 1 ? 0 : -1 + 2 * c / (cols - 1);
          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const v = -1 + 2 * i / steps;
            const disk = squareToDisk(u, v);
            const p = ellipsePointFromNormalized(disk.x, disk.y, basis);
            if (i === 0) ctx.moveTo(p.x, p.y);
            else ctx.lineTo(p.x, p.y);
          }
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    ctx.restore();
  }

  function drawEllipseBoundary(anchors = state.anchors) {
    const basis = ellipseBasis(anchors);
    if (!basis) return;
    drawEllipsePath(basis);
    ctx.stroke();
  }

  function drawEllipsePath(basis) {
    ctx.beginPath();
    for (let i = 0; i <= 80; i++) {
      const t = i / 80 * Math.PI * 2;
      const x = basis.center.x + Math.cos(t) * basis.ax.x + Math.sin(t) * basis.ay.x;
      const y = basis.center.y + Math.cos(t) * basis.ax.y + Math.sin(t) * basis.ay.y;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  function usableAnchors(anchors) {
    if (!validAnchors(anchors)) return false;
    if (state.shape === 'rect') return true;
    const basis = ellipseBasis(anchors);
    return Math.hypot(basis.ax.x, basis.ax.y) > 4 && Math.hypot(basis.ay.x, basis.ay.y) > 4;
  }

  function circle(x, y, r, fill) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    fill ? ctx.fill() : ctx.stroke();
  }

  function label(text, x, y, color) {
    ctx.save();
    if (state.mirrorCamera) {
      ctx.translate(x, y);
      ctx.scale(-1, 1);
      x = 0;
      y = 0;
    }
    ctx.font = `${Math.max(12, els.overlay.width / 95)}px system-ui,sans-serif`;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,.85)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  function updateStatus() {
    const active = state.active;
    els.currentPoint.textContent = active?.id || '—';
    els.dockPoint.textContent = active?.id || '—';
    if (els.laserStatus) {
      const readyToDetect = state.calibrated && state.grid.length > 0;
      els.laserStatus.textContent = !readyToDetect ? 'Зафіксуй фігуру' : state.laser ? 'Лазер знайдено' : 'Лазер не знайдено';
      els.laserStatus.className = 'pill ' + (state.laser ? 'success' : 'warn');
    }
    els.confirmPointBtn.disabled = !active || !state.laser || isDone(active.id) || (stationIsLeica() && (!serial.ready || !station.tested || (station.busy || interval.active)));
    const waiting = !!(state.autoCapture && active && state.laserCandidate?.id === active.id);
    const remaining = waiting ? Math.max(0, (stationIsLeica()?dwellMs()/1000:2) - (performance.now() - state.laserCandidateSince) / 1000) : 0;
    els.confirmPointBtn.textContent = active && isDone(active.id)
      ? 'Уже знято'
      : waiting ? `Автофіксація ${remaining.toFixed(1)} с` : stationIsLeica() ? (station.busy?'Вимірювання…':'Зняти XYZ') : 'Точку знято';
  }

  function updateUI() {
    const doneCount = state.grid.reduce((count, point) => count + Number(isDone(point.id)), 0);
    const totalCount = state.grid.length || getExpectedGridCount();
    if (els.gridCount) els.gridCount.textContent = `${totalCount} точок`;
    if (els.progressText) els.progressText.textContent = `${doneCount} / ${totalCount}`;
    updateStatus();
    draw();
  }

  function loop(ts) {
    if (!state.running) return;
    if (ts - state.lastAnalysisAt > 110) {
      state.lastAnalysisAt = ts;
      const fresh = els.video.currentTime !== station.lastFrame;
      const img = fresh ? captureAnalysisFrame() : null;
      if (img) {
        station.lastFrame=els.video.currentTime; station.lastFrameAt=ts;
        if (ts - state.lastTrackAt > 360) {
          state.lastTrackAt = ts;
          trackAnchors(img);
        }
        if (ts - state.lastContourAt > 620) {
          state.lastContourAt = ts;
          refineContourWithOpenCv(img);
        }
        const detectedLaser = stationIsLeica() ? strictLaser(img) : detectLaser(img);
        if (detectedLaser) {
          state.laser = detectedLaser;
          const candidate = stationIsLeica() ? Leica.matchPoint(detectedLaser,state.grid) : nearestGridPoint(detectedLaser);
          if (candidate) {
            state.active = candidate;
            state.activeSeenAt = ts;
            if(stationIsLeica())stationAuto(candidate,detectedLaser,ts);else autoCaptureCandidate(candidate, ts);
          } else {
            if(stationIsLeica())stationAuto(null,detectedLaser,ts);
            clearLaserCandidate();
            state.active = null;
            state.activeSeenAt = 0;
          }
        } else {
          if(stationIsLeica())stationAuto(null,null,ts);
          state.laser = null;
          if (state.laserCandidate && ts - state.laserCandidateSeenAt > 300) {
            clearLaserCandidate();
          }
          if (!state.active || ts - state.activeSeenAt > 1600) {
            state.active = null;
          }
        }
        if(stationIsLeica())renderStation();
        updateStatus();
        draw();
      }else if(stationIsLeica()&&ts-station.lastFrameAt>450){validateLive(station.request,null,null,ts);station.dwell=null;clearLaserCandidate();state.laser=null;state.active=null;renderStation();updateStatus();draw();}
    }
    requestAnimationFrame(loop);
  }

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function round2(v) { return Math.round(v * 100) / 100; }
  function round6(v) { return Math.round(v * 1e6) / 1e6; }

  els.overlay.addEventListener('pointerdown', beginFigureEdit);
  els.overlay.addEventListener('pointermove', moveFigure);
  els.overlay.addEventListener('pointerup', endFigureEdit);
  els.overlay.addEventListener('pointercancel', endFigureEdit);

  const mirrorCameraInput = $('mirrorCameraInput');
  mirrorCameraInput.checked = state.mirrorCamera;
  els.cameraFrame.classList.toggle('mirrored', state.mirrorCamera);
  mirrorCameraInput.addEventListener('change', () => {
    state.mirrorCamera = mirrorCameraInput.checked;
    els.cameraFrame.classList.toggle('mirrored', state.mirrorCamera);
    localStorage.setItem('tn_mirror_camera', JSON.stringify(state.mirrorCamera));
    draw();
  });

  els.startCameraBtn.addEventListener('click', async () => {
    if (state.running) {
      stopCamera();
      return;
    }
    els.startCameraBtn.disabled = true;
    try { await startCamera(); }
    finally { els.startCameraBtn.disabled = false; }
  });
  els.fullscreenBtn?.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', () => {
    updateFullscreenButton();
    requestAnimationFrame(draw);
  });
  els.addFigureBtn.addEventListener('click', toggleFigureMenu);
  els.rectShapeBtn.addEventListener('click', () => setShape('rect'));
  els.circleShapeBtn.addEventListener('click', () => setShape('circle'));
  els.ellipseShapeBtn.addEventListener('click', () => setShape('ellipse'));
  els.figureLockInput.addEventListener('change', () => lockFigure(els.figureLockInput.checked));
  els.antennaColorInput?.addEventListener('change', () => {
    invalidateGeometry();
    if (state.figureLocked) {
      const frame = captureAnalysisFrame();
      state.antennaColor = els.antennaColorInput.checked && frame ? captureAntennaColor(frame) : null;
      saveCalibration();
      updateStatus();
    }
  });
  els.rowsInput.addEventListener('change', handleGridSizeChange);
  els.colsInput.addEventListener('change', handleGridSizeChange);
  for (const input of [els.antennaWidthMm, els.antennaHeightMm]) {
    input.addEventListener('input', () => { invalidateGeometry(); saveState(); updateGridPitchInfo(); renderRecords(); });
  }
  els.laserThreshold.addEventListener('input', () => els.thresholdValue.textContent = els.laserThreshold.value);
  if (els.captureRadiusInput) {
    els.captureRadiusInput.value = state.captureRadiusScale;
    els.captureRadiusValue.textContent = `${Number(state.captureRadiusScale).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`;
    els.captureRadiusInput.addEventListener('input', () => {
      state.captureRadiusScale = Number(els.captureRadiusInput.value);
      state.grid.forEach(point => {
        const markerRadius = Math.max(4, Math.min(els.overlay.width || 720, els.overlay.height || 480) / 180);
        point.captureRadius = markerRadius * state.captureRadiusScale;
      });
      localStorage.setItem('tn_capture_radius_scale_v1', JSON.stringify(state.captureRadiusScale));
      els.captureRadiusValue.textContent = `${state.captureRadiusScale.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`;
      draw();
    });
  }
  if (els.showCaptureRadiusInput) {
    els.showCaptureRadiusInput.checked = state.showCaptureRadius;
    els.showCaptureRadiusInput.addEventListener('change', () => {
      state.showCaptureRadius = els.showCaptureRadiusInput.checked;
      localStorage.setItem('tn_show_capture_radius_v1', JSON.stringify(state.showCaptureRadius));
      draw();
    });
  }
  els.confirmPointBtn.addEventListener('click', confirmActive);
  els.showLinesInput?.addEventListener('change', () => { state.showLines = !!els.showLinesInput.checked; saveState(); draw(); });
  els.showLabelsInput?.addEventListener('change', () => { state.showLabels = !!els.showLabelsInput.checked; saveState(); draw(); });
  els.autoCaptureToggle.addEventListener('click', () => {
    if(state.autoCapture){
      disarm('Автовимір точки зупинено.');
    }else if(stationIsLeica()){
      if(autoReady()){
        station.armed=true;
        state.autoCapture=true;
        station.reason='Наводь лазер на наступну точку.';
      }else{
        station.reason='Для автовиміру точок потрібні COM, тест XYZ, камера, зафіксована сітка та фон без лазера.';
      }
    }else{
      state.autoCapture=true;
    }
    renderStation();
    saveState();
    updateStatus();
  });
  els.clipGridInput?.addEventListener('change', () => {
    invalidateGeometry();
    state.clipGridToShape = !!els.clipGridInput.checked;
    saveState();
    rebuildGrid();
    renderRecords();
  });

  els.showLinesInput.checked = !!state.showLines;
  els.showLabelsInput.checked = !!state.showLabels;
  els.autoCaptureToggle.setAttribute('aria-pressed',String(state.autoCapture));
  initProjects();
  loadProject();
  initStation();
  els.thresholdValue.textContent = els.laserThreshold.value;
  updateGridPitchInfo();
  updateUI();

  if ('serviceWorker' in navigator && (window.isSecureContext || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
})();
