(function(){
  "use strict";

  /* ---------------- server config ---------------- */
  const params = new URLSearchParams(location.search);
  const API_BASE = params.get('api') || localStorage.getItem('gs_api_base') || '';
  if (params.get('api')) localStorage.setItem('gs_api_base', params.get('api'));
  const WS_BASE = (API_BASE || location.origin).replace(/^http/, 'ws');

  /* ---------------- constants ---------------- */
  const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const SCALES = {
    chromatic: [0,1,2,3,4,5,6,7,8,9,10,11],
    major:     [0,2,4,5,7,9,11],
    minor:     [0,2,3,5,7,8,10],
    pentatonic:[0,2,4,7,9],
    blues:     [0,3,5,6,7,10],
    wholetone: [0,2,4,6,8,10],
  };
  const HUE_OF = i => ((i%12)+12)%12 * 30;

  function noteAt(rootIdx, semitoneOffset, baseOctave){
    const total = rootIdx + semitoneOffset;
    const octShift = Math.floor(total/12);
    const idx = ((total%12)+12)%12;
    return { name: NOTE_NAMES[idx] + (baseOctave+octShift), pitchClass: idx };
  }

  /* ---------------- dom ---------------- */
  const $ = id => document.getElementById(id);
  const els = {
    app: $('app'), video: $('cam'), stage: $('stage'), gate: $('gate'), startBtn: $('startBtn'),
    dock: $('dock'), dotCam: $('dotCam'), dotAudio: $('dotAudio'), dotServer: $('dotServer'),
    dotHand: $('dotHand'), handLabel: $('handLabel'),
    camLabel: $('camLabel'), audioLabel: $('audioLabel'), serverLabel: $('serverLabel'),
    noteReadout: $('noteReadout'), toneReadout: $('toneReadout'), legend: $('legend'), modeNote: $('modeNote'),
    modeToggle: $('modeToggle'), loopBtn: $('loopBtn'), loopLabel: $('loopLabel'), loopClear: $('loopClear'),
    scaleSel: $('scaleSel'), rootSel: $('rootSel'), octSel: $('octSel'), waveSel: $('waveSel'),
    reverbSlider: $('reverbSlider'), delayToggle: $('delayToggle'), quantToggle: $('quantToggle'), bpmInput: $('bpmInput'),
    muteBtn: $('muteBtn'), volSlider: $('volSlider'), shotBtn: $('shotBtn'),
    jamBtn: $('jamBtn'), jamModal: $('jamModal'), jamClose: $('jamClose'), jamName: $('jamName'),
    jamCode: $('jamCode'), jamJoinBtn: $('jamJoinBtn'), jamCreateBtn: $('jamCreateBtn'), jamWarn: $('jamWarn'),
    roomPill: $('roomPill'), roomCodeLabel: $('roomCodeLabel'), playerList: $('playerList'),
    sessionRecBtn: $('sessionRecBtn'), sessionRecLabel: $('sessionRecLabel'),
    recModal: $('recModal'), recClose: $('recClose'), recMeta: $('recMeta'), recPreview: $('recPreview'),
    recName: $('recName'), recDownloadBtn: $('recDownloadBtn'), recUploadBtn: $('recUploadBtn'), recWarn: $('recWarn'),
    sessionsBtn: $('sessionsBtn'), sessionsModal: $('sessionsModal'), sessionsClose: $('sessionsClose'), sessionsList: $('sessionsList'),
  };
  NOTE_NAMES.forEach((n,i)=>{
    const o=document.createElement('option'); o.value=i; o.textContent=n; if(i===0) o.selected=true;
    els.rootSel.appendChild(o);
  });

  const ctx = els.stage.getContext('2d');
  const legendCtx = els.legend.getContext('2d');
  const proc = document.createElement('canvas');
  proc.width = 80; proc.height = 60;
  const pctx = proc.getContext('2d', { willReadFrequently:true });
  let prevFrame = null;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------------- state ---------------- */
  const state = {
    scale: 'major', root: 0, octaves: 3, wave: 'sine',
    inputMode: 'camera', camAvailable: false,
    pos: {x:0.5, y:0.5}, targetPos: {x:0.5, y:0.5},
    energy: 0, energyTarget: 0, noteActive: false, quantize: false, bpm: 100,
    lastNoteName: null, lastPitchClass: 0,
    recording: false, recStart: 0, recEvents: [], hasLoop: false,
    padDown: false, muted: false, volume: 0.75,
    noteTriggerCount: 0,
    handTrackingMode: 'none', // 'mediapipe' | 'motion' | 'pad' | 'none'
    handSkeleton: null, hand2PrevPinch: false,
  };
  let trail = [];

  /* ---------------- audio graph ---------------- */
  let audioReady = false;
  let liveSynth, quantSynth, loopSynth, filter, delay, reverb, masterGain, part = null;
  let mediaStreamDest = null;

  function buildAudio(){
    filter = new Tone.Filter(1200, 'lowpass');
    delay = new Tone.FeedbackDelay('8n', 0.28); delay.wet.value = 0;
    reverb = new Tone.Reverb({ decay: 3.2, wet: 0.25 });
    masterGain = new Tone.Gain(state.volume).toDestination();
    filter.chain(delay, reverb, masterGain);

    // tap for recording actual audio output
    mediaStreamDest = Tone.getContext().rawContext.createMediaStreamDestination();
    masterGain.connect(mediaStreamDest);

    liveSynth = new Tone.Synth({
      oscillator: { type: state.wave },
      envelope: { attack: 0.06, decay: 0.15, sustain: 0.75, release: 0.4 }
    }).connect(filter);

    quantSynth = new Tone.Synth({
      oscillator: { type: state.wave },
      envelope: { attack: 0.005, decay: 0.12, sustain: 0.1, release: 0.15 }
    }).connect(filter);

    loopSynth = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: state.wave },
      envelope: { attack: 0.02, decay: 0.15, sustain: 0.5, release: 0.3 }
    }).connect(filter);

    Tone.Transport.bpm.value = state.bpm;
    Tone.Transport.start();

    Tone.Transport.scheduleRepeat(()=>{
      if(!state.quantize) return;
      if(state.energy > 0.05){
        const n = pitchFromPos(state.pos);
        quantSynth.triggerAttackRelease(n.name, '16n');
      }
    }, '16n');
  }

  function setWave(w){
    state.wave = w;
    [liveSynth, quantSynth].forEach(s => s && s.set({ oscillator:{ type:w }}));
    if(loopSynth) loopSynth.set({ oscillator:{ type:w }});
  }

  /* ---------------- pitch / filter mapping ---------------- */
  function pitchFromPos(pos){
    const intervals = SCALES[state.scale];
    const total = intervals.length * state.octaves;
    const factor = Math.min(0.999, Math.max(0, 1 - pos.y));
    const step = Math.floor(factor * total);
    const semitone = intervals[step % intervals.length] + 12 * Math.floor(step / intervals.length);
    return noteAt(state.root, semitone, 3);
  }
  function cutoffFromPos(pos){
    const x = Math.min(1, Math.max(0, pos.x));
    return 150 * Math.pow(5000/150, x);
  }

  /* ---------------- real hand tracking (MediaPipe) ---------------- */
  const HAND_EDGES = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],
    [13,17],[17,18],[18,19],[19,20],
    [0,17],
  ];
  const PINCH_RATIO_THRESHOLD = 0.38; // pinch dist / hand-scale, empirical

  let mpHands = null, mpReady = false, latestHandResults = null, mpFrameSkip = 0;

  async function initHandTracking(){
    if(typeof Hands === 'undefined'){ mpReady = false; return false; }
    try{
      mpHands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
      });
      mpHands.setOptions({
        maxNumHands: 2,
        modelComplexity: 1,
        minDetectionConfidence: 0.6,
        minTrackingConfidence: 0.5,
      });
      mpHands.onResults((results) => { latestHandResults = results; });
      mpReady = true;
      return true;
    }catch(e){
      mpReady = false;
      return false;
    }
  }

  function landmarkPalm(lm){
    const idx = [0,5,9,13,17];
    let x=0,y=0;
    idx.forEach(i=>{ x+=lm[i].x; y+=lm[i].y; });
    return { x: x/idx.length, y: y/idx.length };
  }
  function handScale(lm){
    const dx = lm[9].x-lm[0].x, dy = lm[9].y-lm[0].y;
    return Math.sqrt(dx*dx+dy*dy) || 0.0001;
  }
  function pinchRatio(lm){
    const dx = lm[4].x-lm[8].x, dy = lm[4].y-lm[8].y;
    return Math.sqrt(dx*dx+dy*dy) / handScale(lm);
  }

  function processHandFrame(){
    if(!mpReady || !els.video.videoWidth) return;
    mpFrameSkip = (mpFrameSkip+1) % 2; // ~30fps detection is plenty
    if(mpFrameSkip === 0){
      try{ mpHands.send({ image: els.video }); }catch(e){ /* transient */ }
    }

    const hands = latestHandResults && latestHandResults.multiHandLandmarks;
    if(hands && hands.length){
      state.handTrackingMode = 'mediapipe';
      const primary = hands[0];
      const palm = landmarkPalm(primary);
      state.targetPos.x = 1 - palm.x; // mirror to match the mirrored video
      state.targetPos.y = palm.y;
      state.energyTarget = pinchRatio(primary) < PINCH_RATIO_THRESHOLD ? 1 : 0;

      state.handSkeleton = hands.map(h => h.map(p => ({ x: 1-p.x, y: p.y })));

      if(hands.length > 1){
        const second = hands[1];
        const palm2 = landmarkPalm(second);
        const reverbPct = Math.round(Math.min(1, Math.max(0, 1-palm2.y)) * 100);
        if(reverb) reverb.wet.rampTo(reverbPct/100, 0.15);
        els.reverbSlider.value = reverbPct;
        const pinched2 = pinchRatio(second) < PINCH_RATIO_THRESHOLD;
        if(pinched2 && !state.hand2PrevPinch){
          const on = els.delayToggle.classList.toggle('active');
          if(delay) delay.wet.rampTo(on ? 0.32 : 0, 0.2);
        }
        state.hand2PrevPinch = pinched2;
      }
    } else {
      state.energyTarget = 0;
      state.handSkeleton = null;
    }
  }

  function drawHandSkeleton(){
    if(!state.handSkeleton) return;
    const w = els.stage.width, h = els.stage.height;
    state.handSkeleton.forEach((lm, handIdx) => {
      const hue = handIdx === 0 ? HUE_OF(state.lastPitchClass) : 190;
      ctx.strokeStyle = `hsla(${hue}, 85%, 70%, 0.55)`;
      ctx.lineWidth = 1.5;
      HAND_EDGES.forEach(([a,b])=>{
        ctx.beginPath();
        ctx.moveTo(lm[a].x*w, lm[a].y*h);
        ctx.lineTo(lm[b].x*w, lm[b].y*h);
        ctx.stroke();
      });
      lm.forEach((p,i)=>{
        ctx.beginPath();
        ctx.arc(p.x*w, p.y*h, i===8?4:2, 0, Math.PI*2);
        ctx.fillStyle = `hsla(${hue}, 90%, 75%, 0.8)`;
        ctx.fill();
      });
    });
  }

  /* ---------------- fallback: blob motion tracking (no ML) ---------------- */
  async function initCamera(){
    try{
      const stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:'user' }, audio:false });
      els.video.srcObject = stream;
      await els.video.play();
      state.camAvailable = true;
      state.inputMode = 'camera';
      setDot(els.dotCam, true); els.camLabel.textContent = 'cam';
    }catch(e){
      state.camAvailable = false;
      state.inputMode = 'pad';
      setDot(els.dotCam, false); els.camLabel.textContent = 'no cam';
    }
    updateModeUI();
  }

  function trackMotion(){
    if(state.inputMode !== 'camera' || !state.camAvailable || els.video.readyState < 2) return;
    pctx.save();
    pctx.translate(proc.width, 0); pctx.scale(-1,1);
    pctx.drawImage(els.video, 0, 0, proc.width, proc.height);
    pctx.restore();
    const frame = pctx.getImageData(0,0,proc.width,proc.height);
    const data = frame.data;

    if(prevFrame){
      let sumX=0, sumY=0, count=0;
      const total = proc.width*proc.height;
      for(let p=0; p<total; p++){
        const i = p*4;
        const diff = Math.abs(data[i]-prevFrame[i]) + Math.abs(data[i+1]-prevFrame[i+1]) + Math.abs(data[i+2]-prevFrame[i+2]);
        if(diff > 60){
          const x = p % proc.width, y = (p / proc.width) | 0;
          sumX += x; sumY += y; count++;
        }
      }
      if(count > 12){
        state.targetPos.x = sumX/count/proc.width;
        state.targetPos.y = sumY/count/proc.height;
        state.energyTarget = Math.min(1, count/(total*0.12));
      } else {
        state.energyTarget = 0;
      }
    }
    prevFrame = data;
  }

  /* ---------------- pointer / pad fallback ---------------- */
  function bindPad(){
    const setFromEvent = (e)=>{
      const rect = els.stage.getBoundingClientRect();
      const cx = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
      const cy = (e.touches ? e.touches[0].clientY : e.clientY) - rect.top;
      state.targetPos.x = Math.min(1, Math.max(0, cx/rect.width));
      state.targetPos.y = Math.min(1, Math.max(0, cy/rect.height));
    };
    els.stage.addEventListener('pointerdown', e=>{
      if(state.inputMode !== 'pad') return;
      state.padDown = true; setFromEvent(e); state.energyTarget = 1;
    });
    window.addEventListener('pointermove', e=>{
      if(state.inputMode !== 'pad' || !state.padDown) return;
      setFromEvent(e);
    });
    window.addEventListener('pointerup', ()=>{
      if(state.inputMode !== 'pad') return;
      state.padDown = false; state.energyTarget = 0;
    });
  }

  /* ---------------- pattern looper (live performance loop) ---------------- */
  function toggleLoopRecord(){
    if(!state.recording){
      state.recording = true;
      state.recStart = Tone.now();
      state.recEvents = [];
      els.loopBtn.classList.add('live');
      els.loopLabel.textContent = 'Stop';
      setTimeout(()=>{ if(state.recording) toggleLoopRecord(); }, 16000);
    } else {
      state.recording = false;
      els.loopBtn.classList.remove('live');
      els.loopLabel.textContent = 'Loop';
      buildLoop();
    }
  }

  function buildLoop(){
    if(part){ part.dispose(); part = null; }
    const evs = state.recEvents;
    if(evs.length < 2) { state.hasLoop = false; els.loopClear.style.display='none'; return; }
    const notes = [];
    let open = null;
    let endTime = 0;
    evs.forEach(ev=>{
      if(ev.type === 'on'){ open = ev; }
      else if(ev.type === 'off' && open){
        const dur = Math.max(0.06, ev.t - open.t);
        notes.push({ time: open.t, note: open.note, duration: dur });
        endTime = ev.t;
        open = null;
      }
    });
    if(open){ notes.push({ time: open.t, note: open.note, duration: 0.3 }); endTime = open.t + 0.3; }
    if(!notes.length) return;

    part = new Tone.Part((time, value)=>{
      loopSynth.triggerAttackRelease(value.note, value.duration, time);
    }, notes);
    part.loop = true;
    part.loopEnd = Math.max(1, endTime + 0.2);
    part.start(0);
    state.hasLoop = true;
    els.loopClear.style.display = 'inline-flex';
  }

  function clearLoop(){
    if(part){ part.dispose(); part = null; }
    state.hasLoop = false;
    els.loopClear.style.display = 'none';
  }

  /* ---------------- session audio recorder (MediaRecorder -> backend) ---------------- */
  let mediaRecorder = null;
  let recChunks = [];
  let recStartedAt = 0;
  let lastBlob = null;

  function pickMimeType(){
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for(const c of candidates){
      if(window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(c)) return c;
    }
    return '';
  }

  function toggleSessionRecording(){
    if(!audioReady || !mediaStreamDest) return;
    if(!mediaRecorder){
      const mimeType = pickMimeType();
      mediaRecorder = new MediaRecorder(mediaStreamDest.stream, mimeType ? { mimeType } : undefined);
      recChunks = [];
      state.noteTriggerCount = 0;
      mediaRecorder.ondataavailable = e => { if(e.data.size > 0) recChunks.push(e.data); };
      mediaRecorder.onstop = onSessionRecordingStop;
      mediaRecorder.start();
      recStartedAt = performance.now();
      els.sessionRecBtn.classList.add('live');
      els.sessionRecLabel.textContent = 'Stop';
    } else {
      mediaRecorder.stop();
      mediaRecorder = null;
      els.sessionRecBtn.classList.remove('live');
      els.sessionRecLabel.textContent = 'Record audio';
    }
  }

  function onSessionRecordingStop(){
    const durationSec = (performance.now() - recStartedAt) / 1000;
    const blob = new Blob(recChunks, { type: recChunks[0]?.type || 'audio/webm' });
    lastBlob = { blob, durationSec, noteCount: state.noteTriggerCount };
    els.recPreview.src = URL.createObjectURL(blob);
    els.recMeta.textContent = `${durationSec.toFixed(1)}s · ${state.noteTriggerCount} notes · scale: ${state.scale}`;
    els.recName.value = `Aura session ${new Date().toLocaleString()}`;
    els.recWarn.style.display = 'none';
    els.recModal.classList.add('show');
  }

  function downloadRecording(){
    if(!lastBlob) return;
    const ext = lastBlob.blob.type.includes('ogg') ? 'ogg' : 'webm';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(lastBlob.blob);
    a.download = `${(els.recName.value || 'aura-session').replace(/[^\w\-]+/g,'_')}.${ext}`;
    a.click();
  }

  async function uploadRecording(){
    if(!lastBlob) return;
    els.recUploadBtn.disabled = true;
    els.recUploadBtn.textContent = 'Saving…';
    try{
      const form = new FormData();
      form.append('audio', lastBlob.blob, 'session.webm');
      form.append('name', els.recName.value || 'Untitled session');
      form.append('roomCode', mp.inRoom ? mp.code : '');
      form.append('durationSec', String(lastBlob.durationSec));
      form.append('noteCount', String(lastBlob.noteCount));
      form.append('scale', state.scale);
      const res = await fetch(`${API_BASE}/api/recordings`, { method:'POST', body: form });
      if(!res.ok) throw new Error('upload failed');
      els.recWarn.style.display = 'none';
      els.recModal.classList.remove('show');
    }catch(e){
      els.recWarn.textContent = 'Không lưu lên server được — kiểm tra backend đã chạy chưa (' + (API_BASE || location.origin) + ').';
      els.recWarn.style.display = 'block';
    }finally{
      els.recUploadBtn.disabled = false;
      els.recUploadBtn.textContent = 'Save to cloud';
    }
  }

  async function loadSessions(){
    els.sessionsList.innerHTML = '<p class="empty-hint">Loading…</p>';
    try{
      const res = await fetch(`${API_BASE}/api/recordings`);
      const list = await res.json();
      if(!list.length){ els.sessionsList.innerHTML = '<p class="empty-hint">No saved sessions yet.</p>'; return; }
      els.sessionsList.innerHTML = '';
      list.forEach(rec=>{
        const row = document.createElement('div');
        row.className = 'session-row';
        row.innerHTML = `
          <div class="name">${escapeHtml(rec.name)}</div>
          <div class="meta"><span>${new Date(rec.createdAt).toLocaleString()}</span><span>${rec.durationSec ? rec.durationSec.toFixed(1)+'s' : ''} ${rec.noteCount ? '· '+rec.noteCount+' notes' : ''}</span></div>
          <audio controls src="${API_BASE}${rec.url}"></audio>
          <button class="del" data-id="${rec.id}">Delete</button>
        `;
        row.querySelector('.del').addEventListener('click', async ()=>{
          await fetch(`${API_BASE}/api/recordings/${rec.id}`, { method:'DELETE' });
          loadSessions();
        });
        els.sessionsList.appendChild(row);
      });
    }catch(e){
      els.sessionsList.innerHTML = '<p class="empty-hint">Không tải được danh sách — backend chưa chạy?</p>';
    }
  }

  function escapeHtml(s){
    const d = document.createElement('div'); d.textContent = s; return d.innerHTML;
  }

  /* ---------------- multiplayer (WebSocket) ---------------- */
  const mp = {
    inRoom: false, code: null, name: '', ws: null, myId: null,
    players: {}, // id -> { name, x, y, energy, note, pitchClass, noteActive, synth, dispX, dispY, trail }
    pushTimer: null,
  };

  function randCode(){
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = ''; for(let i=0;i<4;i++) s += chars[(Math.random()*chars.length)|0];
    return s;
  }

  function makeRemoteSynth(){
    const s = new Tone.PolySynth(Tone.Synth, { envelope: { attack: 0.05, decay: 0.15, sustain: 0.7, release: 0.4 } });
    if(reverb) s.connect(reverb);
    return s;
  }

  function ensurePlayer(id, name){
    if(!mp.players[id]){
      mp.players[id] = { name: name || 'Player', x:0.5, y:0.5, energy:0, note:null, pitchClass:0,
        noteActive:false, synth: makeRemoteSynth(), dispX:0, dispY:0, trail: [] };
    }
    return mp.players[id];
  }

  function joinRoom(code, name){
    els.jamWarn.style.display = 'none';
    const c = (code || '').toUpperCase().trim();
    if(!c){ els.jamWarn.textContent = 'Nhập mã phòng đi bạn.'; els.jamWarn.style.display='block'; return; }
    mp.code = c;
    mp.name = (name || 'Player').trim().slice(0,16) || 'Player';

    let ws;
    try{
      ws = new WebSocket(`${WS_BASE}/ws?room=${encodeURIComponent(mp.code)}&name=${encodeURIComponent(mp.name)}`);
    }catch(e){
      els.jamWarn.textContent = 'Không kết nối được server realtime.';
      els.jamWarn.style.display = 'block';
      return;
    }

    ws.onopen = () => {
      mp.ws = ws;
      mp.inRoom = true;
      els.jamModal.classList.remove('show');
      els.roomPill.classList.add('show');
      els.roomCodeLabel.textContent = mp.code;
      els.jamBtn.classList.add('active');
      els.jamBtn.textContent = '🌐 ' + mp.code;
      mp.pushTimer = setInterval(pushOwnState, 100);
      renderPlayerList();
    };

    ws.onmessage = (evt) => {
      let msg;
      try{ msg = JSON.parse(evt.data); }catch(e){ return; }
      if(msg.type === 'welcome'){
        mp.myId = msg.id;
        (msg.players||[]).forEach(p => {
          const entry = ensurePlayer(p.id, p.name);
          if(p.state){ entry.x = p.state.x; entry.y = p.state.y; entry.pitchClass = p.state.pitchClass; }
        });
        renderPlayerList();
      } else if(msg.type === 'join'){
        ensurePlayer(msg.id, msg.name);
        renderPlayerList();
      } else if(msg.type === 'leave'){
        const p = mp.players[msg.id];
        if(p){ try{ p.synth.releaseAll(); p.synth.dispose(); }catch(e){} delete mp.players[msg.id]; }
        renderPlayerList();
      } else if(msg.type === 'state'){
        const p = ensurePlayer(msg.id);
        const d = msg.state;
        p.x = d.x; p.y = d.y; p.note = d.note; p.pitchClass = d.pitchClass;
        const active = d.energy > 0.05;
        if(active && !p.noteActive){ p.synth.triggerAttack(d.note, Tone.now()); p.noteActive = true; }
        else if(!active && p.noteActive){ p.synth.triggerRelease(d.note, Tone.now()); p.noteActive = false; }
        else if(active && p.noteActive){ p.synth.setNote && p.synth.setNote(d.note); }
        p.energy = d.energy;
      }
    };

    ws.onclose = () => {
      if(mp.inRoom) leaveRoom(true);
    };
    ws.onerror = () => {
      els.jamWarn.textContent = 'Mất kết nối tới server realtime.';
      els.jamWarn.style.display = 'block';
    };
  }

  function leaveRoom(silent){
    if(mp.pushTimer) clearInterval(mp.pushTimer);
    if(mp.ws){ try{ mp.ws.close(); }catch(e){} }
    Object.values(mp.players).forEach(p => { try{ p.synth.dispose(); }catch(e){} });
    mp.players = {}; mp.ws = null; mp.inRoom = false;
    els.roomPill.classList.remove('show');
    els.jamBtn.classList.remove('active');
    els.jamBtn.textContent = '🌐 Jam';
    if(!silent) renderPlayerList();
  }

  function pushOwnState(){
    if(!mp.inRoom || !mp.ws || mp.ws.readyState !== WebSocket.OPEN) return;
    mp.ws.send(JSON.stringify({
      type: 'state',
      state: { x: state.pos.x, y: state.pos.y, energy: state.energy, note: state.lastNoteName, pitchClass: state.lastPitchClass }
    }));
  }

  function renderPlayerList(){
    const ids = Object.keys(mp.players);
    els.playerList.innerHTML = `<div class="prow"><span class="pdot" style="background:var(--accent)"></span>${mp.name || 'You'} (you)</div>` +
      ids.map(id=>{
        const p = mp.players[id];
        const hue = HUE_OF(p.pitchClass||0);
        return `<div class="prow"><span class="pdot" style="background:hsl(${hue},80%,60%)"></span>${p.name}</div>`;
      }).join('');
  }

  function drawRemotePlayers(){
    const w = els.stage.width, h = els.stage.height;
    Object.values(mp.players).forEach(p=>{
      p.dispX += ((p.x??0.5)*w - p.dispX) * 0.25;
      p.dispY += ((p.y??0.5)*h - p.dispY) * 0.25;
      const hue = HUE_OF(p.pitchClass||0);
      if(p.energy > 0.05) p.trail.push({ x:p.dispX, y:p.dispY, hue, r: 8+30*p.energy, life:1 });
      if(p.trail.length > 30) p.trail.splice(0, p.trail.length-30);
      p.trail = p.trail.filter(pt=>{
        const alpha = Math.max(0, pt.life)*0.4;
        const g = ctx.createRadialGradient(pt.x,pt.y,0,pt.x,pt.y,pt.r);
        g.addColorStop(0, `hsla(${pt.hue},85%,65%,${alpha})`);
        g.addColorStop(1, `hsla(${pt.hue},85%,55%,0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(pt.x,pt.y,pt.r,0,Math.PI*2); ctx.fill();
        pt.life -= 0.05;
        return pt.life > 0;
      });
      ctx.beginPath();
      ctx.arc(p.dispX, p.dispY, 5, 0, Math.PI*2);
      ctx.strokeStyle = `hsla(${hue},85%,70%,0.9)`;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = "10px 'JetBrains Mono', monospace";
      ctx.fillStyle = 'rgba(242,239,234,0.75)';
      ctx.textAlign = 'center';
      ctx.fillText(p.name, p.dispX, p.dispY - 12);
    });
  }

  /* ---------------- visuals ---------------- */
  function resizeCanvas(){
    const rect = els.app.getBoundingClientRect();
    els.stage.width = rect.width; els.stage.height = rect.height;
  }
  window.addEventListener('resize', resizeCanvas);

  function drawVideoCover(){
    const w = els.stage.width, h = els.stage.height;
    if(state.inputMode === 'camera' && state.camAvailable && els.video.videoWidth){
      const vw = els.video.videoWidth, vh = els.video.videoHeight;
      const scale = Math.max(w/vw, h/vh);
      const sw = w/scale, sh = h/scale;
      const sx = (vw-sw)/2, sy = (vh-sh)/2;
      ctx.save();
      ctx.translate(w,0); ctx.scale(-1,1);
      ctx.filter = 'saturate(0.85) brightness(0.72) contrast(1.05)';
      ctx.drawImage(els.video, sx, sy, sw, sh, 0, 0, w, h);
      ctx.restore();
      ctx.filter = 'none';
    } else {
      ctx.fillStyle = '#0B0A14';
      ctx.fillRect(0,0,w,h);
      ctx.strokeStyle = 'rgba(255,255,255,0.04)';
      ctx.lineWidth = 1;
      const step = 40;
      for(let x=0;x<w;x+=step){ ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,h); ctx.stroke(); }
      for(let y=0;y<h;y+=step){ ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(w,y); ctx.stroke(); }
    }
  }

  function drawTrail(){
    const w = els.stage.width, h = els.stage.height;
    const maxLen = reduceMotion ? 14 : 46;
    if(state.energy > 0.03){
      trail.push({ x: state.pos.x*w, y: state.pos.y*h, hue: HUE_OF(state.lastPitchClass), r: 10+50*state.energy, life: 1 });
    }
    if(trail.length > maxLen) trail.splice(0, trail.length-maxLen);
    for(const pt of trail){
      const alpha = Math.max(0, pt.life) * 0.55;
      const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, pt.r);
      grad.addColorStop(0, `hsla(${pt.hue}, 90%, 65%, ${alpha})`);
      grad.addColorStop(1, `hsla(${pt.hue}, 90%, 55%, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI*2); ctx.fill();
      pt.life -= reduceMotion ? 0.09 : 0.045;
    }
    trail = trail.filter(p => p.life > 0);

    if(state.energy > 0.03){
      const cx = state.pos.x*w, cy = state.pos.y*h;
      ctx.beginPath();
      ctx.arc(cx, cy, 6+10*state.energy, 0, Math.PI*2);
      ctx.fillStyle = `hsla(${HUE_OF(state.lastPitchClass)}, 95%, 75%, 0.9)`;
      ctx.shadowColor = `hsla(${HUE_OF(state.lastPitchClass)}, 95%, 65%, 1)`;
      ctx.shadowBlur = 20;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
  }

  function drawLegend(){
    const w = 96, h = 96, cx = w/2, cy = h/2, R = 40;
    legendCtx.clearRect(0,0,w,h);
    for(let i=0;i<12;i++){
      const a0 = (i/12)*Math.PI*2 - Math.PI/2;
      const a1 = ((i+1)/12)*Math.PI*2 - Math.PI/2;
      legendCtx.beginPath();
      legendCtx.moveTo(cx,cy);
      legendCtx.arc(cx,cy,R,a0,a1);
      legendCtx.closePath();
      const active = audioReady && state.energy > 0.05 && i === state.lastPitchClass;
      legendCtx.fillStyle = `hsla(${i*30}, 80%, 60%, ${active ? 0.95 : 0.28})`;
      legendCtx.fill();
    }
    legendCtx.beginPath();
    legendCtx.arc(cx,cy,R*0.42,0,Math.PI*2);
    legendCtx.fillStyle = 'rgba(11,10,20,0.85)';
    legendCtx.fill();
  }

  function updateReadout(){
    const active = state.energy > 0.05;
    els.noteReadout.textContent = active ? state.lastNoteName : '—';
    els.noteReadout.style.color = active ? `hsl(${HUE_OF(state.lastPitchClass)}, 85%, 68%)` : 'var(--accent)';
    const cutoff = cutoffFromPos(state.pos);
    const tonePct = Math.round(Math.min(1, Math.max(0, state.pos.x))*100);
    els.toneReadout.textContent = `TONE ${tonePct}% · CUTOFF ${Math.round(cutoff)}Hz`;
  }

  /* ---------------- main loop ---------------- */
  function tick(){
    if(state.inputMode === 'camera'){
      if(mpReady) processHandFrame();
      else { state.handTrackingMode = 'motion'; trackMotion(); }
    }

    state.pos.x += (state.targetPos.x - state.pos.x) * 0.35;
    state.pos.y += (state.targetPos.y - state.pos.y) * 0.35;
    const rate = state.energyTarget > state.energy ? 0.5 : 0.08;
    state.energy += (state.energyTarget - state.energy) * rate;
    if(state.energy < 0.002) state.energy = 0;

    const n = pitchFromPos(state.pos);
    state.lastNoteName = n.name;
    state.lastPitchClass = n.pitchClass;

    if(audioReady && !state.quantize){
      const cutoff = cutoffFromPos(state.pos);
      filter.frequency.rampTo(cutoff, 0.08);
      const active = state.energy > 0.05;
      if(active){
        const freq = Tone.Frequency(n.name).toFrequency();
        if(!state.noteActive){
          liveSynth.triggerAttack(n.name, Tone.now());
          state.noteActive = true;
          state.noteTriggerCount++;
          if(state.recording) state.recEvents.push({ t: Tone.now()-state.recStart, type:'on', note:n.name });
        } else {
          liveSynth.frequency.rampTo(freq, 0.06);
        }
        liveSynth.volume.rampTo(Tone.gainToDb(0.15+0.6*state.energy), 0.05);
      } else if(state.noteActive){
        liveSynth.triggerRelease(Tone.now());
        state.noteActive = false;
        if(state.recording) state.recEvents.push({ t: Tone.now()-state.recStart, type:'off' });
      }
    } else if(audioReady && state.quantize){
      const cutoff = cutoffFromPos(state.pos);
      filter.frequency.rampTo(cutoff, 0.15);
      if(state.noteActive){ liveSynth.triggerRelease(Tone.now()); state.noteActive = false; }
    }

    drawVideoCover();
    drawHandSkeleton();
    drawTrail();
    if(mp.inRoom) drawRemotePlayers();
    drawLegend();
    updateReadout();

    requestAnimationFrame(tick);
  }

  /* ---------------- ui wiring ---------------- */
  function setDot(el, on){ el.classList.remove('on','off'); el.classList.add(on?'on':'off'); }

  function updateModeUI(){
    els.modeToggle.textContent = state.inputMode === 'camera' ? '✋ Camera' : '🖐 Touch pad';
    if(state.inputMode !== 'camera'){
      els.modeNote.textContent = 'Drag anywhere on screen to play.';
    } else if(mpReady){
      els.modeNote.textContent = 'Pinch thumb + index to play · move hand for pitch/tone · 2nd hand = reverb & echo.';
    } else {
      els.modeNote.textContent = 'Move in front of the camera to play (fallback motion mode).';
    }
  }

  async function pingServer(){
    try{
      const res = await fetch(`${API_BASE}/api/health`, { cache:'no-store' });
      setDot(els.dotServer, res.ok);
      els.serverLabel.textContent = res.ok ? 'api' : 'offline';
    }catch(e){
      setDot(els.dotServer, false);
      els.serverLabel.textContent = 'offline';
    }
  }

  els.startBtn.addEventListener('click', startApp);
  els.startBtn.addEventListener('keydown', e=>{ if(e.key==='Enter'||e.key===' ') startApp(); });

  async function startApp(){
    await Tone.start();
    buildAudio();
    audioReady = true;
    setDot(els.dotAudio, true); els.audioLabel.textContent = 'audio';

    await initCamera();
    if(state.camAvailable){
      const ok = await initHandTracking();
      setDot(els.dotHand, ok);
      els.handLabel.textContent = ok ? 'hand' : 'motion';
    } else {
      setDot(els.dotHand, false);
      els.handLabel.textContent = 'n/a';
    }
    updateModeUI();
    pingServer();

    els.gate.style.display = 'none';
    els.dock.style.display = 'flex';
    resizeCanvas();
    bindPad();
    requestAnimationFrame(tick);
  }

  els.modeToggle.addEventListener('click', ()=>{
    if(state.camAvailable){ state.inputMode = state.inputMode === 'camera' ? 'pad' : 'camera'; }
    else { initCamera(); }
    state.energyTarget = 0;
    updateModeUI();
  });

  els.scaleSel.addEventListener('change', e=> state.scale = e.target.value);
  els.rootSel.addEventListener('change', e=> state.root = parseInt(e.target.value,10));
  els.octSel.addEventListener('change', e=> state.octaves = parseInt(e.target.value,10));
  els.waveSel.addEventListener('change', e=> setWave(e.target.value));

  els.reverbSlider.addEventListener('input', e=>{ if(reverb) reverb.wet.value = e.target.value/100; });
  els.delayToggle.addEventListener('click', ()=>{
    const on = els.delayToggle.classList.toggle('active');
    if(delay) delay.wet.rampTo(on ? 0.32 : 0, 0.2);
  });
  els.quantToggle.addEventListener('click', ()=>{ state.quantize = els.quantToggle.classList.toggle('active'); });
  els.bpmInput.addEventListener('change', e=>{
    state.bpm = Math.min(200, Math.max(60, parseInt(e.target.value,10)||100));
    Tone.Transport.bpm.value = state.bpm;
  });

  els.muteBtn.addEventListener('click', ()=>{
    state.muted = !state.muted;
    els.muteBtn.textContent = state.muted ? '🔇' : '🔊';
    if(masterGain) masterGain.gain.rampTo(state.muted ? 0 : state.volume, 0.1);
  });
  els.volSlider.addEventListener('input', e=>{
    state.volume = e.target.value/100;
    if(!state.muted && masterGain) masterGain.gain.rampTo(state.volume, 0.05);
  });

  els.loopBtn.addEventListener('click', toggleLoopRecord);
  els.loopClear.addEventListener('click', clearLoop);

  els.shotBtn.addEventListener('click', ()=>{
    const link = document.createElement('a');
    link.download = 'aura-gesture-synth.png';
    link.href = els.stage.toDataURL('image/png');
    link.click();
  });

  els.sessionRecBtn.addEventListener('click', toggleSessionRecording);
  els.recClose.addEventListener('click', ()=> els.recModal.classList.remove('show'));
  els.recDownloadBtn.addEventListener('click', downloadRecording);
  els.recUploadBtn.addEventListener('click', uploadRecording);

  els.sessionsBtn.addEventListener('click', ()=>{ els.sessionsModal.classList.add('show'); loadSessions(); });
  els.sessionsClose.addEventListener('click', ()=> els.sessionsModal.classList.remove('show'));

  els.jamBtn.addEventListener('click', ()=>{
    if(mp.inRoom){ leaveRoom(); return; }
    els.jamWarn.style.display = 'none';
    els.jamModal.classList.add('show');
  });
  els.jamClose.addEventListener('click', ()=> els.jamModal.classList.remove('show'));
  els.jamCreateBtn.addEventListener('click', ()=>{
    const code = randCode();
    els.jamCode.value = code;
    joinRoom(code, els.jamName.value);
  });
  els.jamJoinBtn.addEventListener('click', ()=> joinRoom(els.jamCode.value, els.jamName.value));

  window.addEventListener('beforeunload', ()=>{ if(mp.inRoom) leaveRoom(true); });

  resizeCanvas();
  pingServer();
  setInterval(pingServer, 20000);
})();
