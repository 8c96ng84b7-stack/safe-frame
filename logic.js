/* SAFE FRAME — pure logic.
   No DOM, no timers, no network. Everything here runs in a browser, in the
   page's own script, and in a test runner. Exposed as global SFLogic. */
(function (root) {
  'use strict';

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function round1(v) { return Math.round(v * 10) / 10; }
  function round3(v) { return Math.round(v * 1000) / 1000; }
  function lg(x) { return Math.log(x) / Math.LN10; }
  function fmtSec(t) {
    if (t === null || t === undefined || isNaN(t)) return '—';
    return (Math.round(t * 100) / 100).toFixed(2) + ' s';
  }
  function mean(a) {
    if (!a.length) return 0;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function percentile(a, p) {
    if (!a.length) return 0;
    var s = a.slice().sort(function (x, y) { return x - y; });
    return s[clamp(Math.floor((s.length - 1) * p), 0, s.length - 1)];
  }

  /* ---------------------------------------------------------- platforms */

  // Zone values are shares of the 1080 x 1920 canvas. They are reference
  // values measured off each player at the time of writing: the real overlay
  // moves with device, aspect crop and app version, which is why the page
  // has sliders for them.
  var PLATFORMS = {
    shorts: { id: 'shorts', name: 'YouTube Shorts', short: 'Shorts',
              top: 12, bot: 24, rail: 16, railTop: 36, railH: 44, color: '#ff4e23',
              topNote: 'search, camera, menu', botNote: 'channel, Subscribe, title, sound' },
    reels: { id: 'reels', name: 'Instagram Reels', short: 'Reels',
             top: 13, bot: 28, rail: 20, railTop: 40, railH: 44, color: '#e1306c',
             topNote: 'Reels bar, camera, menu', botNote: 'handle, Follow, caption, audio, CTA' },
    tiktok: { id: 'tiktok', name: 'TikTok', short: 'TikTok',
              top: 13, bot: 31, rail: 20, railTop: 38, railH: 44, color: '#25f4ee',
              topNote: 'Following / For You, search', botNote: 'handle, caption, music, CTA button' }
  };
  var ORDER = ['shorts', 'reels', 'tiktok'];

  function defaultZones(id) {
    var p = PLATFORMS[id];
    if (!p) return { top: 12, bot: 24, rail: 16, railTop: 36, railH: 44 };
    return { top: p.top, bot: p.bot, rail: p.rail, railTop: p.railTop, railH: p.railH };
  }

  // Strictest common area: the widest band of each edge, across the three.
  function combinedZones(sets) {
    var out = { top: 0, bot: 0, rail: 0, railTop: 100, railH: 44, per: {} };
    for (var i = 0; i < ORDER.length; i++) {
      var id = ORDER[i];
      var z = (sets && sets[id]) ? sets[id] : defaultZones(id);
      out.per[id] = { top: z.top, bot: z.bot, rail: z.rail, railTop: z.railTop };
      out.top = Math.max(out.top, z.top);
      out.bot = Math.max(out.bot, z.bot);
      out.rail = Math.max(out.rail, z.rail);
      out.railTop = Math.min(out.railTop, z.railTop);
    }
    return out;
  }

  // The box that survives all three interfaces, in 1080 x 1920 px.
  function safeBox(z) {
    return {
      x: 4, y: z.top,
      w: 100 - 4 - z.rail,
      h: 100 - z.top - z.bot,
      wPx: Math.round(1080 * (100 - 4 - z.rail) / 100),
      hPx: Math.round(1920 * (100 - z.top - z.bot) / 100)
    };
  }

  // Where a caption block ends up on a given platform, and whether the
  // action rail or the top bar eats it. The block is placed by the field
  // width (4% left margin, the field wide), so one composition can be
  // checked against all three rails.
  // o = { field %, widestPct % of the frame, size 1080px, lines }
  function captionFit(id, z, o) {
    var left = 4;
    var centre = left + (o.field || 0) / 2;
    var half = (o.widestPct || 0) / 2;
    var rightEdge = centre + half;
    var railStart = 100 - z.rail;
    var overlap = Math.max(0, rightEdge - railStart);
    var blockH = (o.lines || 0) * (o.size || 0) * 1.16 / 1920 * 100;
    var bottom = z.bot + 2;
    var topEdge = 100 - bottom - blockH;
    return {
      id: id,
      rightEdge: round1(rightEdge),
      railStart: railStart,
      overlapPct: round1(overlap),
      overlapPx: Math.round(overlap / 100 * 1080),
      blockH: round1(blockH),
      headroom: round1(topEdge - z.top),
      clear: overlap <= 0.5,
      ok: overlap <= 0.5 && (topEdge - z.top) > 0
    };
  }

  /* ----------------------------------------------------------- captions */

  // maxWidth and measure() are in the same unit (the 1080-wide export space).
  function wrapCaption(text, maxWidth, measure) {
    var clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
    var out = { lines: [], count: 0, widest: 0, overflow: false, longWord: false,
                chars: clean.length, charsPerLine: 0 };
    if (!clean) return out;
    var words = clean.split(' ');
    var lines = [];
    var cur = '';
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var cand = cur ? cur + ' ' + w : w;
      if (!cur || measure(cand) <= maxWidth) {
        cur = cand;                       // a single word over the width stays alone
      } else {
        lines.push(cur);
        cur = w;
      }
    }
    lines.push(cur);

    for (var j = 0; j < lines.length; j++) {
      var width = measure(lines[j]);
      var line = { text: lines[j], width: width, ratio: width / maxWidth };
      if (width > maxWidth + 0.5) {
        line.overflow = true;
        out.overflow = true;
        if (lines[j].indexOf(' ') === -1) out.longWord = true;
      }
      if (width > out.widest) out.widest = width;
      out.lines.push(line);
    }
    out.count = lines.length;
    out.charsPerLine = Math.round(clean.length / lines.length);
    return out;
  }

  // How many characters of a given sample the field fits on one line.
  // advanceEm is the measured average advance (em) of the loaded face; 0.512
  // is a conservative default for a heavy grotesque before anything loads.
  function charBudget(sizePx, maxWidthPx, advanceEm) {
    var a = advanceEm || 0.512;
    return Math.max(1, Math.floor(maxWidthPx / (sizePx * a)));
  }

  // Smallest size (same step) that keeps the caption inside maxLines.
  function fitSize(text, maxLines, opts) {
    var size = opts.start, min = opts.min, step = opts.step || 2;
    for (; size >= min; size -= step) {
      var r = wrapCaption(text, opts.maxWidth * 1, function (s) {
        return opts.measure(s, size);
      });
      if (r.count <= maxLines && !r.overflow) return size;
    }
    return null;
  }

  /* ------------------------------------------------ first three seconds */

  // Amplitude envelope of one window, in dBFS.
  function windowDb(pcm, from, to) {
    var a = Math.max(0, Math.floor(from)), b = Math.min(pcm.length, Math.floor(to));
    var n = b - a;
    if (n <= 0) return -120;
    var s = 0;
    for (var i = a; i < b; i++) s += pcm[i] * pcm[i];
    return 10 * lg(Math.max(s / n, 1e-12));
  }

  // Silence in the head of the clip: when the first audible sound lands, and
  // every silent stretch of 0.35 s or more inside the first three seconds.
  function deadAir(pcm, sr, opts) {
    var o = opts || {};
    var dur = pcm.length / sr;
    var minRun = o.minRun === undefined ? 0.35 : o.minRun;
    var horizon = Math.min(o.window || 3, dur);
    var winMs = o.winMs || 10;
    var win = Math.max(1, Math.round(winMs / 1000 * sr));
    var nWin = Math.max(1, Math.floor(horizon * sr / win));
    var levels = [], i, j;
    var peak = 0;
    for (i = 0; i < nWin; i++) {
      var a = i * win, s = 0;
      for (j = 0; j < win; j++) {
        var v = pcm[a + j] || 0;
        s += v * v;
        if (v > peak) peak = v;
        if (-v > peak) peak = -v;
      }
      levels.push(10 * lg(Math.max(s / win, 1e-12)));
    }
    var peakDb = 20 * lg(Math.max(peak, 1e-6));
    var floorDb = percentile(levels, 0.15);

    // The threshold sits just above this clip's own noise floor, so a quiet
    // recording is not mistaken for silence and a hissy one is not all sound.
    var th = clamp(floorDb + 9, -55, -26);

    var runs = [], inRun = false, start = 0, silentWin = 0;
    for (i = 0; i < nWin; i++) {
      var silent = levels[i] <= th;
      if (silent) silentWin++;
      if (silent && !inRun) { inRun = true; start = i; }
      if (!silent && inRun) {
        inRun = false;
        runs.push({ start: round3(start * win / sr), end: round3(i * win / sr),
                    dur: round3((i - start) * win / sr) });
      }
    }
    if (inRun) {
      runs.push({ start: round3(start * win / sr), end: round3(horizon),
                  dur: round3(horizon - start * win / sr) });
    }

    var lead = null;
    for (i = 0; i < nWin; i++) {
      if (levels[i] > th - 3) {
        var ok = 0;
        for (j = i; j < Math.min(nWin, i + 3); j++) if (levels[j] > th - 3) ok++;
        if (ok >= 2) { lead = round3(i * win / sr); break; }
      }
    }
    if (lead === null) lead = horizon;

    var long = runs.filter(function (r) { return r.dur >= minRun - 0.004; });
    var longest = 0;
    for (i = 0; i < long.length; i++) if (long[i].dur > longest) longest = long[i].dur;

    return {
      duration: round3(dur),
      horizon: round3(horizon),
      thresholdDb: round1(th),
      floorDb: round1(floorDb),
      peakDb: round1(peakDb),
      lead: round3(lead),
      silentMs: Math.round(silentWin * win / sr * 1000),
      silentShare: round1(silentWin / nWin * 100),
      runs: long,
      midRuns: long.filter(function (r) { return r.start >= 0.9; }),
      longest: round3(longest),
      audible: peakDb > -45
    };
  }

  function deadAirVerdict(a) {
    if (!a) return { tone: 'none', text: 'Load a clip to measure the head.' };
    if (!a.audible) {
      return { tone: 'bad', text: 'No audible sound at all (peak ' + a.peakDb + ' dBFS). The clip plays as a silent card.' };
    }
    if (a.lead >= 0.8) {
      return { tone: 'bad', text: 'The first sound lands at ' + fmtSec(a.lead) + '. That is ' +
        Math.round(a.lead * 1000) + ' ms of dead air before anything happens.' };
    }
    if (a.lead >= 0.35) {
      return { tone: 'warn', text: 'Sound starts at ' + fmtSec(a.lead) + ' — late enough to read as a still frame.' };
    }
    if (a.midRuns.length && a.midRuns[0].dur >= 0.6) {
      return { tone: 'bad', text: 'The sound drops out for ' + fmtSec(a.midRuns[0].dur) +
        ' at ' + fmtSec(a.midRuns[0].start) + '.' };
    }
    if (a.midRuns.length) {
      return { tone: 'warn', text: 'A ' + fmtSec(a.midRuns[0].dur) + ' gap at ' +
        fmtSec(a.midRuns[0].start) + ' inside the first three seconds.' };
    }
    return { tone: 'good', text: 'Sound is in at ' + fmtSec(a.lead) + ', with no gap over 0.35 s in the first three seconds.' };
  }

  // Peak, median programme level and clipping, over the whole file.
  function loudness(pcm, sr) {
    var n = pcm.length, i, v;
    var peak = 0, sum = 0, clips = 0;
    for (i = 0; i < n; i++) {
      v = pcm[i];
      if (v > peak) peak = v;
      if (-v > peak) peak = -v;
      if (v > 0.985 || v < -0.985) clips++;
      sum += v * v;
    }
    var rmsDb = 10 * lg(Math.max(sum / Math.max(1, n), 1e-12));
    var win = Math.max(1, Math.round(0.02 * sr));
    var levels = [];
    for (i = 0; i + win <= n; i += win) levels.push(windowDb(pcm, i, i + win));
    var audible = levels.filter(function (d) { return d > -55; });
    var medianDb = audible.length ? percentile(audible, 0.5) : rmsDb;
    return {
      duration: round3(n / sr),
      peakDb: round1(20 * lg(Math.max(peak, 1e-6))),
      rmsDb: round1(rmsDb),
      medianDb: round1(medianDb),
      clips: clips
    };
  }

  function loudnessVerdict(l) {
    if (!l) return { tone: 'none', text: 'No audio measured yet.' };
    if (l.clips > 0) {
      return { tone: 'bad', text: l.clips + ' samples hit full scale. Pull the master down 1–2 dB before you export.' };
    }
    if (l.medianDb < -24) {
      return { tone: 'warn', text: 'Programme level sits at ' + Math.round(l.medianDb) +
        ' dBFS — quiet. Phone speakers are why most people swipe at a quiet clip.' };
    }
    if (l.medianDb > -8) {
      return { tone: 'warn', text: 'Programme level is ' + Math.round(l.medianDb) +
        ' dBFS — hot. It will be normalised down and the peaks will distort first.' };
    }
    return { tone: 'good', text: 'Programme level ' + Math.round(l.medianDb) +
      ' dBFS, peak ' + l.peakDb + ' dBFS. In range for a phone speaker.' };
  }

  // Peak per slice, 0..1 linear, for the timeline bars.
  function envelope(pcm, sr, bars, from, to) {
    var a = Math.max(0, Math.round((from || 0) * sr));
    var b = Math.min(pcm.length, Math.round((to || pcm.length / sr) * sr));
    var width = Math.max(1, Math.floor((b - a) / bars));
    var out = [];
    for (var i = 0; i < bars; i++) {
      var s = 0, peak = 0;
      for (var j = a + i * width; j < Math.min(b, a + (i + 1) * width); j++) {
        var v = pcm[j];
        if (v > peak) peak = v;
        if (-v > peak) peak = -v;
        s++;
      }
      out.push(s ? peak : 0);
    }
    return out;
  }

  /* ------------------------------------------------------------- motion */

  // Two luminance grids, 0..255, same length. Mean absolute difference, 0..1.
  function gridDiff(a, b) {
    var n = Math.min(a.length, b.length);
    if (!n) return 0;
    var s = 0;
    for (var i = 0; i < n; i++) s += Math.abs(a[i] - b[i]);
    return s / n / 255;
  }

  // Times to sample out of a clip of this length. Dense where it matters:
  // the first three seconds, plus the tail for the loop comparison.
  function sampleTimes(dur) {
    var base = [0.001, 0.08, 0.16, 0.25, 0.33, 0.45, 0.6, 0.75, 0.9, 1.0,
                1.15, 1.35, 1.6, 1.9, 2.2, 2.6, 3.0];
    var seen = {}, out = [];
    function push(t) {
      t = round3(Math.max(0, Math.min(t, dur - 0.02)));
      var k = String(t);
      if (!seen[k]) { seen[k] = 1; out.push(t); }
    }
    for (var i = 0; i < base.length; i++) if (base[i] < dur - 0.02) push(base[i]);
    if (dur > 3.4) push(dur * 0.45);
    if (dur > 4.0) push(dur * 0.7);
    push(Math.max(0.001, dur - 0.05));
    out.sort(function (x, y) { return x - y; });
    return out;
  }

  // frames: [{t: seconds, grid: [0..255 luminance]}]
  function motionReport(frames) {
    if (!frames || frames.length < 2) return null;
    var steps = [], i;
    for (i = 1; i < frames.length; i++) {
      steps.push({ t: round3(frames[i].t), d: gridDiff(frames[i - 1].grid, frames[i].grid) });
    }
    var firstChange = null, firstStep = 0;
    for (i = 0; i < steps.length; i++) {
      if (steps[i].d >= 0.035) { firstChange = steps[i].t; firstStep = steps[i].d; break; }
    }
    var early = steps.filter(function (s) { return s.t <= 1.0; });
    var late = steps.filter(function (s) { return s.t > 1.0 && s.t <= 3.0; });
    var peakStep = { t: 0, d: 0 };
    for (i = 0; i < steps.length; i++) if (steps[i].d > peakStep.d) peakStep = steps[i];
    var cuts = steps.filter(function (s) { return s.d >= 0.2; })
      .map(function (s) { return round3(s.t); });
    var loopGap = gridDiff(frames[0].grid, frames[frames.length - 1].grid);
    return {
      frames: frames.length,
      steps: steps.map(function (s) { return { t: s.t, d: round3(s.d) }; }),
      firstChange: firstChange,
      firstStep: round3(firstStep),
      motionFirst: round3(mean(early.map(function (s) { return s.d; }))),
      motionAfter: round3(mean(late.map(function (s) { return s.d; }))),
      peakStep: round3(peakStep.d),
      peakAt: round3(peakStep.t),
      cuts: cuts,
      loopGap: round3(loopGap),
      loopMatch: Math.round(clamp((1 - loopGap / 0.3) * 100, 0, 100)),
      staticStart: firstChange === null || firstChange > 1.0
    };
  }

  function motionVerdict(m) {
    if (!m) return { tone: 'none', text: 'Load a clip, or the demo, to measure motion.' };
    if (m.firstChange === null) {
      return { tone: 'bad', text: 'Not one sampled frame changes in the first three seconds. A still image with sound is the classic 200-view post.' };
    }
    if (m.firstChange > 1.0) {
      return { tone: 'bad', text: 'The first visible change is at ' + fmtSec(m.firstChange) +
        '. By then the thumb has already moved.' };
    }
    if (m.firstChange > 0.5) {
      return { tone: 'warn', text: 'First change at ' + fmtSec(m.firstChange) +
        ' — inside the second, but past the moment the eye decides.' };
    }
    return { tone: 'good', text: 'Something moves at ' + fmtSec(m.firstChange) +
      ', and the frame keeps changing after it (' + Math.round(m.motionAfter * 100) + '% mean step).' };
  }

  function loopVerdict(m) {
    if (!m) return { tone: 'none', text: 'The loop needs the last frame and the first.' };
    if (m.loopMatch >= 80) return { tone: 'good', text: 'Last frame matches the first at ' + m.loopMatch + '%. The cut loops without a jump.' };
    if (m.loopMatch >= 55) return { tone: 'warn', text: 'Loop match ' + m.loopMatch + '% — a small jump on the repeat.' };
    return { tone: 'bad', text: 'Loop match ' + m.loopMatch + '%. The repeat snaps back to a different picture, so the second pass reads as a new video.' };
  }

  /* -------------------------------------------------------------- lamps */

  function lamps(audio, motion) {
    var out = [];

    if (!audio) {
      out.push({ id: 'sound', label: 'Sound', state: 'none', text: 'no clip' });
    } else if (!audio.audible) {
      out.push({ id: 'sound', label: 'Sound', state: 'fail', text: 'no audible audio' });
    } else if (audio.lead <= 0.35 && !audio.midRuns.length) {
      out.push({ id: 'sound', label: 'Sound', state: 'pass', text: 'in at ' + fmtSec(audio.lead) });
    } else if (audio.lead <= 0.8 && !(audio.midRuns.length && audio.midRuns[0].dur >= 0.6)) {
      out.push({ id: 'sound', label: 'Sound', state: 'warn',
                 text: audio.lead > 0.35 ? 'in at ' + fmtSec(audio.lead) : 'gap at ' + fmtSec(audio.midRuns[0].start) });
    } else {
      out.push({ id: 'sound', label: 'Sound', state: 'fail',
                 text: audio.lead > 0.8 ? 'silent for ' + fmtSec(audio.lead) : 'gap of ' + fmtSec(audio.midRuns[0].dur) });
    }

    if (!motion) {
      out.push({ id: 'motion', label: 'Motion', state: 'none', text: 'no clip' });
    } else if (motion.firstChange === null) {
      out.push({ id: 'motion', label: 'Motion', state: 'fail', text: 'nothing moves' });
    } else if (motion.firstChange <= 0.5) {
      out.push({ id: 'motion', label: 'Motion', state: 'pass', text: 'change at ' + fmtSec(motion.firstChange) });
    } else if (motion.firstChange <= 1.0) {
      out.push({ id: 'motion', label: 'Motion', state: 'warn', text: 'change at ' + fmtSec(motion.firstChange) });
    } else {
      out.push({ id: 'motion', label: 'Motion', state: 'fail', text: 'change at ' + fmtSec(motion.firstChange) });
    }

    if (!motion) {
      out.push({ id: 'loop', label: 'Loop', state: 'none', text: 'no clip' });
    } else if (motion.loopMatch >= 80) {
      out.push({ id: 'loop', label: 'Loop', state: 'pass', text: motion.loopMatch + '% match' });
    } else if (motion.loopMatch >= 55) {
      out.push({ id: 'loop', label: 'Loop', state: 'warn', text: motion.loopMatch + '% match' });
    } else {
      out.push({ id: 'loop', label: 'Loop', state: 'fail', text: motion.loopMatch + '% match' });
    }
    return out;
  }

  /* ----------------------------------------------------------- the fixes */

  function fixes(audio, level, motion) {
    var out = [];
    if (audio) {
      if (!audio.audible) {
        out.push({ tone: 'bad', text: 'There is no audible audio in this file. Check that the export kept its audio track.' });
      } else {
        var lead = audio.lead;
        if (lead >= 0.35) {
          out.push({ tone: lead >= 0.8 ? 'bad' : 'warn',
            text: 'Sound starts at ' + fmtSec(lead) + '. Trim the head so the first word or beat lands at 0.00 s — the frame is already playing before anyone decides to stay.' });
        }
        if (audio.midRuns.length) {
          var g = audio.midRuns[0];
          out.push({ tone: g.dur >= 0.6 ? 'bad' : 'warn',
            text: 'The sound drops out for ' + fmtSec(g.dur) + ' at ' + fmtSec(g.start) +
              ' inside the first three seconds. Fill it with the beat or cut the pause.' });
        }
      }
    }
    if (motion) {
      if (motion.firstChange === null) {
        out.push({ tone: 'bad', text: 'Nothing in the first three seconds moves. Cut to a second shot, a hand, a zoom or an on-screen change before 0.5 s.' });
      } else if (motion.firstChange > 1.0) {
        out.push({ tone: 'bad', text: 'The first visible change is at ' + fmtSec(motion.firstChange) + '. Move it under 0.5 s; the opening still is costing you the swipe.' });
      } else if (motion.firstChange > 0.5) {
        out.push({ tone: 'warn', text: 'First change at ' + fmtSec(motion.firstChange) + '. Under half a second is where the eye is still on the frame.' });
      }
      if (motion.loopMatch < 70) {
        out.push({ tone: motion.loopMatch < 40 ? 'bad' : 'warn',
          text: 'The last frame is only a ' + motion.loopMatch + '% match to the first. End on the opening shape, or cut 4 frames later so the repeat is invisible.' });
      }
    }
    if (level) {
      if (level.clips > 0) {
        out.push({ tone: 'bad', text: level.clips + ' samples are clipping. Pull the master down 1–2 dB and export again.' });
      } else if (level.medianDb < -24) {
        out.push({ tone: 'warn', text: 'Programme level is ' + Math.round(level.medianDb) + ' dBFS. Raise it into the −18 to −12 range; phone speakers hide quiet audio.' });
      }
    }
    if (!out.length) {
      out.push({ tone: 'good', text: 'Sound, motion and the loop all pass. Post it, then read retention at 1.5 seconds, not at ten.' });
    }
    return out.slice(0, 5);
  }

  function analyze(pcm, sr, frames, duration) {
    var audio = (pcm && pcm.length) ? deadAir(pcm, sr, {}) : null;
    var level = (pcm && pcm.length) ? loudness(pcm, sr) : null;
    var motion = motionReport(frames);
    return {
      duration: duration || (pcm && sr ? pcm.length / sr : 0),
      audio: audio,
      level: level,
      motion: motion,
      lamps: lamps(audio, motion),
      fixes: fixes(audio, level, motion)
    };
  }

  /* ---------------------------------------------------- the built-in demo */

  function demoGrid(w, h, t) {
    var g = new Array(w * h), x, y, i = 0;
    var first = t < 1.0;
    for (y = 0; y < h; y++) {
      for (x = 0; x < w; x++) {
        var v;
        if (first) {
          v = 26 + 34 * (y / h);
          var dx = x - w * 0.47, dy = y - h * 0.40;
          if ((dx * dx) / 42 + (dy * dy) / 58 < 1) v = 10;
        } else {
          v = 150 + 44 * (1 - y / h) + 26 * Math.sin((x / w) * 3.4 + (t - 1) * 1.6);
          if (y > h * 0.62) v = 38 + 16 * (t - 1) + 10 * Math.cos(x / 3 + t);
        }
        g[i++] = clamp(Math.round(v), 0, 255);
      }
    }
    return g;
  }

  // A three-second clip that is wrong on purpose: 0.72 s of dead air, a
  // frozen first second, one cut at 1.0 s, and a last frame that does not
  // match the first. Everything is computed here, so it needs no file, no
  // decoder and no network — it also runs where AudioContext is missing.
  function synthDemo() {
    var sr = 8000, dur = 3, n = sr * dur, i;
    var pcm = new Float32Array(n);
    var lead = 0.72;
    for (i = 0; i < n; i++) {
      var t = i / sr;
      if (t < lead) { pcm[i] = 0.0004 * (((i * 37) % 11) - 5) / 5; continue; }
      var v = 0.34 * Math.sin(2 * Math.PI * 168 * t) +
              0.20 * Math.sin(2 * Math.PI * 316 * t + 1.1) +
              0.09 * Math.sin(2 * Math.PI * 742 * t + 2.3);
      pcm[i] = v * (0.72 + 0.28 * Math.sin(2 * Math.PI * 3.1 * t)) * 0.52;
    }
    var frames = [], k, tt;
    for (k = 0; k < 25; k++) {
      tt = k * 0.125;
      if (tt > dur - 0.05) tt = dur - 0.05;
      frames.push({ t: round3(tt), grid: demoGrid(24, 42, tt) });
    }
    return { pcm: pcm, sr: sr, duration: dur, lead: lead, frames: frames };
  }

  /* ------------------------------------------- first-2-second hook score */

  var ITEMS = [
    { id: 'digit',  weight: 12, auto: true, measured: false, source: 'title',
      label: 'A number or concrete unit in the first 40 characters',
      tip: 'Numbers travel: "3 hooks that fixed 200 views" beats "how to fix your hooks".' },
    { id: 'length', weight: 9,  auto: true, measured: false, source: 'title',
      label: 'Title runs 25–70 characters',
      tip: 'Under 25 the feed has nothing to promise; over 70 it is cut mid-word.' },
    { id: 'filler', weight: 9,  auto: true, measured: false, source: 'title',
      label: 'No filler opener',
      tip: 'Cut "in this video" and "let me show you". Start on the claim.' },
    { id: 'change', weight: 14, auto: false, measured: true, source: 'clip',
      label: 'Something visibly changes before 1.0 s',
      tip: 'A cut, a hand, a zoom. A still frame at 0:00 is the most common 200-view cause.' },
    { id: 'payoff', weight: 14, auto: false, measured: false, source: 'you',
      label: 'The payoff is already on screen in frame one',
      tip: 'Show the result, then explain it. Do not make the viewer wait for the reveal.' },
    { id: 'fourWords', weight: 12, auto: false, measured: false, source: 'you',
      label: 'Four words or fewer of on-screen text in the first 2 s',
      tip: 'The first line is read at a glance or not at all.' },
    { id: 'caption', weight: 10, auto: false, measured: false, source: 'you',
      label: 'Caption line 1 makes sense with the sound off',
      tip: 'Most feeds autoplay muted. Line one has to carry the promise alone.' },
    { id: 'loop', weight: 10, auto: false, measured: true, source: 'clip',
      label: 'The last frame can loop into the first',
      tip: 'A loop adds a second pass. End on the shape you opened with.' },
    { id: 'promise', weight: 10, auto: false, measured: false, source: 'you',
      label: 'One promise, delivered by 0:03',
      tip: 'Two promises in one title means neither is paid off.' }
  ];

  var FILLER = /^(in this (video|short|clip)|in today'?s video|let'?s (talk|get into|dive)|let me (show|tell)|hey guys|hi guys|so (today|i)|today i'?m going to|here'?s how|welcome back)/i;

  var BANDS = [
    { min: 0,  key: 'stay',  name: '200-view frame',
      note: 'Post this and you land where you already are.' },
    { min: 40, key: 'half',  name: 'Half a hook',
      note: 'The script can be fine. The frame is what is losing them.' },
    { min: 70, key: 'holds', name: 'Hook holds',
      note: 'Read retention at 1.5 seconds, not at ten.' },
    { min: 90, key: 'ship',  name: 'Pre-flight passed',
      note: 'Ship it, then read the 24-hour number.' }
  ];

  function clipPass(id, clip) {
    if (!clip || !clip.motion) return null;
    var m = clip.motion;
    if (id === 'change') return m.firstChange !== null && m.firstChange <= 0.9;
    if (id === 'loop') return m.loopMatch >= 70;
    return null;
  }

  function clipNote(id, clip) {
    if (!clip || !clip.motion) return '';
    var m = clip.motion;
    if (id === 'change') {
      return m.firstChange === null ? 'clip: no change in 3 s' : 'clip: first change ' + fmtSec(m.firstChange);
    }
    if (id === 'loop') return 'clip: loop match ' + m.loopMatch + '%';
    return '';
  }

  function scoreHook(state) {
    var title = String(state.title || '');
    var t = title.trim();
    var head = t.slice(0, 40);
    var auto = {
      digit: /[0-9]/.test(head),
      length: t.length >= 25 && t.length <= 70,
      filler: t.length > 0 && !FILLER.test(t)
    };
    var clip = state.clip || null;
    var parts = [], score = 0, max = 0;
    for (var i = 0; i < ITEMS.length; i++) {
      var it = ITEMS[i];
      max += it.weight;
      var live = it.measured ? clipPass(it.id, clip) : null;
      var pass;
      if (it.auto) pass = auto[it.id];
      else if (live !== null) pass = live;
      else pass = !!(state.checks && state.checks[it.id]);
      if (pass) score += it.weight;
      parts.push({
        id: it.id, label: it.label, tip: it.tip, weight: it.weight,
        auto: it.auto, measured: it.measured, live: live !== null,
        note: it.measured ? clipNote(it.id, clip) : '', pass: pass
      });
    }
    var pct = Math.round(score / max * 100);
    var band = BANDS[0];
    for (var b = 0; b < BANDS.length; b++) if (pct >= BANDS[b].min) band = BANDS[b];
    return { score: pct, band: band, parts: parts, titleLength: t.length,
             head: head, headLength: head.length };
  }

  /* ------------------------------------------------------------- pixels */

  function bandStats(px, w, h, x0, x1, y0, y1) {
    var xa = Math.max(0, Math.floor(x0 * w)), xb = Math.min(w, Math.ceil(x1 * w));
    var ya = Math.max(0, Math.floor(y0 * h)), yb = Math.min(h, Math.ceil(y1 * h));
    var n = 0, sum = 0, sum2 = 0, edge = 0, edgeN = 0, above = null, row = [];
    var stepX = Math.max(1, Math.round((xb - xa) / 120));
    var stepY = Math.max(1, Math.round((yb - ya) / 120));
    for (var y = ya; y < yb; y += stepY) {
      var prevL = null, col = 0;
      row = [];
      for (var x = xa; x < xb; x += stepX) {
        var i = (y * w + x) * 4;
        var L = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        sum += L; sum2 += L * L; n++;
        if (prevL !== null) { edge += Math.abs(L - prevL); edgeN++; }
        if (above && above[col] !== undefined) { edge += Math.abs(L - above[col]); edgeN++; }
        prevL = L;
        row.push(L);
        col++;
      }
      above = row;
    }
    var meanL = n ? sum / n : 0;
    var sd = n ? Math.sqrt(Math.max(0, sum2 / n - meanL * meanL)) : 0;
    var e = edgeN ? edge / edgeN : 0;
    var clutter = Math.min(100, Math.round(sd * 1.25 + e * 1.5));
    return {
      mean: Math.round(meanL),
      sd: Math.round(sd),
      edge: Math.round(e * 10) / 10,
      clutter: clutter,
      tone: meanL > 148 ? 'light' : (meanL < 62 ? 'dark' : 'mid'),
      busy: clutter > 52
    };
  }

  function luminanceGrid(px, w, h, cols, rows) {
    var out = [], cy, cx;
    for (cy = 0; cy < rows; cy++) {
      for (cx = 0; cx < cols; cx++) {
        var x = Math.min(w - 1, Math.floor((cx + 0.5) * w / cols));
        var y = Math.min(h - 1, Math.floor((cy + 0.5) * h / rows));
        var i = (y * w + x) * 4;
        out.push(Math.round(0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]));
      }
    }
    return out;
  }

  // Caption colour that survives the background behind the caption block.
  function captionColor(stat) {
    return stat.mean > 132 ? 'dark' : 'light';
  }
  function scrimNeeded(stat) {
    return stat.busy || stat.mean > 132 || stat.mean < 46;
  }

  /* --------------------------------------------------------------- misc */

  function px1080(pct) { return Math.round(pct / 100 * 1080); }
  function px1920(pct) { return Math.round(pct / 100 * 1920); }
  function pctOf(v, total) { return total ? Math.round(v / total * 1000) / 10 : 0; }

  var api = {
    PLATFORMS: PLATFORMS, ORDER: ORDER,
    defaultZones: defaultZones, combinedZones: combinedZones, safeBox: safeBox,
    captionFit: captionFit,
    wrapCaption: wrapCaption, charBudget: charBudget, fitSize: fitSize,
    deadAir: deadAir, deadAirVerdict: deadAirVerdict,
    loudness: loudness, loudnessVerdict: loudnessVerdict, envelope: envelope,
    gridDiff: gridDiff, sampleTimes: sampleTimes, motionReport: motionReport,
    motionVerdict: motionVerdict, loopVerdict: loopVerdict,
    lamps: lamps, fixes: fixes, analyze: analyze, synthDemo: synthDemo,
    ITEMS: ITEMS, BANDS: BANDS, scoreHook: scoreHook, clipPass: clipPass,
    bandStats: bandStats, luminanceGrid: luminanceGrid,
    captionColor: captionColor, scrimNeeded: scrimNeeded,
    px1080: px1080, px1920: px1920, pctOf: pctOf, clamp: clamp, fmtSec: fmtSec
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SFLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
