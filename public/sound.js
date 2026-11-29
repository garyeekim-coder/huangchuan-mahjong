const voiceNames = ['pong', 'kong', 'ready', 'win'];

function readPreference() {
  try {
    return localStorage.getItem('huangchuan-muted') !== 'true';
  } catch {
    return true;
  }
}

function tileClick(context, hard) {
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * .1), context.sampleRate);
  const samples = buffer.getChannelData(0);
  let last = 0;
  for (let index = 0; index < samples.length; index++) {
    const t = index / context.sampleRate;
    const noise = Math.random() * 2 - 1;
    const crack = (noise - last) * Math.exp(-t * 180) * .18;
    const resonance = Math.sin(t * (hard ? 1710 : 2120) * Math.PI * 2) * Math.exp(-t * 100) * .24
      + Math.sin(t * 980 * Math.PI * 2) * Math.exp(-t * 85) * .16;
    samples[index] = (crack + resonance) * Math.min(1, t * 2000);
    last = noise;
  }
  return buffer;
}

export function createTurnReminder(beep, timers = globalThis) {
  let activeKey = null;
  let interval;
  return key => {
    if (key === activeKey) return;
    if (interval !== undefined) timers.clearInterval(interval);
    activeKey = key;
    interval = key === null ? undefined : timers.setInterval(beep, 5000);
  };
}

export function createTableSound(toggle) {
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  const voices = new Map();
  const active = new Set();
  let enabled = readPreference();
  let context;
  let output;
  let draw;
  let discard;
  let nextTime = 0;

  function unlock() {
    if (!enabled || !Audio) return;
    if (!context) {
      try {
        context = new Audio();
        output = context.createGain();
        output.gain.value = .8;
        output.connect(context.destination);
        draw = tileClick(context, false);
        discard = tileClick(context, true);
        for (const name of voiceNames) {
          fetch('/audio/' + name + '.wav')
            .then(response => {
              if (!response.ok) throw new Error('Audio clip unavailable');
              return response.arrayBuffer();
            })
            .then(bytes => context.decodeAudioData(bytes))
            .then(clip => voices.set(name, clip))
            .catch(() => {});
        }
      } catch {
        context = undefined;
        return;
      }
    }
    if (context.state !== 'running') context.resume().catch(() => {});
  }

  function playClip(buffer, when, volume) {
    const source = context.createBufferSource();
    const gain = context.createGain();
    source.buffer = buffer;
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(output);
    active.add(source);
    source.onended = () => {
      active.delete(source);
      source.disconnect();
      gain.disconnect();
    };
    source.start(when);
  }

  function playTone(pitch, start, volume, duration) {
    const tone = context.createOscillator();
    const gain = context.createGain();
    tone.frequency.value = pitch;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + .014);
    gain.gain.exponentialRampToValueAtTime(.001, start + duration);
    tone.connect(gain);
    gain.connect(output);
    active.add(tone);
    tone.onended = () => {
      active.delete(tone);
      tone.disconnect();
      gain.disconnect();
    };
    tone.start(start);
    tone.stop(start + duration + .01);
  }

  function play(events) {
    if (!enabled || context?.state !== 'running' || !events.length) return;
    let when = Math.max(context.currentTime + .015, nextTime);
    for (const { type } of events) {
      if (type === 'draw' || type === 'discard') {
        playClip(type === 'draw' ? draw : discard, when, type === 'draw' ? .50 : .82);
        when += .085;
        continue;
      }
      const voice = voices.get(type);
      playClip(discard, when, type === 'win' ? .42 : .65);
      if (voice) playClip(voice, when + .04, .75);
      if (type === 'kong') playClip(draw, when + .11, .46);
      if (type === 'win') {
        for (const [index, pitch] of [523.25, 659.25, 783.99].entries()) {
          const start = when + (voice?.duration ?? .14) + .055 + index * .055;
          playTone(pitch, start, .05, .15);
        }
      }
      when += (voice?.duration ?? .14) + .09;
    }
    nextTime = when;
  }

  function remind() {
    if (!enabled || context?.state !== 'running') return;
    playTone(880, context.currentTime + .01, .09, .07);
  }

  function renderToggle() {
    toggle.textContent = enabled ? '音效开' : '音效关';
    toggle.setAttribute('aria-pressed', String(enabled));
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    renderToggle();
    try {
      localStorage.setItem('huangchuan-muted', String(!enabled));
    } catch {
      // The current setting remains available in this tab.
    }
    if (enabled) unlock();
    else {
      for (const source of active) source.stop();
      nextTime = 0;
    }
  });
  for (const event of ['click', 'keydown']) {
    document.addEventListener(event, unlock, { capture: true });
  }
  renderToggle();
  return { play, remind };
}
