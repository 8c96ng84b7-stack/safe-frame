/* SAFE FRAME v2 — page wiring. Pure maths lives in logic.js.
   Video frames are drawn into a small canvas, audio is mixed down through
   Web Audio and measured from the samples; neither ever leaves the page. */
(function () {
  'use strict';

  var L = window.SFLogic;
  function $(id) { return document.getElementById(id); }

  /* ---------------------------------------------------------------- state */

  var STORE = {
    get: function (k, d) {
      try {
        var v = localStorage.getItem(k);
        return v === null ? d : JSON.parse(v);
      } catch (e) { return d; }
    },
    set: function (k, v) {
      try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {}
    }
  };

  var MANUAL = L.ITEMS.filter(function (i) { return !i.auto; }).map(function (i) { return i.id; });

  function num(v, d, a, b) {
    if (v === null || v === undefined || v === '') return d;
    var n = Number(v);
    if (!isFinite(n)) n = d;
    return L.clamp(n, a, b);
  }

  function loadZones() {
    var saved = STORE.get('sf.zones', null) || {};
    // v1 kept one set of numbers; they were the Shorts numbers.
    var legacy = {
      top: STORE.get('sf.zone.top', null),
      bot: STORE.get('sf.zone.bot', null),
      rail: STORE.get('sf.zone.rail', null)
    };
    var out = {};
    L.ORDER.forEach(function (id) {
      var d = L.defaultZones(id);
      var s = saved[id] || (id === 'shorts' ? legacy : {}) || {};
      out[id] = {
        top: num(s.top, d.top, 6, 20),
        bot: num(s.bot, d.bot, 14, 34),
        rail: num(s.rail, d.rail, 8, 26),
        railTop: d.railTop,
        railH: d.railH
      };
    });
    return out;
  }

  var state = {
    platform: STORE.get('sf.platform', 'shorts'),
    zones: loadZones(),
    preset: STORE.get('sf.preset', 'speaker'),
    caption: STORE.get('sf.caption', 'Forty Shorts. Not one passed 200 views.'),
    size: L.clamp(Math.round((Number(STORE.get('sf.size', 64)) || 64) / 2) * 2, 40, 96),
    field: L.clamp(Number(STORE.get('sf.field', 80)) || 80, 60, 88),
    scrim: STORE.get('sf.scrim', 'auto'),
    title: STORE.get('sf.title', 'I posted 40 Shorts and every one died at 200 views'),
    on: {
      zones: STORE.get('sf.on.zones', true) !== false,
      ui: STORE.get('sf.on.ui', true) !== false,
      safe: STORE.get('sf.on.safe', true) !== false,
      thirds: STORE.get('sf.on.thirds', false) === true
    },
    checks: {},

    img: null,                     // HTMLImageElement, when a still is loaded
    video: null,                   // HTMLVideoElement, when a clip is loaded
    videoUrl: '',
    media: 'none',                 // none | image | video | demo
    demoTime: 0,
    demoDur: 3,
    demoPlaying: false,
    demoRAF: 0,
    demoCv: null,
    playing: false,

    frames: null,                  // [{t, grid}] luminance ladder
    audio: null,                   // {pcm, sr, channels}
    clip: null,                    // report from L.analyze
    clipName: '',
    clipDur: 0,
    ac: null,                      // AudioContext, made once, lazily
    audioBlocked: false,           // true when this screen cannot decode audio
    analysis: null                 // band stats of the loaded frame
  };
  MANUAL.forEach(function (id) { state.checks[id] = STORE.get('sf.check.' + id, false) === true; });
  if (L.ORDER.indexOf(state.platform) === -1) state.platform = 'shorts';

  /* -------------------------------------------------------------- helpers */

  var toastEl = $('toast');
  var toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.setAttribute('data-show', '1');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.removeAttribute('data-show'); }, 3600);
  }

  function setText(id, v) { var el = $(id); if (el) el.textContent = v; }

  function setVerdict(id, v) {
    var el = $(id);
    if (!el) return;
    el.textContent = v.text;
    if (v.tone && v.tone !== 'none') el.setAttribute('data-tone', v.tone);
    else el.removeAttribute('data-tone');
  }

  function activeZones() {
    if (state.platform === 'all') return L.combinedZones(state.zones);
    return state.zones[state.platform];
  }

  function platformName() {
    if (state.platform === 'all') return 'All 3';
    return L.PLATFORMS[state.platform].name;
  }

  // Text measurement at a large size, scaled down: exact, and only one
  // style write for the life of the page.
  var meas = document.createElement('span');
  meas.className = 'measure';
  meas.setAttribute('aria-hidden', 'true');
  meas.style.fontSize = '200px';
  document.body.appendChild(meas);
  var mCache = {};
  function rawWidth(s) {
    if (mCache[s] !== undefined) return mCache[s];
    meas.textContent = s;
    var w = meas.getBoundingClientRect().width;
    mCache[s] = w;
    return w;
  }
  function measureAt(s, size) { return rawWidth(s) * size / 200; }

  // average advance of the face that actually loaded, in em
  var advEm = 0;
  function advanceEm() {
    if (!advEm) {
      var ref = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz0123';
      advEm = rawWidth(ref) / (ref.length * 200) || 0.582;
    }
    return advEm;
  }
  function budget(maxW) { return L.charBudget(state.size, maxW, advanceEm()); }

  /* ------------------------------------------------------- sample frames */

  function drawPreset(ctx, kind, w, h) {
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    if (kind === 'product') {
      var g1 = ctx.createLinearGradient(0, 0, w * 0.4, h);
      g1.addColorStop(0, '#4a2f1c');
      g1.addColorStop(0.45, '#211309');
      g1.addColorStop(1, '#0a0604');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      var glow = ctx.createRadialGradient(w * 0.62, h * 0.34, 0, w * 0.62, h * 0.34, w * 0.8);
      glow.addColorStop(0, 'rgba(255,196,120,.35)');
      glow.addColorStop(1, 'rgba(255,196,120,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = 'rgba(255,225,190,.10)';
      ctx.fillRect(0, h * 0.7, w, h * 0.004);
      ctx.fillStyle = 'rgba(0,0,0,.28)';
      ctx.fillRect(0, h * 0.705, w, h * 0.295);

      var bx = w * 0.365, bw = w * 0.27, by = h * 0.585, bh = h * 0.235;
      ctx.fillStyle = '#0f0d0b';
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = 'rgba(255,214,170,.20)';
      ctx.fillRect(bx, by, bw * 0.16, bh);
      ctx.fillStyle = '#241a12';
      ctx.fillRect(bx + bw * 0.31, by - h * 0.035, bw * 0.38, h * 0.036);
      ctx.fillStyle = 'rgba(255,120,60,.55)';
      ctx.fillRect(bx, by + bh * 0.34, bw, bh * 0.2);
    } else if (kind === 'edge') {
      var g2 = ctx.createLinearGradient(0, 0, w, h);
      g2.addColorStop(0, '#221634');
      g2.addColorStop(0.6, '#120c1d');
      g2.addColorStop(1, '#06040a');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);

      var arc = ctx.createRadialGradient(w * 0.2, h * 0.7, 0, w * 0.2, h * 0.7, w * 0.9);
      arc.addColorStop(0, 'rgba(150,120,255,.22)');
      arc.addColorStop(1, 'rgba(150,120,255,0)');
      ctx.fillStyle = arc;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = '#efe6ff';
      var rows = [[0.50, 0.42], [0.58, 0.49], [0.42, 0.56]];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        ctx.globalAlpha = 0.9 - i * 0.12;
        roundRect(ctx, w * r[0], h * r[1], w * 0.44, h * 0.026, h * 0.013);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else {
      var g3 = ctx.createLinearGradient(0, 0, w * 0.5, h);
      g3.addColorStop(0, '#22454c');
      g3.addColorStop(0.5, '#0e2228');
      g3.addColorStop(1, '#050b0d');
      ctx.fillStyle = g3;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = 'rgba(255,206,160,.14)';
      ctx.fillRect(w * 0.56, h * 0.1, w * 0.36, h * 0.22);
      ctx.fillStyle = 'rgba(255,206,160,.07)';
      ctx.fillRect(w * 0.56, h * 0.33, w * 0.36, h * 0.04);

      var cx = w * 0.47, hy = h * 0.33, hr = w * 0.115;
      ctx.fillStyle = '#09161a';
      ctx.beginPath();
      ctx.moveTo(cx - w * 0.47, h * 1.02);
      ctx.quadraticCurveTo(cx - w * 0.45, h * 0.62, cx - w * 0.16, h * 0.50);
      ctx.lineTo(cx + w * 0.16, h * 0.50);
      ctx.quadraticCurveTo(cx + w * 0.45, h * 0.62, cx + w * 0.47, h * 1.02);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(cx - w * 0.065, h * 0.39, w * 0.13, h * 0.12);
      ctx.beginPath();
      ctx.ellipse(cx, hy, hr, hr * 1.2, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,180,130,.4)';
      ctx.lineWidth = Math.max(1, w * 0.007);
      ctx.beginPath();
      ctx.ellipse(cx, hy, hr, hr * 1.2, 0, Math.PI * 0.75, Math.PI * 1.35);
      ctx.stroke();
    }

    var vg = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.2, w * 0.5, h * 0.5, w * 0.95);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,.45)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawCover(ctx, src, w, h) {
    var sw = src.videoWidth || src.naturalWidth || src.width || 1080;
    var sh = src.videoHeight || src.naturalHeight || src.height || 1920;
    if (!sw || !sh) return;
    var s = Math.max(w / sw, h / sh);
    var dw = sw * s, dh = sh * s;
    ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  // What the phone preview is showing, drawn into any canvas.
  function drawMedia(ctx, w, h) {
    if (state.media === 'video' && state.video && state.video.readyState >= 2) {
      drawCover(ctx, state.video, w, h);
    } else if (state.media === 'demo' && state.demoCv) {
      ctx.drawImage(state.demoCv, 0, 0, w, h);
    } else if (state.img) {
      drawCover(ctx, state.img, w, h);
    } else {
      drawPreset(ctx, state.preset, w, h);
    }
  }

  /* --------------------------------------------------------- the preview */

  function clearMedia() {
    stopDemo();
    if (state.video) {
      try { state.video.pause(); } catch (e) {}
      try { state.video.removeAttribute('src'); } catch (e) {}
    }
    if (state.videoUrl) {
      try { URL.revokeObjectURL(state.videoUrl); } catch (e) {}
    }
    state.video = null;
    state.videoUrl = '';
    state.img = null;
    state.media = 'none';
    state.demoCv = null;
    state.demoTime = 0;
    state.playing = false;
    state.frames = null;
    state.audio = null;
    state.clip = null;
    state.clipName = '';
    state.clipDur = 0;
    state.audioBlocked = false;
    state.analysis = null;
    $('upload').value = '';
    $('uploadVideo').value = '';
    $('transport').hidden = true;
    $('audioHint').hidden = true;
  }

  function renderMedia() {
    var box = $('media');
    box.innerHTML = '';
    state.demoCv = null;

    if (state.media === 'video' && state.video) {
      box.appendChild(state.video);
      setText('srcName', state.videoName || 'your clip');
      setText('imgSize', (state.video.videoWidth || 0) + ' × ' + (state.video.videoHeight || 0));
    } else if (state.media === 'demo') {
      var cv = document.createElement('canvas');
      cv.width = 360; cv.height = 640;
      cv.setAttribute('role', 'img');
      cv.setAttribute('aria-label', 'Built-in demo clip');
      box.appendChild(cv);
      state.demoCv = cv;
      drawDemo(state.demoTime);
      setText('srcName', 'demo clip');
      setText('imgSize', '3.00 s · built in');
    } else if (state.img) {
      var img = document.createElement('img');
      img.src = state.img.src;
      img.alt = 'Uploaded frame';
      box.appendChild(img);
      setText('srcName', 'your frame');
      setText('imgSize', state.img.naturalWidth + ' × ' + state.img.naturalHeight);
    } else {
      var c = document.createElement('canvas');
      c.width = 360; c.height = 640;
      drawPreset(c.getContext('2d'), state.preset, 360, 640);
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', 'Sample frame: ' + state.preset);
      box.appendChild(c);
      setText('srcName', 'sample · ' + state.preset);
      setText('imgSize', '1080 × 1920');
    }

    Array.prototype.forEach.call($('presets').children, function (b) {
      var id = b.getAttribute('data-preset');
      b.setAttribute('aria-pressed', String(state.media === 'none' && id === state.preset));
    });
    $('resetBtn').hidden = state.media === 'none';
    $('transport').hidden = !(state.media === 'video' || state.media === 'demo');
    analyse();
  }

  function analyse() {
    var c = document.createElement('canvas');
    c.width = 108; c.height = 192;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    drawMedia(ctx, 108, 192);
    var data;
    try { data = ctx.getImageData(0, 0, 108, 192).data; }
    catch (e) { state.analysis = null; renderBg(); renderCaption(); return; }

    var z = activeZones();
    var size = state.size;
    var blockPct = (2 * size * 1.16) / 1920 * 100;      // two lines of reference
    var y1 = 1 - (z.bot + 1.4) / 100;
    var y0 = Math.max(0.02, y1 - Math.max(blockPct, 6) / 100);
    var band = L.bandStats(data, 108, 192, 0.04, 1 - z.rail / 100, y0, y1);

    var top = L.bandStats(data, 108, 192, 0, 1, 0, z.top / 100);
    band.topTone = top.tone;
    band.topClutter = top.clutter;
    state.analysis = band;
    renderBg();
    renderCaption();
  }

  function renderBg() {
    var a = state.analysis;
    var v = $('bgVerdict');
    if (!a) {
      setText('statLum', '—');
      setText('statSd', '—');
      setText('statEdge', '—');
      v.textContent = 'Load a frame to measure the band.';
      v.removeAttribute('data-tone');
      return;
    }
    setText('statLum', Math.round(a.mean / 255 * 100) + '%');
    setText('statSd', 'σ ' + a.sd);
    setText('statEdge', String(a.edge));
    var msg, tone;
    if (a.busy && a.mean > 132) {
      msg = 'Busy and bright behind the caption. White text will come and go — keep the scrim on.';
      tone = 'bad';
    } else if (a.busy) {
      msg = 'Busy band. The caption has to fight the picture; a scrim buys you half a second of reading.';
      tone = 'warn';
    } else if (a.mean > 150) {
      msg = 'Calm but bright. Dark caption text on this band, or a scrim under white.';
      tone = 'warn';
    } else if (a.mean < 40) {
      msg = 'Calm and dark. White captions read cleanly here — no scrim needed.';
      tone = 'good';
    } else {
      msg = 'Calm band, mid tone. This is the background captions are easiest to read on.';
      tone = 'good';
    }
    v.textContent = msg;
    v.setAttribute('data-tone', tone);
  }

  /* ------------------------------------------------- platform + geometry */

  function renderPlatform() {
    var p = state.platform;
    Array.prototype.forEach.call($('pfmt').children, function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-platform') === p));
    });
    $('frame').setAttribute('data-platform', p);
    var all = p === 'all';
    $('zTop').disabled = all;
    $('zBot').disabled = all;
    $('zRail').disabled = all;
    $('zHint').hidden = !all;
    renderZones();
    renderZoneTable();
  }

  function renderZoneTable() {
    var box = $('zoneTable');
    box.innerHTML = '';
    var sets = state.zones;

    function row(id, label, z, color) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'zrow';
      b.setAttribute('data-platform', id);
      b.setAttribute('aria-pressed', String(state.platform === id));
      var topH = Math.max(4, z.top);
      var botH = Math.max(4, z.bot);
      var railW = Math.max(4, z.rail);

      var thumb = document.createElement('span');
      thumb.className = 'zrow__thumb';
      thumb.setAttribute('aria-hidden', 'true');
      var t1 = document.createElement('i');
      t1.className = 'zrow__band'; t1.style.top = '0'; t1.style.height = topH + '%';
      var t2 = document.createElement('i');
      t2.className = 'zrow__band'; t2.style.bottom = '0'; t2.style.height = botH + '%';
      var t3 = document.createElement('i');
      t3.className = 'zrow__rail';
      t3.style.top = z.railTop + '%'; t3.style.bottom = botH + '%'; t3.style.width = railW + '%';
      thumb.appendChild(t1); thumb.appendChild(t2); thumb.appendChild(t3);

      var txt = document.createElement('span');
      txt.className = 'zrow__txt';
      var nm = document.createElement('span');
      nm.className = 'zrow__name';
      var dot = document.createElement('i');
      dot.className = 'zrow__dot';
      dot.style.setProperty('--zc', color);
      nm.appendChild(dot);
      var nmt = document.createElement('span');
      nmt.textContent = label;
      nm.appendChild(nmt);
      var num = document.createElement('span');
      num.className = 'zrow__num';
      num.textContent = z.top + ' · ' + z.bot + ' · ' + z.rail + ' %  —  ' +
        L.px1920(z.top) + ' / ' + L.px1920(z.bot) + ' / ' + L.px1080(z.rail) + ' px';
      txt.appendChild(nm);
      txt.appendChild(num);

      b.appendChild(thumb);
      b.appendChild(txt);
      box.appendChild(b);
    }

    L.ORDER.forEach(function (id) {
      row(id, L.PLATFORMS[id].short, sets[id], L.PLATFORMS[id].color);
    });
    var c = L.combinedZones(sets);
    row('all', 'All 3 · strictest', { top: c.top, bot: c.bot, rail: c.rail, railTop: c.railTop }, '#f4f1e9');
  }

  function renderZones() {
    var z = activeZones();
    var f = $('frame');
    f.style.setProperty('--z-top', z.top + '%');
    f.style.setProperty('--z-bot', z.bot + '%');
    f.style.setProperty('--z-rail', z.rail + '%');
    f.style.setProperty('--z-rail-top', (z.railTop || 36) + '%');
    f.style.setProperty('--field', String(state.field));

    var els = { mockShorts: state.zones.shorts, mockReels: state.zones.reels, mockTiktok: state.zones.tiktok };
    for (var id in els) {
      var el = $(id), mz = els[id];
      if (!el || !mz) continue;
      el.style.setProperty('--mt', mz.top + '%');
      el.style.setProperty('--mb', mz.bot + '%');
      el.style.setProperty('--mr', mz.rail + '%');
      el.style.setProperty('--mrt', mz.railTop + '%');
    }

    f.setAttribute('data-ui', state.on.ui ? 'on' : 'off');
    $('tglZones').checked = state.on.zones;
    $('tglUi').checked = state.on.ui;
    $('tglSafe').checked = state.on.safe;
    $('tglThirds').checked = state.on.thirds;
    $('zones').hidden = !state.on.zones;
    $('safebox').hidden = !(state.on.zones && state.on.safe);
    $('thirds').hidden = !state.on.thirds;

    setText('tagTop', 'UI ' + z.top + '%');
    setText('tagBot', 'UI ' + z.bot + '%');
    setText('tagRail', z.rail + '%');

    var label = state.platform === 'all' ? 'All 3' : L.PLATFORMS[state.platform].short;
    setText('lgTop', 'Top ' + z.top + '% · ' + L.px1920(z.top) + ' px');
    setText('lgBot', 'Bottom ' + z.bot + '% · ' + L.px1920(z.bot) + ' px');
    setText('lgRail', 'Right ' + z.rail + '% · ' + L.px1080(z.rail) + ' px');
    setText('lgSafe', 'Safe box · ' + L.safeBox(z).wPx + ' × ' + L.safeBox(z).hPx + ' px');

    if (state.platform === 'all') {
      setText('lgTopNote', 'Strictest of the three — Shorts ' + state.zones.shorts.top + '%, Reels ' +
        state.zones.reels.top + '%, TikTok ' + state.zones.tiktok.top + '%.');
      setText('lgBotNote', 'Shorts ' + state.zones.shorts.bot + '%, Reels ' + state.zones.reels.bot +
        '%, TikTok ' + state.zones.tiktok.bot + '%.');
      setText('lgRailNote', 'Shorts ' + state.zones.shorts.rail + '%, Reels ' + state.zones.reels.rail +
        '%, TikTok ' + state.zones.tiktok.rail + '%.');
    } else {
      var p = L.PLATFORMS[state.platform];
      setText('lgTopNote', p.topNote.charAt(0).toUpperCase() + p.topNote.slice(1) + '. Nothing readable goes here.');
      setText('lgBotNote', p.botNote.charAt(0).toUpperCase() + p.botNote.slice(1) + '.');
      setText('lgRailNote', 'Like, comment, share — the middle of the height.');
    }

    var shown = activeZones();
    $('zTop').value = shown.top;
    $('zBot').value = shown.bot;
    $('zRail').value = shown.rail;
    setText('zTopVal', $('zTop').value + '%');
    setText('zBotVal', $('zBot').value + '%');
    setText('zRailVal', $('zRail').value + '%');
    fillRange($('zTop'));
    fillRange($('zBot'));
    fillRange($('zRail'));

    $('size').value = state.size;
    $('field').value = state.field;
    setText('sizeVal', state.size + ' px');
    setText('widthVal', state.field + '%' +
      (state.field === 100 - 4 - z.rail ? ' · the safe box' : ''));
    fillRange($('size'));
    fillRange($('field'));

    Array.prototype.forEach.call($('scrimSeg').querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-scrim') === state.scrim));
    });

    var edges = $('edges');
    edges.innerHTML = '';
    if (state.platform === 'all') {
      L.ORDER.forEach(function (id) {
        var mz = state.zones[id];
        var e = document.createElement('i');
        e.style.left = (100 - mz.rail) + '%';
        e.style.top = z.railTop + '%';
        e.style.bottom = z.bot + '%';
        e.style.setProperty('--ec', L.PLATFORMS[id].color);
        var b = document.createElement('b');
        b.textContent = L.PLATFORMS[id].short.charAt(0);
        b.style.top = (-13 + L.ORDER.indexOf(id) * 14) + 'px';
        e.appendChild(b);
        edges.appendChild(e);
      });
    }

    renderCaption();
  }

  function fillRange(el) {
    if (!el) return;
    var min = Number(el.min), max = Number(el.max);
    var p = ((Number(el.value) - min) / (max - min)) * 100;
    el.style.setProperty('--fill', p + '%');
  }

  /* ------------------------------------------------------------- caption */

  function scrimIsOn() {
    if (state.scrim === 'on') return true;
    if (state.scrim === 'off') return false;
    return state.analysis ? L.scrimNeeded(state.analysis) : false;
  }

  function captionGeometry() {
    var on = scrimIsOn();
    var pad = on ? 0.32 * state.size : 0;                 // .16em each side, in 1080 px
    var maxW = state.field / 100 * 1080 - pad;
    var r = L.wrapCaption(state.caption, maxW, function (s) { return measureAt(s, state.size); });
    return { on: on, pad: pad, maxW: maxW, r: r };
  }

  function renderCaption() {
    var g = captionGeometry();
    var r = g.r;

    var inner = $('capInner');
    inner.innerHTML = '';
    inner.setAttribute('data-scrim', g.on ? 'on' : 'off');
    var lightText = g.on ? true : L.captionColor(state.analysis || { mean: 60 }) === 'light';
    inner.setAttribute('data-color', lightText ? 'light' : 'dark');

    if (!r.count) {
      var em = document.createElement('span');
      em.className = 'cap__empty';
      em.textContent = 'your caption';
      inner.appendChild(em);
    } else {
      r.lines.forEach(function (line) {
        var d = document.createElement('div');
        d.className = 'cap__line';
        d.textContent = line.text;
        inner.appendChild(d);
      });
    }
    $('cap').setAttribute('data-state', r.overflow || r.count > 2 ? 'over' : 'ok');

    setText('capCount', r.chars + (r.chars === 1 ? ' char' : ' chars'));
    setText('capRoom', 'fits about ' + budget(g.maxW) + ' per line');
    setText('lineCount', String(r.count));
    setText('widest', r.count ? Math.round(r.widest) + ' px' : '—');
    setText('cpl', r.count ? String(r.charsPerLine) : '—');
    setText('blockH', r.count ? Math.round(r.count * state.size * 1.16) + ' px' : '—');

    var fits = [], worst = null;
    L.ORDER.forEach(function (id) {
      var fit = L.captionFit(id, state.zones[id], {
        field: state.field,
        widestPct: r.count ? (r.widest / 1080 * 100) : 0,
        size: state.size,
        lines: r.count
      });
      fits.push(fit);
      if (!fit.ok && (!worst || fit.overlapPx > worst.overlapPx)) worst = fit;
    });

    var v = $('capVerdict');
    if (!r.count) {
      v.textContent = 'Type a caption to measure it.';
      v.removeAttribute('data-tone');
    } else if (r.overflow) {
      v.setAttribute('data-tone', 'bad');
      v.textContent = (r.longWord ? 'One word is wider than the field. ' : '') +
        r.count + ' lines at ' + state.size + ' px. The field holds ' +
        budget(g.maxW) + ' characters a line; this is ' + r.chars + '.';
    } else if (r.count > 2) {
      v.setAttribute('data-tone', 'bad');
      v.textContent = r.count + ' lines. Two is the point where reading turns into watching — cut ' +
        Math.max(1, r.chars - budget(g.maxW) * 2) + ' characters or drop the size.';
    } else if (worst) {
      v.setAttribute('data-tone', 'warn');
      v.textContent = (worst.id === 'all' ? 'Under the strictest rail' :
        'Under the ' + L.PLATFORMS[worst.id].short + ' action rail') + ': the block loses ' +
        worst.overlapPx + ' px of its last line. Narrow the field to ' +
        (100 - 4 - state.zones[worst.id].rail) + '% or move the text up.';
    } else if (r.count === 2) {
      v.setAttribute('data-tone', 'good');
      v.textContent = 'Two lines, inside the field and clear of all three rails. The widest line uses ' +
        Math.round(r.widest / g.maxW * 100) + '% of it.';
    } else {
      v.setAttribute('data-tone', 'good');
      v.textContent = 'One line, clear of all three rails — and a two-line block is usually read faster at a glance.';
    }

    var list = $('lineList');
    list.innerHTML = '';
    r.lines.forEach(function (line, i) {
      var row = document.createElement('div');
      row.className = 'line-row';
      row.setAttribute('data-over', line.overflow ? '1' : '0');
      var pct = Math.min(100, Math.round(line.width / g.maxW * 100));
      row.innerHTML = '<div class="line-row__txt"><span>L' + (i + 1) + '</span><span>' +
        pct + '%</span></div><div class="line-row__bar"><i style="width:' + pct + '%"></i></div>';
      list.appendChild(row);
    });

    var fitBox = $('fitList');
    fitBox.innerHTML = '';
    fits.forEach(function (fit) {
      var row = document.createElement('li');
      row.className = 'fit__row';
      row.setAttribute('data-ok', fit.ok ? '1' : '0');
      var dot = document.createElement('i');
      dot.className = 'fit__dot';
      dot.style.setProperty('--fb', L.PLATFORMS[fit.id].color);
      var nm = document.createElement('span');
      nm.className = 'fit__name';
      nm.textContent = L.PLATFORMS[fit.id].short;
      var em = document.createElement('em');
      em.textContent = fit.railStart + '% rail';
      nm.appendChild(em);
      var val = document.createElement('span');
      val.className = 'fit__v';
      val.textContent = fit.ok ? 'clear' : '−' + fit.overlapPx + ' px';
      row.appendChild(dot);
      row.appendChild(nm);
      row.appendChild(val);
      fitBox.appendChild(row);
    });

    var fv = $('fitVerdict');
    if (!r.count) {
      fv.textContent = 'Type a caption to compare the three.';
      fv.removeAttribute('data-tone');
    } else if (worst) {
      fv.setAttribute('data-tone', 'bad');
      fv.textContent = 'The block ends at ' + worst.rightEdge + '% of the width on ' +
        (worst.id === 'all' ? 'the strictest rail' : L.PLATFORMS[worst.id].short) +
        ', but its rail starts at ' + worst.railStart + '%. Pull the field in.';
      if (worst.headroom < 0) fv.textContent = 'The block is taller than the safe box on this platform.';
    } else {
      fv.setAttribute('data-tone', 'good');
      fv.textContent = 'Clear of all three rails, with ' + Math.min.apply(null, fits.map(function (f) { return f.headroom; })).toFixed(1) + '% of headroom above the block.';
    }

    var u = frameWidth();
    if (u) $('frame').style.setProperty('--capFs', (u * state.size / 1080) + 'px');

    // the same result, kept visible on the Frame tab
    var st = $('capStatus');
    if (st) {
      if (!r.count) {
        st.textContent = 'Caption block: nothing typed yet.';
        st.removeAttribute('data-tone');
      } else if (worst) {
        st.setAttribute('data-tone', 'bad');
        st.textContent = 'Caption block: everything holds; ' + worst.overlapPx + ' px of it sits under the ' +
          (worst.id === 'all' ? 'strictest' : L.PLATFORMS[worst.id].short) + ' rail.';
      } else {
        st.setAttribute('data-tone', 'good');
        st.textContent = 'Caption block: ' + r.count + (r.count === 1 ? ' line' : ' lines') +
          ', clear of all three rails.';
      }
    }
  }

  /* ---------------------------------------------------------------- hook */

  function buildChecks() {
    var wrap = $('checks');
    wrap.innerHTML = '';
    L.ITEMS.forEach(function (it) {
      var label = document.createElement('label');
      label.className = 'check';
      label.setAttribute('data-id', it.id);
      label.setAttribute('data-pass', '0');

      var box = document.createElement('span');
      box.className = 'check__box';
      box.setAttribute('aria-hidden', 'true');
      box.textContent = '✓';

      var lab = document.createElement('span');
      lab.className = 'check__label';
      lab.textContent = it.label;
      var note = document.createElement('span');
      note.className = 'check__note';
      note.setAttribute('id', 'note-' + it.id);
      lab.appendChild(note);

      var tag = document.createElement('span');
      tag.className = 'check__tag' + (it.auto ? ' check__tag--auto' : '');
      tag.textContent = it.auto ? 'auto' : (it.measured ? 'your call' : it.weight + ' pts');

      label.appendChild(box);
      label.appendChild(lab);
      label.appendChild(tag);
      wrap.appendChild(label);

      if (!it.auto) {
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('id', 'chk-' + it.id);
        input.checked = state.checks[it.id] === true;
        input.addEventListener('change', function () {
          state.checks[it.id] = input.checked;
          STORE.set('sf.check.' + it.id, input.checked);
          renderHook();
        });
        label.appendChild(input);
      }
    });
  }

  function renderHook() {
    var r = L.scoreHook({ title: state.title, checks: state.checks, clip: state.clip });
    setText('scoreNum', String(r.score));
    setText('bandName', r.band.name);
    setText('bandNote', r.band.note);
    $('dial').style.strokeDashoffset = String(326.7 * (1 - r.score / 100));

    setText('titleCount', r.titleLength + ' chars');
    $('twobarFill').style.width = Math.min(100, r.titleLength / 120 * 100) + '%';
    $('twobar').setAttribute('data-state', r.titleLength > 70 ? 'over' : 'ok');
    setText('titleNote', r.titleLength === 0 ? 'the feed shows the first 40'
      : r.titleLength <= 40 ? 'the first 40 are all the feed shows'
      : r.titleLength <= 70 ? 'shown, with the tail clipped on some devices'
      : 'cut mid-word in the feed');

    var notes = {
      digit: r.parts[0].pass ? 'number found in the first 40' : 'no number in the first 40',
      length: r.titleLength === 0 ? 'no title yet'
        : r.parts[1].pass ? r.titleLength + ' characters'
        : r.titleLength < 25 ? 'too short at ' + r.titleLength
        : 'cut after 70 at ' + r.titleLength,
      filler: r.parts[2].pass ? 'starts on the claim' : 'opens with filler'
    };

    L.ITEMS.forEach(function (it, i) {
      var row = document.querySelector('.check[data-id="' + it.id + '"]');
      if (!row) return;
      var part = r.parts[i];
      row.setAttribute('data-pass', part.pass ? '1' : '0');
      row.setAttribute('data-live', part.live ? '1' : '0');
      var input = document.getElementById('chk-' + it.id);
      if (input) input.disabled = !!part.live;
      var tag = row.querySelector('.check__tag');
      if (tag && it.measured) {
        tag.className = 'check__tag' + (part.live ? ' check__tag--clip' : '');
        tag.textContent = part.live ? 'clip' : 'your call';
      }
      if (it.auto || it.measured) {
        var note = $('note-' + it.id);
        if (note) note.textContent = part.note || notes[it.id] || '';
      }
    });

    var tips = $('tips');
    tips.innerHTML = '';
    var open = r.parts.filter(function (p) { return !p.pass; });
    if (!open.length) {
      var li = document.createElement('li');
      li.className = 'empty';
      li.innerHTML = '<b>All nine hold.</b> Post it and read the 24-hour number. If it still sits at 200, the frame is fine and the topic is the problem.';
      tips.appendChild(li);
    } else {
      open.sort(function (a, b) { return b.weight - a.weight; });
      open.slice(0, 5).forEach(function (p) {
        var li = document.createElement('li');
        li.innerHTML = '<div><b>' + p.label + '</b><br>' + p.tip + '</div>';
        tips.appendChild(li);
      });
      if (open.length > 5) {
        var more = document.createElement('li');
        more.className = 'empty';
        more.innerHTML = 'Plus ' + (open.length - 5) + ' more above, worth ' +
          open.slice(5).reduce(function (a, p) { return a + p.weight; }, 0) + ' points.';
        tips.appendChild(more);
      }
    }
  }

  /* ------------------------------------------------- first three seconds */

  function renderMotion() {
    var c = state.clip;

    var box = $('lampsRow');
    box.innerHTML = '';
    var list = c ? c.lamps : L.lamps(null, null);
    if (c && !c.audio && state.audioBlocked) {
      list = list.slice();
      list[0] = { id: 'sound', label: 'Sound', state: 'none', text: 'not decoded here' };
    }
    list.forEach(function (l) {
      var d = document.createElement('div');
      d.className = 'lamp';
      d.setAttribute('data-state', l.state);
      var head = document.createElement('span');
      head.className = 'lamp__l';
      var dot = document.createElement('i');
      dot.className = 'lamp__dot';
      head.appendChild(dot);
      var name = document.createElement('span');
      name.textContent = l.label;
      head.appendChild(name);
      var body = document.createElement('span');
      body.className = 'lamp__t';
      body.textContent = l.text;
      d.appendChild(head);
      d.appendChild(body);
      box.appendChild(d);
    });

    if (!c) {
      setText('statLead', '—');
      setText('statDead', '—');
      setText('statChange', '—');
      setText('statLoop', '—');
      setText('statPeak', '—');
      setText('statLevel', '—');
      setText('statClips', '—');
      setText('statM1', '—');
      setText('statM3', '—');
      setText('statCuts', '—');
      setText('statGap', '—');
      setVerdict('soundVerdict', { tone: 'none', text: 'Load a clip, or the demo, to measure the head.' });
      setVerdict('levelVerdict', { tone: 'none', text: 'No audio measured yet.' });
      setVerdict('motionVerdict', { tone: 'none', text: 'The frame ladder is sampled by drawing the video into a 24 × 42 grid.' });
      setVerdict('loopVerdict', { tone: 'none', text: 'The loop needs a last frame and a first.' });
      $('fixes').innerHTML = '<li class="empty">Load a vertical clip — or press “Try the demo clip” — and this becomes a measurement instead of a checklist.</li>';
      setText('clipName', 'no clip loaded');
      setText('clipMeta', '—');
      return;
    }

    var a = c.audio, m = c.motion, lv = c.level;
    setText('statLead', a ? L.fmtSec(a.lead) : '—');
    setText('statDead', a ? Math.round(a.silentMs) + ' ms' : '—');
    setText('statChange', m && m.firstChange !== null ? L.fmtSec(m.firstChange) : '—');
    setText('statLoop', m ? m.loopMatch + '%' : '—');
    setText('statPeak', lv ? lv.peakDb + ' dB' : '—');
    setText('statLevel', lv ? Math.round(lv.medianDb) + ' dB' : '—');
    setText('statClips', lv ? String(lv.clips) : '—');
    setText('statM1', m ? Math.round(m.motionFirst * 1000) / 10 + '%' : '—');
    setText('statM3', m ? Math.round(m.motionAfter * 1000) / 10 + '%' : '—');
    setText('statCuts', m ? String(m.cuts.length) : '—');
    setText('statGap', m ? Math.round(m.loopGap * 100) + '%' : '—');

    setVerdict('soundVerdict', c && !c.audio && state.audioBlocked
      ? { tone: 'none', text: 'This screen has no Web Audio, so the sound track cannot be measured here. The picture checks below still run.' }
      : L.deadAirVerdict(a));
    setVerdict('levelVerdict', L.loudnessVerdict(lv));
    setVerdict('motionVerdict', L.motionVerdict(m));
    setVerdict('loopVerdict', L.loopVerdict(m));

    var fixes = $('fixes');
    fixes.innerHTML = '';
    (c.fixes || []).forEach(function (f) {
      var li = document.createElement('li');
      li.setAttribute('data-tone', f.tone);
      li.textContent = f.text;
      fixes.appendChild(li);
    });

    setText('clipName', state.clipName || 'clip');
    var bits = [];
    if (state.clipDur) bits.push(L.fmtSec(state.clipDur));
    if (state.frames) bits.push(state.frames.length + ' frames');
    else bits.push(c.audio ? 'audio only' : 'no picture');
    setText('clipMeta', bits.join(' · '));
    renderStrip();
  }

  function addMark(box, pct, text, cls) {
    var i = document.createElement('i');
    i.style.left = Math.max(0, Math.min(100, pct)) + '%';
    if (cls) i.className = cls;
    var b = document.createElement('b');
    b.textContent = text;
    i.appendChild(b);
    box.appendChild(i);
  }

  function renderStrip() {
    var bars = $('stripBars'), dead = $('stripDead'), marks = $('stripMarks');
    bars.innerHTML = '';
    dead.innerHTML = '';
    marks.innerHTML = '';
    var c = state.clip;
    if (!c) return;
    var audio = c.audio;

    if (state.audio && audio) {
      var env = L.envelope(state.audio.pcm, state.audio.sr, 76, 0, 3);
      var top = 0.0001;
      for (var i = 0; i < env.length; i++) if (env[i] > top) top = env[i];
      for (var j = 0; j < env.length; j++) {
        var v = env[j];
        var h = Math.max(4, Math.min(100, Math.pow(v / top, 0.55) * 100));
        var bar = document.createElement('i');
        bar.style.height = h + '%';
        var t = (j + 0.5) / env.length * 3;
        if (inRuns(audio.runs, t)) bar.className = 'is-quiet';
        bars.appendChild(bar);
      }
      audio.runs.forEach(function (r) {
        var d = document.createElement('i');
        d.style.left = (Math.max(0, r.start) / 3 * 100) + '%';
        d.style.width = Math.max(0.8, (Math.min(3, r.end) - r.start) / 3 * 100) + '%';
        dead.appendChild(d);
      });
      if (audio.audible && audio.lead < 2.95) {
        addMark(marks, audio.lead / 3 * 100, L.fmtSec(audio.lead), 'mark--sound');
      }
    } else if (c.motion && c.motion.steps && c.motion.steps.length) {
      // no audio to draw (or none decodable here): show the frame ladder instead
      var steps = c.motion.steps, top2 = 0.001, k;
      for (k = 0; k < steps.length; k++) if (steps[k].d > top2) top2 = steps[k].d;
      for (k = 0; k < steps.length; k++) {
        var bar = document.createElement('i');
        bar.className = 'is-move';
        bar.style.height = Math.max(4, Math.min(100, steps[k].d / top2 * 100)) + '%';
        bars.appendChild(bar);
      }
    }

    if (c.motion && c.motion.firstChange !== null && c.motion.firstChange <= 3) {
      addMark(marks, c.motion.firstChange / 3 * 100, L.fmtSec(c.motion.firstChange), 'mark--change');
    }
    if (c.motion) {
      var last = document.createElement('i');
      last.style.left = '100%';
      last.className = 'mark--loop';
      marks.appendChild(last);
    }
    if (state.clipDur && state.clipDur < 2.9) {
      addMark(marks, state.clipDur / 3 * 100, 'end', 'mark--end');
    }
  }

  function inRuns(runs, t) {
    for (var i = 0; i < runs.length; i++) {
      if (t >= runs[i].start && t <= runs[i].end) return true;
    }
    return false;
  }

  /* ------------------------------------------------------------- the demo */

  function drawDemo(t) {
    var cv = state.demoCv;
    if (!cv) return;
    var ctx = cv.getContext('2d');
    var w = cv.width, h = cv.height;
    ctx.clearRect(0, 0, w, h);
    var zoom = t < 1 ? 1 : 1 + Math.min(0.09, (t - 1) * 0.05);
    ctx.save();
    if (zoom !== 1) {
      ctx.translate(w / 2, h / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-w / 2, -h / 2);
    }
    drawPreset(ctx, t < 1 ? 'speaker' : 'product', w, h);
    ctx.restore();
    ctx.save();
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(255,255,255,.8)';
    ctx.fillText('DEMO · ' + (Math.round(t * 100) / 100).toFixed(2) + ' s', 14, h - 18);
    ctx.restore();
  }

  function requestFrame(fn) {
    if (window.requestAnimationFrame) return window.requestAnimationFrame(fn);
    return setTimeout(fn, 60);
  }

  function stopDemo() {
    state.demoPlaying = false;
    if (state.demoRAF && window.cancelAnimationFrame) window.cancelAnimationFrame(state.demoRAF);
    state.demoRAF = 0;
  }

  function playDemo() {
    stopDemo();
    state.demoPlaying = true;
    state.playing = true;
    syncPlayBtn();
    var t0 = now() - state.demoTime * 1000;
    function tick() {
      if (!state.demoPlaying) return;
      var t = (now() - t0) / 1000;
      if (t >= state.demoDur) {
        t = state.demoDur;
        state.demoPlaying = false;
        state.playing = false;
        syncPlayBtn();
      }
      state.demoTime = t;
      drawDemo(t);
      syncTransport(t);
      if (state.demoPlaying) state.demoRAF = requestFrame(tick);
    }
    tick();
  }

  function now() {
    return (window.performance && window.performance.now) ? window.performance.now() : Date.now();
  }

  function startDemo() {
    clearMedia();
    var d = L.synthDemo();
    state.media = 'demo';
    state.demoTime = 0;
    state.demoDur = d.duration;
    state.frames = d.frames;
    state.audio = { pcm: d.pcm, sr: d.sr, channels: 1, sourceRate: d.sr };
    state.clipDur = d.duration;
    state.clipName = 'demo clip';
    state.clip = L.analyze(d.pcm, d.sr, d.frames, d.duration);
    renderMedia();
    renderTransport();
    renderMotion();
    renderHook();
    playDemo();
    if (document.body.getAttribute('data-tab') === 'frame') setTab('motion', false);
    toast('Demo clip: 0.72 s of dead air, a frozen first second, a cut at 1.00 s and no loop. Find the three fixes.');
  }

  /* --------------------------------------------------------------- video */

  function loadVideoFile(file) {
    if (/^audio\//.test(file.type) || /\.(m4a|mp3|wav|aac|ogg)$/i.test(file.name)) {
      loadAudioOnly(file);
      return;
    }
    var url;
    try { url = URL.createObjectURL(file); } catch (e) { toast('This screen cannot open that file.'); return; }
    clearMedia();
    var v = document.createElement('video');
    v.setAttribute('playsinline', '');
    v.setAttribute('webkit-playsinline', '');
    v.muted = true;
    v.loop = true;
    v.preload = 'auto';
    v.className = 'vid';
    v.src = url;
    state.video = v;
    state.videoUrl = url;
    state.videoName = file.name;
    state.clipName = file.name;
    state.media = 'video';

    v.addEventListener('loadedmetadata', function () {
      state.clipDur = v.duration || 0;
      $('scrub').max = String(Math.max(1000, Math.round(state.clipDur * 1000)));
      renderMedia();
      renderTransport();
      setText('clipName', file.name);
      setText('clipMeta', (v.videoWidth || 0) + ' × ' + (v.videoHeight || 0) + ' · ' + L.fmtSec(state.clipDur));
    });
    v.addEventListener('loadeddata', function () { sampleFrames(); });
    v.addEventListener('seeked', function () { if (!state.playing) analyse(); });
    v.addEventListener('timeupdate', function () { syncTransport(v.currentTime || 0); });
    v.addEventListener('pause', function () { state.playing = false; syncPlayBtn(); });
    v.addEventListener('play', function () { state.playing = true; syncPlayBtn(); });
    v.addEventListener('error', function () {
      toast('That video would not open. An iPhone .mov may need exporting as H.264 MP4 first.');
    });

    renderMedia();
    decodeAudio(file);
  }

  function loadAudioOnly(file) {
    clearMedia();
    state.clipName = file.name;
    setText('clipName', file.name);
    setText('clipMeta', 'audio only');
    decodeAudio(file);
    renderMotion();
  }

  // Draw the clip into a 24 x 42 grid at the sample times. Seeks are
  // sequential and each one has a timeout, because iOS fires `seeked`
  // late (or not at all for the first frame).
  function sampleFrames() {
    var v = state.video;
    if (!v) return;
    var dur = v.duration || state.clipDur || 3;
    var times = L.sampleTimes(dur);
    var frames = [];
    var i = 0;
    var c = document.createElement('canvas');
    c.width = 24; c.height = 42;
    var ctx = c.getContext('2d', { willReadFrequently: true });

    function step() {
      if (i >= times.length) {
        state.frames = frames;
        finishClip(dur, true);
        try { v.currentTime = 0.001; } catch (e) {}
        return;
      }
      var t = times[i++];
      var settled = false;
      var timer = 0;
      function finish() {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        v.removeEventListener('seeked', onSeek);
        try {
          ctx.drawImage(v, 0, 0, 24, 42);
          var d = ctx.getImageData(0, 0, 24, 42).data;
          frames.push({ t: t, grid: L.luminanceGrid(d, 24, 42, 24, 42) });
        } catch (e) {}
        step();
      }
      function onSeek() { setTimeout(finish, 34); }
      setText('clipMeta', 'reading ' + i + ' / ' + times.length + ' frames');
      v.addEventListener('seeked', onSeek);
      timer = setTimeout(finish, 900);
      try {
        if (Math.abs(v.currentTime - t) < 0.012) setTimeout(finish, 40);
        else v.currentTime = t;
      } catch (e) { finish(); }
    }
    step();
  }

  function monoPcm(ab, rate) {
    var ch = ab.numberOfChannels;
    var len = ab.length;
    var mono = new Float32Array(len);
    var c, i;
    for (c = 0; c < ch; c++) {
      var d = ab.getChannelData(c);
      for (i = 0; i < len; i++) mono[i] += d[i] / ch;
    }
    return resampleTo(mono, ab.sampleRate, rate);
  }

  function resampleTo(mono, src, rate) {
    if (!rate || rate >= src) return mono;
    var ratio = src / rate;
    var n = Math.floor(mono.length / ratio);
    var out = new Float32Array(n);
    for (var j = 0; j < n; j++) {
      var a = Math.floor(j * ratio), b = Math.min(mono.length, Math.floor((j + 1) * ratio));
      var s = 0;
      for (var k = a; k < b; k++) s += mono[k];
      out[j] = s / Math.max(1, b - a);
    }
    return out;
  }

  // WAV is raw PCM, so it can be read without Web Audio — which the iPhone
  // screen does not provide. An audio-only export from any editor is one tap.
  function parseWav(buf) {
    try {
      var v = new DataView(buf);
      if (v.byteLength < 44) return null;
      function tag(at) {
        return String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
      }
      if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
      var pos = 12, fmt = null, dataStart = -1, dataLen = 0;
      while (pos + 8 <= v.byteLength) {
        var id = tag(pos);
        var size = v.getUint32(pos + 4, true);
        var body = pos + 8;
        if (id === 'fmt ') {
          fmt = { format: v.getUint16(body, true), channels: v.getUint16(body + 2, true),
                  rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
        } else if (id === 'data') {
          dataStart = body;
          dataLen = Math.min(size, v.byteLength - body);
          break;
        }
        pos = body + size + (size % 2);
      }
      if (!fmt || dataStart < 0 || !fmt.rate) return null;
      var ch = fmt.channels || 1;
      var bits = fmt.bits || 16;
      if (fmt.format === 3 && bits === 32) { /* float32 */ }
      else if (fmt.format !== 1) return null;
      var bytes = bits / 8;
      if (!bytes) return null;
      var frames = Math.floor(dataLen / (bytes * ch));
      var mono = new Float32Array(frames);
      for (var i = 0; i < frames; i++) {
        var sum = 0;
        for (var c = 0; c < ch; c++) {
          var o = dataStart + (i * ch + c) * bytes;
          var val;
          if (bits === 16) val = v.getInt16(o, true) / 32768;
          else if (bits === 8) val = (v.getUint8(o) - 128) / 128;
          else if (bits === 24) val = ((v.getInt8(o + 2) << 16) | (v.getUint8(o + 1) << 8) | v.getUint8(o)) / 8388608;
          else if (bits === 32 && fmt.format === 3) val = v.getFloat32(o, true);
          else if (bits === 32) val = v.getInt32(o, true) / 2147483648;
          else return null;
          sum += val;
        }
        mono[i] = sum / ch;
      }
      return { pcm: mono, sr: fmt.rate, channels: ch };
    } catch (e) { return null; }
  }

  function audioUnavailable() {
    state.audioBlocked = true;
    var hint = $('audioHint');
    hint.hidden = false;
    hint.textContent = 'This screen does not provide Web Audio, so the sound cannot be decoded here. The picture checks still run — open the page in Safari or on a computer for the dead-air and level numbers.';
    renderMotion();
  }

  function decodeAudio(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var buf = reader.result;
      var wav = parseWav(buf);
      if (wav) {
        state.audioBlocked = false;
        state.audio = { pcm: resampleTo(wav.pcm, wav.sr, 8000), sr: 8000,
                        channels: wav.channels, sourceRate: wav.sr, wav: true };
        $('audioHint').hidden = true;
        finishClip(state.clipDur);
        return;
      }
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) { audioUnavailable(); return; }
      var ac;
      try {
        if (!state.ac) state.ac = new C();
        ac = state.ac;
      } catch (e) { audioUnavailable(); return; }
      var done = false;
      function ok(ab) {
        if (done || !ab) return;
        done = true;
        var pcm = monoPcm(ab, 8000);
        state.audioBlocked = false;
        state.audio = { pcm: pcm, sr: 8000, channels: ab.numberOfChannels, sourceRate: ab.sampleRate };
        $('audioHint').hidden = true;
        finishClip(state.clipDur);
      }
      function fail() {
        if (done) return;
        done = true;
        state.audioBlocked = true;
        var hint = $('audioHint');
        hint.hidden = false;
        hint.textContent = 'The audio track of this file would not decode on this screen. Drop the audio-only export (m4a, wav) next to it, or open the page in Safari or on a computer.';
        finishClip(state.clipDur);
      }
      try {
        var p = ac.decodeAudioData(buf, ok, fail);
        if (p && p.then) p.then(function (ab) { ok(ab); }, function () { fail(); });
      } catch (e) { fail(); }
    };
    reader.onerror = function () { audioUnavailable(); };
    reader.readAsArrayBuffer(file);
  }

  function finishClip(dur, announce) {
    if (dur) state.clipDur = dur;
    var a = state.audio;
    state.clip = L.analyze(a ? a.pcm : null, a ? a.sr : 8000, state.frames, state.clipDur);
    if (!state.clipName) state.clipName = state.media === 'demo' ? 'demo clip' : 'clip';
    renderMotion();
    renderHook();
    if (announce && state.clip) {
      var bits = [];
      if (state.clip.audio) bits.push('sound in ' + L.fmtSec(state.clip.audio.lead));
      if (state.clip.motion) {
        bits.push(state.clip.motion.firstChange === null ? 'nothing moves'
          : 'first change ' + L.fmtSec(state.clip.motion.firstChange));
      }
      if (bits.length) toast('Measured: ' + bits.join(' · ') + '. The 3 SEC tab has the fixes.');
    }
  }

  /* ----------------------------------------------------------- transport */

  function currentDur() {
    if (state.media === 'video' && state.video && state.video.duration) return state.video.duration;
    if (state.media === 'demo') return state.demoDur;
    return 0;
  }

  function syncTransport(t) {
    var dur = currentDur();
    setText('clock', L.fmtSec(t));
    setText('durLabel', L.fmtSec(dur));
    if (dur > 0) {
      var max = Number($('scrub').max) || 3000;
      $('scrub').value = String(Math.round(L.clamp(t / dur, 0, 1) * max));
      fillRange($('scrub'));
    }
    var head = $('stripHead');
    if (head) head.style.left = (L.clamp(t / 3, 0, 1) * 100) + '%';
  }

  function syncPlayBtn() {
    var b = $('playBtn');
    if (!b) return;
    b.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
    b.innerHTML = state.playing
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="5" width="3.6" height="14" rx="1.1" fill="currentColor"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.1" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5 18.5 12 8 18.5Z" fill="currentColor"/></svg>';
  }

  function togglePlay() {
    if (state.media === 'video' && state.video) {
      if (state.video.paused) {
        var p = state.video.play();
        if (p && p.catch) p.catch(function () {});
        state.playing = true;
      } else {
        state.video.pause();
        state.playing = false;
      }
      syncPlayBtn();
    } else if (state.media === 'demo') {
      if (state.demoPlaying) {
        stopDemo();
        state.playing = false;
        syncPlayBtn();
      } else {
        if (state.demoTime >= state.demoDur - 0.03) state.demoTime = 0;
        playDemo();
      }
    }
  }

  function seek(t) {
    t = Math.max(0, t);
    if (state.media === 'video' && state.video) {
      try { state.video.currentTime = t; } catch (e) {}
    } else if (state.media === 'demo') {
      stopDemo();
      state.playing = false;
      syncPlayBtn();
      state.demoTime = t;
      drawDemo(t);
    }
    syncTransport(t);
    if (state.media === 'video') setTimeout(analyse, 120);
  }

  function renderTransport() {
    var on = state.media === 'video' || state.media === 'demo';
    $('transport').hidden = !on;
    if (!on) return;
    var dur = currentDur();
    $('scrub').max = String(Math.max(1000, Math.round(dur * 1000)));
    syncTransport(state.media === 'demo' ? state.demoTime : (state.video ? state.video.currentTime : 0));
    syncPlayBtn();
  }

  /* --------------------------------------------------------------- image */

  function loadImageFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        clearMedia();
        state.img = img;
        state.media = 'image';
        renderMedia();
        renderMotion();
        renderHook();
      };
      img.onerror = function () { toast('That image could not be read.'); };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  /* ------------------------------------------------------------- layout */

  function frameWidth() {
    var f = $('frame');
    return f ? Math.round(f.getBoundingClientRect().width) : 0;
  }

  function layout() {
    var stage = $('stage');
    var h = stage.clientHeight;
    var w = stage.clientWidth;
    if (!h || !w) return;
    var availH = h - 4;
    var availW = w - 20 - 9 - 6;
    var ph = Math.min(availH, availW * 16 / 9);
    ph = Math.max(150, Math.floor(ph));
    stage.style.setProperty('--phoneH', ph + 'px');

    var u = ph * 9 / 16;
    var f = $('frame');
    f.style.setProperty('--mockFs', (u * 0.028).toFixed(2) + 'px');
    f.style.setProperty('--tagFs', Math.max(6.5, u * 0.042).toFixed(2) + 'px');
    f.style.setProperty('--capFs', (u * state.size / 1080).toFixed(2) + 'px');

    // ruler: one tick every 4%, labelled at the zone edges
    var z = activeZones();
    var ruler = $('ruler');
    ruler.innerHTML = '';
    var marks = [0, z.top, 50, 100 - z.bot, 100];
    for (var p = 0; p <= 100; p += 4) {
      var i = document.createElement('i');
      i.style.top = p + '%';
      if (marks.indexOf(p) !== -1) {
        i.className = 'major';
        var b = document.createElement('b');
        b.textContent = p + '%';
        i.appendChild(b);
      }
      ruler.appendChild(i);
    }
    ruler.style.height = ph + 'px';
  }

  /* ----------------------------------------------------------------- tabs */

  var TABS = ['frame', 'caption', 'motion', 'hook'];
  function setTab(name, focus) {
    document.body.setAttribute('data-tab', name);
    TABS.forEach(function (t) {
      var on = t === name;
      var tab = $('tab-' + t);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
    });
    try { sessionStorage.setItem('sf.tab', name); } catch (e) {}
    if (focus) $('tab-' + name).focus();
    var panel = $('panel-' + name);
    var dockH = document.querySelector('.dock').getBoundingClientRect().height;
    var top = panel.getBoundingClientRect().top;
    if (top < dockH - 2) {
      window.scrollBy({ top: top - dockH - 10, behavior: 'smooth' });
    }
    if (name === 'motion') renderStrip();
  }

  /* --------------------------------------------------------------- export */

  function exportPng() {
    try {
      var W = 1080, H = 1920;
      var c = document.createElement('canvas');
      c.width = W; c.height = H;
      var ctx = c.getContext('2d');
      drawMedia(ctx, W, H);

      var z = activeZones();
      var bot = z.bot / 100 * H;
      var top = z.top / 100 * H;
      var rail = z.rail / 100 * W;
      var railTop = (z.railTop || 36) / 100 * H;

      if (state.on.zones) {
        ctx.save();
        ctx.fillStyle = 'rgba(255,78,35,.16)';
        ctx.fillRect(0, 0, W, top);
        ctx.fillRect(0, H - bot, W, bot);
        ctx.fillRect(W - rail, railTop, rail, H - bot - railTop);
        ctx.strokeStyle = 'rgba(255,78,35,.95)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(0, top); ctx.lineTo(W, top);
        ctx.moveTo(0, H - bot); ctx.lineTo(W, H - bot);
        ctx.moveTo(W - rail, railTop); ctx.lineTo(W - rail, H - bot);
        ctx.stroke();
        if (state.on.safe) {
          ctx.setLineDash([10, 10]);
          ctx.strokeStyle = 'rgba(255,255,255,.5)';
          ctx.lineWidth = 2;
          ctx.strokeRect(W * 0.04, top, W - rail - W * 0.04, H - bot - top);
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      var g = captionGeometry();
      var r = g.r;
      if (r.count) {
        var lh = state.size * 1.16;
        var blockH = lh * r.count;
        var yBottom = H - bot - H * 0.02;
        var yTop = yBottom - blockH;
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        var cx = W * 0.04 + (W * (1 - 0.04 - z.rail / 100)) / 2;
        ctx.font = '800 ' + state.size + 'px Pretendard, "Helvetica Neue", Arial, sans-serif';
        if (g.on) {
          ctx.fillStyle = 'rgba(0,0,0,.66)';
          roundRect(ctx, cx - g.maxW / 2 - g.pad / 2, yTop - state.size * 0.14,
            g.maxW + g.pad, blockH + state.size * 0.28, state.size * 0.12);
          ctx.fill();
        }
        ctx.fillStyle = g.on || L.captionColor(state.analysis || { mean: 60 }) === 'light'
          ? '#ffffff' : '#0b0b0c';
        r.lines.forEach(function (line, i) {
          ctx.fillText(line.text, cx, yTop + lh * (i + 0.5));
        });
        ctx.restore();
      }

      ctx.save();
      ctx.font = '500 22px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText('SAFE FRAME · ' + platformName() + ' · ' + z.top + '/' +
        z.bot + '/' + z.rail + ' · ' + L.safeBox(z).wPx + ' × ' + L.safeBox(z).hPx,
        W * 0.04, H - bot - 14);
      ctx.restore();

      var a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = 'safe-frame.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      toast('Frame card saved. On a phone, this opens the share sheet.');
    } catch (e) {
      toast('This device would not render the card. The preview above is still accurate.');
    }
  }

  /* ----------------------------------------------------------------- wire */

  function on(id, ev, fn) {
    var el = $(id);
    if (el) el.addEventListener(ev, fn);
  }

  function bind() {
    on('upload', 'change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      if (!/^image\//.test(f.type)) { toast('That is not an image file.'); return; }
      loadImageFile(f);
    });

    on('uploadVideo', 'change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      loadVideoFile(f);
    });

    on('resetBtn', 'click', function () {
      clearMedia();
      renderMedia();
      renderMotion();
      renderHook();
    });

    on('presets', 'click', function (e) {
      var b = e.target.closest('[data-preset]');
      if (!b) return;
      clearMedia();
      state.preset = b.getAttribute('data-preset');
      STORE.set('sf.preset', state.preset);
      renderMedia();
      renderMotion();
      renderHook();
    });

    on('pfmt', 'click', function (e) {
      var b = e.target.closest('[data-platform]');
      if (!b) return;
      var id = b.getAttribute('data-platform');
      if (id === state.platform) return;
      state.platform = id;
      STORE.set('sf.platform', id);
      renderPlatform();
      analyse();
    });

    on('zoneTable', 'click', function (e) {
      var b = e.target.closest('[data-platform]');
      if (!b) return;
      var id = b.getAttribute('data-platform');
      if (id === state.platform) return;
      state.platform = id;
      STORE.set('sf.platform', id);
      renderPlatform();
      analyse();
    });

    ['tglZones:zones', 'tglUi:ui', 'tglSafe:safe', 'tglThirds:thirds'].forEach(function (pair) {
      var p = pair.split(':');
      on(p[0], 'change', function () {
        state.on[p[1]] = this.checked;
        STORE.set('sf.on.' + p[1], this.checked);
        renderZones();
      });
    });

    [['zTop', 'top'], ['zBot', 'bot'], ['zRail', 'rail']].forEach(function (pair) {
      on(pair[0], 'input', function () {
        if (state.platform === 'all') return;
        var z = state.zones[state.platform];
        z[pair[1]] = Number(this.value);
        STORE.set('sf.zones', state.zones);
        fillRange(this);
        renderZones();
        renderZoneTable();
        layout();
        analyse();
      });
    });

    on('capText', 'input', function () {
      state.caption = this.value;
      STORE.set('sf.caption', state.caption);
      renderCaption();
    });

    on('size', 'input', function () {
      state.size = Number(this.value);
      STORE.set('sf.size', state.size);
      fillRange(this);
      renderCaption();
      layout();
      analyse();
    });

    on('field', 'input', function () {
      state.field = Number(this.value);
      STORE.set('sf.field', state.field);
      fillRange(this);
      renderZones();
    });

    on('scrimSeg', 'click', function (e) {
      var b = e.target.closest('[data-scrim]');
      if (!b) return;
      state.scrim = b.getAttribute('data-scrim');
      STORE.set('sf.scrim', state.scrim);
      renderZones();
    });

    on('fitBtn', 'click', function () {
      var maxW = state.field / 100 * 1080;
      var size = L.fitSize(state.caption, 2, {
        start: 96, min: 40, step: 2, maxWidth: maxW,
        measure: function (s, sz) { return measureAt(s, sz); }
      });
      if (!size) { toast('Even at 40 px this needs three lines. Cut some words.'); return; }
      state.size = size;
      STORE.set('sf.size', size);
      renderZones();
      layout();
      analyse();
      toast('Set to ' + size + ' px — the largest size that holds two lines.');
    });

    on('title', 'input', function () {
      state.title = this.value;
      STORE.set('sf.title', state.title);
      renderHook();
    });

    on('exportBtn', 'click', exportPng);
    on('playBtn', 'click', togglePlay);

    on('scrub', 'input', function () {
      var dur = currentDur();
      var max = Number(this.max) || 1000;
      seek(dur * Number(this.value) / max);
    });

    on('buyBtn', 'click', function (e) {
      if (!GUMROAD_LIVE) {
        e.preventDefault();
        toast('The Gumroad page goes live with the launch. This card is the slot it will sit in.');
      }
    });

    document.querySelectorAll('[data-sample]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.getAttribute('data-sample');
        state.caption = k === 'fit'
          ? 'Every Short he posted died at 200 views.'
          : k === 'over'
          ? 'He posted 40 Shorts, every single one died at 200 views, and then he found the one thing they all had in common.'
          : '';
        $('capText').value = state.caption;
        STORE.set('sf.caption', state.caption);
        renderCaption();
      });
    });

    document.querySelectorAll('[data-demo]').forEach(function (b) {
      b.addEventListener('click', startDemo);
    });

    TABS.forEach(function (t) {
      on('tab-' + t, 'click', function () { setTab(t, false); });
      on('tab-' + t, 'keydown', function (e) {
        var i = TABS.indexOf(t);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          var n = (i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
          setTab(TABS[n], true);
        }
      });
    });

    // shrink the preview while a keyboard is up (see body.typing in the css)
    document.addEventListener('focusin', function (e) {
      if (e.target && e.target.tagName === 'TEXTAREA') document.body.classList.add('typing');
    });
    document.addEventListener('focusout', function (e) {
      if (e.target && e.target.tagName === 'TEXTAREA') document.body.classList.remove('typing');
    });

    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { layout(); renderCaption(); }, 120);
    });
    if (window.ResizeObserver) {
      new window.ResizeObserver(function () { layout(); renderCaption(); }).observe($('stage'));
    }
  }

  /* ---------------------------------------------------- the only two lines
     you touch at launch: the product URL, and LIVE, which stops the button
     from swallowing the tap with a placeholder notice. */
  var GUMROAD_URL = 'https://needfreeson.gumroad.com/l/200-view-problem';
  var GUMROAD_LIVE = true;

  /* ----------------------------------------------------------------- init */

  $('capText').value = state.caption;
  $('title').value = state.title;
  $('buyBtn').setAttribute('href', GUMROAD_URL);
  buildChecks();
  bind();
  renderPlatform();
  renderMedia();
  layout();
  renderCaption();
  renderHook();
  renderMotion();
  renderTransport();

  var savedTab = 'frame';
  try { savedTab = sessionStorage.getItem('sf.tab') || 'frame'; } catch (e) {}
  if (TABS.indexOf(savedTab) === -1) savedTab = 'frame';
  setTab(savedTab, false);
  mCache = {};

  // Small hook for the test runner: the same functions the page uses, so
  // the DOM test can push a clip through the real render path.
  window.SFApp = {
    state: state,
    setClip: function (pcm, sr, frames, dur) {
      state.audio = { pcm: pcm, sr: sr, channels: 1, sourceRate: sr };
      state.frames = frames;
      state.clipDur = dur;
      finishClip(dur);
    },
    clearClip: function () {
      state.audio = null; state.frames = null; state.clip = null; state.clipDur = 0;
      renderMotion(); renderHook();
    },
    render: function () { renderZones(); renderMotion(); renderHook(); },
    platform: function (id) { state.platform = id; renderPlatform(); analyse(); },
    parseWav: parseWav,
    startDemo: startDemo,
    seek: seek,
    syncTransport: syncTransport
  };
})();
