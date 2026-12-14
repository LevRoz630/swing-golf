// Owner: game-ui. Small WebAudio tones made in code. No audio files. Silent where WebAudio is missing.

export function createAudio() {
  let ctx = null;

  function ac() {
    if (ctx) return ctx;
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch { ctx = null; }
    return ctx;
  }

  function tone(freq, durS, gain = 0.2, type = 'sine', delayS = 0, slideTo = null) {
    const c = ac();
    if (!c || c.state !== 'running') return;
    const t0 = c.currentTime + delayS;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + durS);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + durS);
    osc.connect(g).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + durS + 0.02);
  }

  function noise(durS, gain) {
    const c = ac();
    if (!c || c.state !== 'running') return;
    const n = Math.floor(c.sampleRate * durS);
    const buf = c.createBuffer(1, n, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.sin(i * 12.9898) * 43758.5453 % 1) * (1 - i / n) ** 2;
    const src = c.createBufferSource();
    const g = c.createGain();
    g.gain.value = gain;
    src.buffer = buf;
    src.connect(g).connect(c.destination);
    src.start();
  }

  return {
    // Browsers only start audio after a key press or click.
    unlock() { const c = ac(); if (c && c.state === 'suspended') c.resume().catch(() => {}); },
    address() { tone(660, 0.12, 0.18); tone(990, 0.16, 0.18, 'sine', 0.11); },
    impact(ballSpeed = 40) {
      const k = Math.max(0.1, Math.min(1, ballSpeed / 65));
      noise(0.05 + 0.05 * k, 0.15 + 0.5 * k);
      tone(900 + 1400 * k, 0.07, 0.1 + 0.3 * k, 'triangle', 0, 300);
    },
    holed() { tone(523, 0.14, 0.2); tone(659, 0.14, 0.2, 'sine', 0.13); tone(784, 0.14, 0.2, 'sine', 0.26); tone(1047, 0.35, 0.22, 'sine', 0.39); },
    penalty() { tone(300, 0.25, 0.22, 'sawtooth', 0, 160); tone(200, 0.35, 0.2, 'sawtooth', 0.22, 110); },
    error() { tone(220, 0.18, 0.18, 'square'); },
  };
}
