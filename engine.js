/* محرك التحليل: يحوّل نقاط MediaPipe Holistic إلى ميزات زمنية،
   ويقارنها بخط الأساس الشخصي، ويُخرج مؤشر التغير والتنبيهات والتقرير.
   لا يحسب أي درجة صدق أو كذب. */
(function (G) {
  'use strict';

  // كل ميزة: المفتاح، الاسم، وصف الارتفاع والانخفاض، وأقل انحراف معياري مسموح (لتجنب القسمة على صفر)
  const FEATS = [
    { k: 'blink', n: 'معدل الرمش', up: 'رمش أكثر من المعتاد', down: 'رمش أقل من المعتاد', min: 3 },
    { k: 'head', n: 'حركة الرأس', up: 'حركة رأس أكثر', down: 'رأس أثبت من المعتاد', min: 0.02 },
    { k: 'yaw', n: 'التفات الرأس', up: 'التفات جانبي أكثر', down: 'نظر مباشر أكثر', min: 0.02 },
    { k: 'pitch', n: 'انخفاض الرأس', up: 'خفض الرأس', down: 'رفع الرأس', min: 0.02 },
    { k: 'brow', n: 'ارتفاع الحاجب', up: 'رفع الحاجبين', down: 'تقطيب أو خفض الحاجبين', min: 0.004 },
    { k: 'lips', n: 'انفراج الشفتين', up: 'فتح الفم أكثر', down: 'ضغط الشفتين', min: 0.006 },
    { k: 'hands', n: 'حركة اليدين', up: 'حركة يدين أكثر', down: 'يدان أثبت من المعتاد', min: 0.04 },
    { k: 'touch', n: 'لمس الوجه', up: 'لمس الوجه أو الرقبة أكثر', down: 'لمس وجه أقل', min: 0.08 },
    { k: 'torso', n: 'حركة الجذع', up: 'تململ في الجلسة', down: 'جذع أثبت من المعتاد', min: 0.015 },
    { k: 'lean', n: 'المسافة من الكاميرا', up: 'ميل للأمام', down: 'ميل للخلف', min: 0.01 },
  ];

  const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const vis = (p) => p && (p.visibility === undefined || p.visibility > 0.5);
  const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  function createSession(opts) {
    opts = Object.assign({ windowSec: 1, threshold: 2.5, minAlertWindows: 2 }, opts || {});
    const S = {
      opts, FEATS,
      windows: [],       // {t0,t1,phase,q,f:{},z:{},c}
      questions: [],     // {id,text,phase,start,end}
      alerts: [],        // {t,q,c,top:[]}
      baseline: null,    // {k:{med,sd,n}}
      phase: 'idle', q: null,
      _acc: null, _prev: null, _ear: [], _blinks: [], _blinkOn: false, _hot: 0, _alertOpen: false, _ema: null,
    };

    S.startQuestion = function (text, phase, t) {
      if (S.q) S.q.end = t;
      if (phase === 'investigation' && S.phase === 'baseline') S.computeBaseline();
      S.phase = phase;
      S.q = { id: S.questions.length + 1, text, phase, start: t, end: null };
      S.questions.push(S.q);
    };
    S.stop = function (t) { if (S.q) S.q.end = t; flush(t, true); S.q = null; S.phase = 'idle'; };

    // يُستدعى لكل إطار: res = نتيجة Holistic، t = الثواني
    S.addFrame = function (res, t) {
      const f = frameFeatures(res, t);
      if (!S._acc) S._acc = { t0: t, sums: {}, cnt: {}, frames: 0 };
      const A = S._acc; A.frames++;
      for (const k in f) if (f[k] != null && isFinite(f[k])) { A.sums[k] = (A.sums[k] || 0) + f[k]; A.cnt[k] = (A.cnt[k] || 0) + 1; }
      if (t - A.t0 >= opts.windowSec) flush(t);
      return f;
    };

    function frameFeatures(res, t) {
      const P = res.poseLandmarks, F = res.faceLandmarks;
      const out = {};
      const prev = S._prev; const dt = prev ? Math.max(1e-3, t - prev.t) : null;
      let sw = null, sm = null;
      if (P && vis(P[11]) && vis(P[12])) { sw = d2(P[11], P[12]); sm = { x: (P[11].x + P[12].x) / 2, y: (P[11].y + P[12].y) / 2 }; out.lean = sw; }
      const scale = sw || (F ? d2(F[234], F[454]) * 2 : null);

      if (F) {
        const fw = d2(F[234], F[454]), fh = d2(F[10], F[152]);
        const ear = (d2(F[159], F[145]) / d2(F[33], F[133]) + d2(F[386], F[374]) / d2(F[362], F[263])) / 2;
        S._ear.push({ t, v: ear }); while (S._ear.length && t - S._ear[0].t > 3) S._ear.shift();
        const ref = median(S._ear.map((e) => e.v));
        const closed = ear < ref * 0.62;
        if (closed && !S._blinkOn) S._blinks.push(t);
        S._blinkOn = closed;
        const midX = (F[234].x + F[454].x) / 2;
        out.yaw = Math.abs(F[1].x - midX) / fw;
        const eyeY = (F[33].y + F[263].y) / 2;
        out.pitch = (F[1].y - eyeY) / Math.max(1e-6, F[152].y - eyeY);
        out.brow = ((F[159].y - F[105].y) + (F[386].y - F[334].y)) / 2 / fh;
        out.lips = d2(F[0], F[17]) / fh;
        if (prev && prev.nose && scale) out.head = d2(F[1], prev.nose) / scale / dt;
      }
      while (S._blinks.length && t - S._blinks[0] > 10) S._blinks.shift();
      if (F) out.blink = S._blinks.length * 6; // لكل دقيقة على نافذة 10 ثوانٍ

      if (P && scale) {
        const wr = [15, 16].map((i) => (vis(P[i]) ? P[i] : null));
        if (prev && prev.wr) {
          let s = 0, n = 0;
          wr.forEach((w, i) => { if (w && prev.wr[i]) { s += d2(w, prev.wr[i]); n++; } });
          if (n) out.hands = s / n / scale / dt;
        }
        // لمس الوجه: يد قريبة من الأنف (نقاط اليد إن وُجدت وإلا المعصم)
        const nose = F ? F[1] : P[0];
        const handPts = [];
        [res.leftHandLandmarks, res.rightHandLandmarks].forEach((h) => { if (h) handPts.push(h[8], h[4], h[0]); });
        wr.forEach((w) => { if (w) handPts.push(w); });
        out.touch = handPts.some((h) => d2(h, nose) < scale * 0.45) ? 1 : 0;
        if (prev && prev.sm && sm) out.torso = d2(sm, prev.sm) / scale / dt;
        S._prev = { t, nose: F ? F[1] : null, wr, sm };
      } else {
        S._prev = { t, nose: F ? F[1] : null, wr: null, sm: null };
      }
      return out;
    }

    function flush(t, final) {
      const A = S._acc; if (!A || !A.frames) { S._acc = null; return; }
      const w = { t0: A.t0, t1: t, phase: S.phase, q: S.q ? S.q.id : null, f: {}, z: {}, c: null, frames: A.frames };
      for (const k in A.sums) w.f[k] = A.sums[k] / A.cnt[k];
      S._acc = final ? null : { t0: t, sums: {}, cnt: {}, frames: 0 };
      if (S.phase === 'idle') return;
      if (S.baseline && S.phase === 'investigation') score(w);
      S.windows.push(w);
    }

    S.computeBaseline = function () {
      const B = {};
      const bw = S.windows.filter((w) => w.phase === 'baseline');
      FEATS.forEach((F) => {
        const v = bw.map((w) => w.f[F.k]).filter((x) => x != null && isFinite(x));
        if (v.length < 5) return;
        const med = median(v), mad = median(v.map((x) => Math.abs(x - med)));
        B[F.k] = { med, sd: Math.max(mad * 1.4826, Math.abs(med) * 0.1, F.min), n: v.length };
      });
      S.baseline = B;
      S.baselineSeconds = bw.reduce((s, w) => s + (w.t1 - w.t0), 0);
      return B;
    };

    function score(w) {
      let ss = 0, n = 0;
      FEATS.forEach((F) => {
        const b = S.baseline[F.k], x = w.f[F.k];
        if (!b || x == null) return;
        const z = Math.max(-6, Math.min(6, (x - b.med) / b.sd));
        w.z[F.k] = z; ss += z * z; n++;
      });
      if (!n) return;
      const raw = Math.sqrt(ss / n);
      S._ema = S._ema == null ? raw : S._ema * 0.5 + raw * 0.5;
      w.c = S._ema;
      if (w.c >= opts.threshold) {
        S._hot++;
        if (S._hot >= opts.minAlertWindows && !S._alertOpen) {
          S._alertOpen = true;
          const a = { t: w.t0, q: w.q, c: w.c, top: topFeats(w.z, 3) };
          S.alerts.push(a); if (S.onAlert) S.onAlert(a);
        }
      } else if (w.c < opts.threshold * 0.8) { S._hot = 0; S._alertOpen = false; }
    }

    function topFeats(z, n, min) {
      return FEATS.filter((F) => z[F.k] != null && Math.abs(z[F.k]) >= (min || 1))
        .sort((a, b) => Math.abs(z[b.k]) - Math.abs(z[a.k])).slice(0, n)
        .map((F) => ({ k: F.k, z: z[F.k], text: z[F.k] > 0 ? F.up : F.down }));
    }

    S.questionReport = function () {
      return S.questions.filter((q) => q.phase === 'investigation').map((q) => {
        const ws = S.windows.filter((w) => w.q === q.id && w.c != null);
        const mz = {};
        FEATS.forEach((F) => { const v = ws.map((w) => w.z[F.k]).filter((x) => x != null); if (v.length) mz[F.k] = v.reduce((a, b) => a + b, 0) / v.length; });
        const cs = ws.map((w) => w.c);
        const mean = cs.length ? cs.reduce((a, b) => a + b, 0) / cs.length : null;
        const peak = cs.length ? Math.max(...cs) : null;
        const level = mean == null ? 'لا بيانات' : peak >= opts.threshold ? 'تغير كبير' : mean >= 1.5 ? 'تغير ملحوظ' : 'ضمن الطبيعي';
        return { id: q.id, text: q.text, start: q.start, end: q.end, n: ws.length, mean, peak, level,
          top: topFeats(mz, 3, 0.8), alerts: S.alerts.filter((a) => a.q === q.id).length };
      });
    };

    S.toJSON = function () {
      return { createdAt: new Date().toISOString(), note: 'مؤشرات تغير عن خط الأساس الشخصي؛ ليست حكماً بالصدق أو الكذب',
        settings: opts, baselineSeconds: S.baselineSeconds || 0, baseline: S.baseline, questions: S.questions,
        alerts: S.alerts, windows: S.windows };
    };
    return S;
  }

  G.CamEngine = { createSession, FEATS };
})(typeof window !== 'undefined' ? window : globalThis);
