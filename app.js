{
'use strict';
const $ = (i) => document.getElementById(i);
const E = window.CamEngine, FEATS = E.FEATS;
const vid = $('vid'), ov = $('ov'), octx = ov.getContext('2d'), tl = $('tl');
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const fmt = (s) => { s = Math.max(0, s || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let holistic = null, ready = false, busy = false, lastT = -1, sendT = 0, isCam = false, stream = null;
let S = null, fpsN = 0, fpsT = performance.now(), qi = { baseline: 0, investigation: 0 };

/* ---------- النموذج ---------- */
async function loadModel() {
  if (holistic) return;
  if (typeof Holistic === 'undefined') { $('status').textContent = 'تعذّر تحميل مكتبة MediaPipe'; return; }
  $('status').textContent = 'جارٍ تحميل نموذج الحركة (قرابة 30 ميغابايت في أول مرة)…';
  holistic = new Holistic({ locateFile: (f) => 'mp/' + f + (/\.(js|wasm)$/.test(f) ? '' : '.txt') });
  holistic.setOptions({ modelComplexity: 1, smoothLandmarks: true, refineFaceLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
  holistic.onResults(onResults);
  try {
    await holistic.initialize();
    ready = true; $('status').textContent = 'النموذج جاهز';
    $('bStart').disabled = false; $('bPlay').disabled = isCam;
  } catch (e) { $('status').textContent = 'فشل تحميل النموذج: ' + e.message; holistic = null; }
}

/* ---------- المصدر ---------- */
$('bFile').onclick = () => $('file').click();
$('file').onchange = (e) => {
  const f = e.target.files[0]; if (!f) return;
  stopCam(); isCam = false;
  vid.srcObject = null; vid.src = URL.createObjectURL(f);
  vid.playbackRate = +$('speed').value;
  document.documentElement.style.setProperty('--mirror', 'none');
  showStage(); loadModel();
};
$('bCam').onclick = async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: false });
  } catch (e) {
    $('status').textContent = 'الكاميرا غير متاحة هنا (معاينة Claude تمنع الكاميرا). استخدم رفع فيديو، أو شغّل النسخة المحلية للكاميرا المباشرة.';
    return;
  }
  isCam = true; vid.src = ''; vid.srcObject = stream;
  document.documentElement.style.setProperty('--mirror', 'scaleX(-1)');
  showStage(); await vid.play(); loadModel();
};
function stopCam() { if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; }
function showStage() { $('empty').hidden = true; $('hud').hidden = false; requestAnimationFrame(loop); }
vid.onloadedmetadata = () => { ov.width = vid.videoWidth; ov.height = vid.videoHeight; $('stage').style.aspectRatio = vid.videoWidth + '/' + vid.videoHeight; };
$('speed').onchange = () => { vid.playbackRate = +$('speed').value; };
$('bPlay').onclick = () => { vid.paused ? vid.play() : vid.pause(); };
vid.onplay = vid.onpause = () => { $('bPlay').textContent = vid.paused ? 'تشغيل' : 'إيقاف مؤقت'; };
vid.onended = () => { if (S && S.phase !== 'idle') endSession(); };

/* ---------- حلقة المعالجة ---------- */
async function loop() {
  if (ready && !busy && vid.readyState >= 2 && !vid.paused && vid.currentTime !== lastT) {
    busy = true; lastT = sendT = vid.currentTime;
    try { await holistic.send({ image: vid }); } catch (e) { console.error(e); }
    busy = false;
  }
  $('hTime').textContent = fmt(vid.currentTime);
  requestAnimationFrame(loop);
}

function onResults(res) {
  fpsN++; const now = performance.now();
  if (now - fpsT > 1000) { $('hFps').textContent = Math.round(fpsN * 1000 / (now - fpsT)) + ' إطار/ث'; fpsN = 0; fpsT = now; }
  draw(res);
  if (S && S.phase !== 'idle') {
    const nw = S.windows.length;
    S.addFrame(res, sendT);
    if (S.windows.length !== nw) onWindow(S.windows[S.windows.length - 1]);
  }
}

/* ---------- رسم الهيكل فوق الفيديو ---------- */
const PC = window.POSE_CONNECTIONS || [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[24,26],[25,27],[26,28]];
const HC = window.HAND_CONNECTIONS || [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
function lines(pts, con, col, w) {
  const W = ov.width, H = ov.height; octx.strokeStyle = col; octx.lineWidth = w; octx.beginPath();
  con.forEach(([a, b]) => { const p = pts[a], q = pts[b]; if (!p || !q || (p.visibility !== undefined && (p.visibility < 0.5 || q.visibility < 0.5))) return; octx.moveTo(p.x * W, p.y * H); octx.lineTo(q.x * W, q.y * H); });
  octx.stroke();
}
function draw(res) {
  const W = ov.width, H = ov.height; if (!W) return;
  octx.clearRect(0, 0, W, H);
  const s = Math.max(1.5, W / 640);
  if (res.poseLandmarks) lines(res.poseLandmarks.slice(0, 25), PC.filter(([a, b]) => a > 10 && b > 10 && a < 25 && b < 25), '#6aa8ff', 3 * s);
  if (res.faceLandmarks) { octx.fillStyle = 'rgba(63,198,180,.8)'; res.faceLandmarks.forEach((p, i) => { if (i % 2) return; octx.fillRect(p.x * W - s / 2, p.y * H - s / 2, s, s); }); }
  [res.leftHandLandmarks, res.rightHandLandmarks].forEach((h) => { if (h) lines(h, HC, '#f2c14e', 2 * s); });
}

/* ---------- الجلسة ---------- */
const list = (id) => $(id).value.split('\n').map((s) => s.trim()).filter(Boolean);
function setStep(n) { [...$('steps').children].forEach((d, i) => { d.className = i < n ? 'done' : i === n ? 'on' : ''; }); }
function ask(text, phase) {
  S.startQuestion(text, phase, vid.currentTime);
  $('qLbl').textContent = (phase === 'baseline' ? 'خط الأساس · ' : 'التحقيق · ') + 'سؤال ' + S.questions.filter((q) => q.phase === phase).length;
  $('qNow').textContent = text;
  $('hPhase').textContent = phase === 'baseline' ? '● خط الأساس' : '● التحقيق';
  $('hPhase').className = 'rec';
}
function nextFrom(phase) {
  const L = list(phase === 'baseline' ? 'qBase' : 'qInv');
  const t = L[qi[phase]] || (phase === 'baseline' ? 'حديث محايد' : 'سؤال إضافي ' + (qi[phase] + 1));
  qi[phase]++; ask(t, phase);
}
$('bStart').onclick = () => {
  S = E.createSession({ threshold: +$('thr').value });
  S.onAlert = onAlert; qi = { baseline: 0, investigation: 0 };
  $('feed').innerHTML = ''; setStep(0);
  nextFrom('baseline');
  if (!isCam) vid.play();
  $('bStart').disabled = true; ['bNext', 'bInv', 'bEnd', 'bCustom'].forEach((b) => { $(b).disabled = false; });
  renderAll();
};
$('bNext').onclick = () => nextFrom(S.phase);
$('bInv').onclick = () => {
  const bs = S.windows.filter((w) => w.phase === 'baseline').length;
  if (bs < 20 && !$('bInv').dataset.ok) { $('bInv').dataset.ok = 1; $('bInv').textContent = 'خط الأساس ' + bs + ' ث فقط · اضغط للمتابعة'; return; }
  $('bInv').disabled = true; $('bInv').textContent = 'ابدأ التحقيق'; delete $('bInv').dataset.ok;
  setStep(1); nextFrom('investigation');
};
$('fCustom').onsubmit = (e) => {
  e.preventDefault(); const t = $('qCustom').value.trim(); if (!t || !S || S.phase === 'idle') return;
  ask(t, S.phase); $('qCustom').value = '';
};
$('bEnd').onclick = endSession;
function endSession() {
  if (!S || S.phase === 'idle') return;
  if (!S.baseline) S.computeBaseline();
  S.stop(vid.currentTime); if (!isCam) vid.pause();
  setStep(2); $('qNow').textContent = 'انتهت الجلسة'; $('qLbl').textContent = 'الحالة';
  $('hPhase').textContent = 'معاينة'; $('hPhase').className = '';
  ['bNext', 'bInv', 'bEnd', 'bCustom'].forEach((b) => { $(b).disabled = true; });
  $('bStart').disabled = false; $('bStart').textContent = 'جلسة جديدة';
  renderAll(); $('report').scrollIntoView({ behavior: 'smooth' });
}
$('thr').oninput = () => { $('thrV').textContent = $('thr').value; $('thrTxt').textContent = $('thr').value; if (S) S.opts.threshold = +$('thr').value; drawTL(); };

/* ---------- العرض الحي ---------- */
function onWindow(w) {
  if (w.c != null) {
    $('gVal').textContent = w.c.toFixed(1);
    $('gVal').style.color = w.c >= S.opts.threshold ? css('--alert') : w.c >= 1.5 ? css('--warn') : css('--base');
    $('gTxt').textContent = w.c >= S.opts.threshold ? 'تغير كبير عن الوضع الطبيعي' : w.c >= 1.5 ? 'تغير ملحوظ' : 'قريب من الوضع الطبيعي';
  } else if (w.phase === 'baseline') {
    $('gVal').textContent = '—'; $('gTxt').textContent = 'جارٍ بناء خط الأساس… ' + S.windows.length + ' ث';
  }
  renderBars(w); drawTL(); if (w.phase === 'investigation') renderReport();
}
function renderBars(w) {
  $('bars').innerHTML = FEATS.map((F) => {
    const z = w.z[F.k]; const has = z != null;
    const pct = has ? Math.min(50, Math.abs(z) / 6 * 50) : 0;
    const col = !has ? 'var(--line)' : Math.abs(z) >= 2 ? (z > 0 ? 'var(--alert)' : 'var(--acc)') : 'var(--base)';
    const pos = has && z < 0 ? 'inset-inline-start:auto;inset-inline-end:50%' : '';
    return `<div class="bar"><span>${F.n}</span><div class="tr"><i style="width:${pct}%;background:${col};${pos}"></i></div><em>${has ? (z > 0 ? '+' : '') + z.toFixed(1) : '—'}</em></div>`;
  }).join('');
}
function onAlert(a) {
  const q = S.questions.find((x) => x.id === a.q);
  const d = document.createElement('div');
  d.innerHTML = `<small>${fmt(a.t)} · ${esc(q ? q.text : '')}</small><br>${esc(a.top.map((x) => x.text).join('، ') || 'تغير مركّب')}`;
  $('feed').prepend(d);
  $('flash').classList.add('on'); setTimeout(() => $('flash').classList.remove('on'), 900);
}

/* ---------- الخط الزمني ---------- */
const LBLW = 120;
function drawTL() {
  const dpr = devicePixelRatio || 1, W = tl.clientWidth, H = tl.clientHeight;
  tl.width = W * dpr; tl.height = H * dpr;
  const c = tl.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  c.font = '12px "IBM Plex Sans Arabic",sans-serif'; c.textBaseline = 'middle';
  const ink = css('--ink'), mute = css('--mute'), line = css('--line');
  const plotL = 8, plotR = W - LBLW, top = 22, ch = 130, hmTop = top + ch + 14, rowH = Math.max(9, (H - hmTop - 6) / FEATS.length);
  c.fillStyle = mute; c.textAlign = 'right';
  c.fillText('مؤشر التغير', W - 6, top + ch / 2);
  FEATS.forEach((F, i) => c.fillText(F.n, W - 6, hmTop + i * rowH + rowH / 2));
  if (!S || !S.windows.length) { c.textAlign = 'center'; c.fillText('ابدأ الجلسة ليظهر الخط الزمني', (plotL + plotR) / 2, top + ch / 2); return; }
  const t0 = S.questions[0].start, t1 = Math.max(S.windows[S.windows.length - 1].t1, t0 + 30);
  const X = (t) => plotR - (t - t0) / (t1 - t0) * (plotR - plotL); // من اليمين لليسار
  const Y = (v) => top + ch - Math.min(6, v) / 6 * ch;
  S.questions.forEach((q, i) => {
    const a = X(q.start), b = X(q.end ?? t1);
    c.fillStyle = q.phase === 'baseline' ? 'rgba(63,198,180,.10)' : i % 2 ? 'rgba(106,168,255,.06)' : 'rgba(106,168,255,.12)';
    c.fillRect(b, top, a - b, ch);
    c.fillStyle = q.phase === 'baseline' ? css('--base') : mute; c.textAlign = 'center';
    if (a - b > 18) c.fillText(q.phase === 'baseline' ? 'أ' + (S.questions.filter((x) => x.phase === 'baseline').indexOf(q) + 1) : 'س' + (S.questions.filter((x) => x.phase === 'investigation').indexOf(q) + 1), (a + b) / 2, top - 10);
  });
  c.strokeStyle = line; c.lineWidth = 1; c.strokeRect(plotL, top, plotR - plotL, ch);
  const thr = S.opts.threshold;
  c.setLineDash([5, 4]); c.strokeStyle = css('--alert'); c.beginPath(); c.moveTo(plotL, Y(thr)); c.lineTo(plotR, Y(thr)); c.stroke(); c.setLineDash([]);
  c.strokeStyle = ink; c.lineWidth = 2; c.beginPath(); let st = false;
  S.windows.forEach((w) => { if (w.c == null) { st = false; return; } const x = X((w.t0 + w.t1) / 2), y = Y(w.c); st ? c.lineTo(x, y) : c.moveTo(x, y); st = true; });
  c.stroke();
  c.fillStyle = css('--alert');
  S.alerts.forEach((a) => { c.beginPath(); c.arc(X(a.t), Y(a.c), 5, 0, 7); c.fill(); });
  S.windows.forEach((w) => {
    const a = X(w.t0), b = X(w.t1);
    FEATS.forEach((F, i) => {
      const z = w.z[F.k]; if (z == null) return;
      const al = Math.min(1, Math.abs(z) / 4);
      c.fillStyle = z > 0 ? `rgba(255,91,79,${al})` : `rgba(106,168,255,${al})`;
      c.fillRect(b, hmTop + i * rowH, Math.max(1, a - b), rowH - 1);
    });
  });
  tl._map = { X, t0, t1, plotL, plotR };
}
tl.onclick = (e) => {
  const m = tl._map; if (!m || isCam) return;
  const r = tl.getBoundingClientRect(), x = e.clientX - r.left;
  if (x < m.plotL || x > m.plotR) return;
  vid.currentTime = m.t0 + (m.plotR - x) / (m.plotR - m.plotL) * (m.t1 - m.t0);
};
new ResizeObserver(() => drawTL()).observe(tl);

/* ---------- التقرير ---------- */
const lvCls = (l) => (l === 'تغير كبير' ? 'h' : l === 'تغير ملحوظ' ? 'm' : 'n');
function renderReport() {
  if (!S) return;
  const R = S.questionReport();
  const bs = S.baselineSeconds || S.windows.filter((w) => w.phase === 'baseline').length;
  $('sum').innerHTML = [[fmt(bs), 'مدة خط الأساس'], [R.length, 'أسئلة تحقيق'], [S.alerts.length, 'تنبيهات'], [R.filter((r) => r.level === 'تغير كبير').length, 'أسئلة بتغير كبير']]
    .map(([v, l]) => `<div><b>${esc(v)}</b><span>${l}</span></div>`).join('');
  $('rows').innerHTML = R.length ? R.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.text)}<br><span class="tag" dir="ltr">${fmt(r.start)} – ${fmt(r.end ?? vid.currentTime)}</span></td><td><span class="lv ${lvCls(r.level)}">${r.level}</span></td><td>${r.mean == null ? '—' : r.mean.toFixed(1)}</td><td>${r.peak == null ? '—' : r.peak.toFixed(1)}</td><td>${esc(r.top.map((x) => x.text).join('، ') || '—')}</td><td>${r.alerts}</td></tr>`).join('')
    : '<tr><td colspan="7" class="tag">لا توجد أسئلة تحقيق بعد</td></tr>';
}
function reportText() {
  const R = S.questionReport();
  return ['تقرير جلسة — كاميرا دعم التحقيق', 'تنبيه: المؤشرات تقيس التغير عن خط الأساس الشخصي، وليست حكماً بالصدق أو الكذب. القرار للمحقق.',
    'مدة خط الأساس: ' + fmt(S.baselineSeconds || 0) + ' · التنبيهات: ' + S.alerts.length, '',
    ...R.map((r, i) => `${i + 1}. ${r.text} [${fmt(r.start)}–${fmt(r.end)}]\n   المستوى: ${r.level} · المتوسط ${r.mean?.toFixed(1) ?? '—'} · الذروة ${r.peak?.toFixed(1) ?? '—'} · تنبيهات ${r.alerts}\n   أبرز التغيرات: ${r.top.map((x) => x.text).join('، ') || '—'}`)].join('\n');
}
async function copy(txt) {
  try { await navigator.clipboard.writeText(txt); $('copyMsg').textContent = 'تم النسخ'; } catch (e) { $('copyMsg').textContent = 'تعذّر النسخ'; }
  setTimeout(() => { $('copyMsg').textContent = ''; }, 2000);
}
$('bCopyR').onclick = () => S && copy(reportText());
$('bCopyJ').onclick = () => S && copy(JSON.stringify(S.toJSON()));
if (window.self === window.top) {
  $('bDl').hidden = false;
  $('bDl').onclick = () => { if (!S) return; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(S.toJSON(), null, 1)], { type: 'application/json' })); a.download = 'session.json'; a.click(); };
}
function renderAll() { renderReport(); drawTL(); }
renderBars({ z: {} });
}
