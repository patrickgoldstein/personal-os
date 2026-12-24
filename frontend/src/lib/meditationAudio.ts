export type MeditationBellId =
  | 'singing_bowl'
  | 'temple_bell'
  | 'soft_chime'
  | 'triple_bowl'
  | 'silent';

export type MeditationBellOption = {
  id: MeditationBellId;
  label: string;
  description: string;
};

export const MEDITATION_BELL_STORAGE_KEY = 'personal_os.meditation_bell';
export const DEFAULT_MEDITATION_BELL: MeditationBellId = 'singing_bowl';

export const MEDITATION_BELL_OPTIONS: readonly MeditationBellOption[] = [
  {
    id: 'singing_bowl',
    label: 'Tibetan Singing Bowl',
    description: 'Warm low bronze bowl with gentle harmonic shimmer',
  },
  {
    id: 'temple_bell',
    label: 'Temple Rin Bell',
    description: 'Clear, luminous Japanese meditation bell',
  },
  {
    id: 'soft_chime',
    label: 'Soft Pentatonic Chime',
    description: 'Gentle 3-note ascending warm chime',
  },
  {
    id: 'triple_bowl',
    label: 'Three Gentle Bowls',
    description: 'Classic retreat-ending triple singing bowl',
  },
  {
    id: 'silent',
    label: 'Silent',
    description: 'Visual completion only — no audio',
  },
] as const;

export function isMeditationBellId(value: unknown): value is MeditationBellId {
  return (
    value === 'singing_bowl' ||
    value === 'temple_bell' ||
    value === 'soft_chime' ||
    value === 'triple_bowl' ||
    value === 'silent'
  );
}

export function getMeditationBellOption(id: MeditationBellId): MeditationBellOption {
  return (
    MEDITATION_BELL_OPTIONS.find((option) => option.id === id) ||
    MEDITATION_BELL_OPTIONS[0]
  );
}

export function readSavedMeditationBell(): MeditationBellId {
  try {
    const raw = window.localStorage.getItem(MEDITATION_BELL_STORAGE_KEY);
    if (isMeditationBellId(raw)) {
      return raw;
    }
  } catch {
    // ignore unavailable storage
  }
  return DEFAULT_MEDITATION_BELL;
}

export function saveMeditationBell(id: MeditationBellId): void {
  try {
    window.localStorage.setItem(MEDITATION_BELL_STORAGE_KEY, id);
  } catch {
    // ignore storage quota errors
  }
}

type TrackedSource = {
  node: AudioScheduledSourceNode;
  startTime: number;
};

type ActiveVoice = {
  ctx: AudioContext;
  bus: GainNode;
  sources: TrackedSource[];
  cleanupTimer: number | null;
  stopped: boolean;
};

type WindowWithWebkitAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

let sharedContext: AudioContext | null = null;
let activeVoice: ActiveVoice | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext || (window as WindowWithWebkitAudio).webkitAudioContext;
    if (!AudioCtx) return null;
    if (sharedContext && sharedContext.state === 'closed') {
      sharedContext = null;
    }
    if (!sharedContext) {
      sharedContext = new AudioCtx();
    }
    return sharedContext;
  } catch {
    return null;
  }
}

export function unlockMeditationAudio(): boolean {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // ignore autoplay restrictions
      });
    }
    return true;
  } catch {
    return false;
  }
}

export function stopMeditationBell(fadeSeconds = 0.045): void {
  const voice = activeVoice;
  activeVoice = null;
  if (!voice || voice.stopped) return;
  voice.stopped = true;

  if (voice.cleanupTimer !== null) {
    window.clearTimeout(voice.cleanupTimer);
    voice.cleanupTimer = null;
  }

  try {
    const now = voice.ctx.currentTime;
    const currentGain = Math.max(0.0001, Math.min(1, voice.bus.gain.value || 1));
    voice.bus.gain.cancelScheduledValues(now);
    voice.bus.gain.setValueAtTime(currentGain, now);
    voice.bus.gain.linearRampToValueAtTime(0.0001, now + fadeSeconds);
    voice.bus.gain.linearRampToValueAtTime(0, now + fadeSeconds + 0.005);

    const stopAt = now + fadeSeconds + 0.015;
    for (const src of voice.sources) {
      try {
        src.node.stop(Math.max(stopAt, src.startTime));
      } catch {
        // source may have already ended
      }
    }

    window.setTimeout(() => {
      try {
        voice.bus.disconnect();
      } catch {
        // ignore disconnect errors
      }
    }, Math.ceil((fadeSeconds + 0.05) * 1000));
  } catch {
    // ignore audio teardown errors
  }
}

function schedulePartial(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  params: {
    start: number;
    freq: number;
    gain: number;
    attack: number;
    decay: number;
    type?: OscillatorType;
  },
): void {
  const { start, freq, gain, attack, decay, type = 'sine' } = params;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);

  // Linear ramp from near-zero eliminates onset clicks; exponential tail mimics acoustic decay.
  env.gain.setValueAtTime(0.0001, start);
  env.gain.linearRampToValueAtTime(Math.max(0.0002, gain), start + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, start + attack + decay);
  env.gain.linearRampToValueAtTime(0, start + attack + decay + 0.02);

  osc.connect(env);
  env.connect(destination);

  osc.start(start);
  osc.stop(start + attack + decay + 0.03);
  sources.push({ node: osc, startTime: start });
}

function scheduleShimmerPair(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  params: {
    start: number;
    freq: number;
    beatHz: number;
    gain: number;
    attack: number;
    decay: number;
  },
): void {
  const { start, freq, beatHz, gain, attack, decay } = params;
  schedulePartial(ctx, destination, sources, {
    start,
    freq,
    gain: gain * 0.58,
    attack,
    decay,
  });
  schedulePartial(ctx, destination, sources, {
    start,
    freq: freq + beatHz,
    gain: gain * 0.42,
    attack: attack * 1.12,
    decay: decay * 0.96,
  });
}

function scheduleMalletTouch(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  params: {
    start: number;
    startFreq: number;
    endFreq: number;
    gain: number;
    duration: number;
  },
): void {
  const { start, startFreq, endFreq, gain, duration } = params;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(startFreq, start);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), start + duration);

  env.gain.setValueAtTime(0.0001, start);
  env.gain.linearRampToValueAtTime(gain, start + 0.006);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  env.gain.linearRampToValueAtTime(0, start + duration + 0.01);

  osc.connect(env);
  env.connect(destination);

  osc.start(start);
  osc.stop(start + duration + 0.02);
  sources.push({ node: osc, startTime: start });
}

function scheduleSingingBowlStrike(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  start: number,
  levelScale = 1,
  fundamentalDecay = 5.5,
): number {
  const fundamental = 216;

  // Soft felt-mallet contact
  scheduleMalletTouch(ctx, destination, sources, {
    start,
    startFreq: 168,
    endFreq: 86,
    gain: 0.03 * levelScale,
    duration: 0.045,
  });

  // Subtle sub-octave warmth
  schedulePartial(ctx, destination, sources, {
    start,
    freq: fundamental * 0.5,
    gain: 0.022 * levelScale,
    attack: 0.04,
    decay: Math.min(2.2, fundamentalDecay * 0.4),
  });

  // Warm bronze fundamental with ~1.8 Hz natural acoustic beating
  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental,
    beatHz: 1.8,
    gain: 0.2 * levelScale,
    attack: 0.025,
    decay: fundamentalDecay,
  });

  // First singing-bowl overtone (~2.76x)
  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental * 2.76,
    beatHz: 1.9,
    gain: 0.068 * levelScale,
    attack: 0.022,
    decay: fundamentalDecay * 0.64,
  });

  // Second singing-bowl overtone (~5.4x)
  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental * 5.4,
    beatHz: 2.2,
    gain: 0.02 * levelScale,
    attack: 0.018,
    decay: fundamentalDecay * 0.36,
  });

  return start + 0.025 + fundamentalDecay + 0.06;
}

function scheduleTempleBell(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  start: number,
): number {
  const fundamental = 528;

  // Crisp soft strike transient
  scheduleMalletTouch(ctx, destination, sources, {
    start,
    startFreq: 880,
    endFreq: fundamental,
    gain: 0.018,
    duration: 0.024,
  });

  // Warm body octave underneath so the bell never feels thin
  schedulePartial(ctx, destination, sources, {
    start,
    freq: fundamental * 0.5,
    gain: 0.026,
    attack: 0.02,
    decay: 2.4,
  });

  // Luminous rin fundamental with ~1.4 Hz shimmer
  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental,
    beatHz: 1.4,
    gain: 0.17,
    attack: 0.012,
    decay: 4.5,
  });

  // Upper shimmering partials
  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental * 2.0,
    beatHz: 1.8,
    gain: 0.048,
    attack: 0.01,
    decay: 3.1,
  });

  scheduleShimmerPair(ctx, destination, sources, {
    start,
    freq: fundamental * 2.98,
    beatHz: 2.1,
    gain: 0.028,
    attack: 0.008,
    decay: 2.3,
  });

  schedulePartial(ctx, destination, sources, {
    start,
    freq: fundamental * 4.22,
    gain: 0.011,
    attack: 0.008,
    decay: 1.4,
  });

  return start + 4.6;
}

function scheduleSoftChime(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  start: number,
): number {
  const notes = [
    { freq: 523.25, offset: 0.0, gain: 0.125, decay: 3.0, beatHz: 1.1 }, // C5
    { freq: 659.25, offset: 0.18, gain: 0.12, decay: 3.3, beatHz: 1.2 }, // E5
    { freq: 783.99, offset: 0.36, gain: 0.13, decay: 4.0, beatHz: 1.3 }, // G5
  ];

  // Warm anchor note under the opening C5
  schedulePartial(ctx, destination, sources, {
    start,
    freq: 261.63,
    gain: 0.024,
    attack: 0.036,
    decay: 2.3,
  });

  let endTime = start;
  for (const note of notes) {
    const noteStart = start + note.offset;
    scheduleShimmerPair(ctx, destination, sources, {
      start: noteStart,
      freq: note.freq,
      beatHz: note.beatHz,
      gain: note.gain,
      attack: 0.028,
      decay: note.decay,
    });
    schedulePartial(ctx, destination, sources, {
      start: noteStart,
      freq: note.freq * 2.0,
      gain: note.gain * 0.17,
      attack: 0.022,
      decay: note.decay * 0.52,
    });
    endTime = Math.max(endTime, noteStart + 0.028 + note.decay + 0.06);
  }

  return endTime;
}

function scheduleTripleBowl(
  ctx: AudioContext,
  destination: AudioNode,
  sources: TrackedSource[],
  start: number,
): number {
  const strikes = [
    { offset: 0.0, scale: 0.78, decay: 4.4 },
    { offset: 1.4, scale: 0.9, decay: 4.8 },
    { offset: 2.8, scale: 0.84, decay: 5.5 },
  ];

  let endTime = start;
  for (const strike of strikes) {
    const strikeEnd = scheduleSingingBowlStrike(
      ctx,
      destination,
      sources,
      start + strike.offset,
      strike.scale,
      strike.decay,
    );
    endTime = Math.max(endTime, strikeEnd);
  }
  return endTime;
}

/**
 * Plays the selected meditation ending bell using offline Web Audio synthesis.
 * Any currently ringing preview is faded out smoothly before the new bell starts.
 * Returns true if an audible bell was triggered (false for silent or unavailable audio).
 */
export function playMeditationBell(bellId: MeditationBellId): boolean {
  stopMeditationBell();
  if (bellId === 'silent') {
    return false;
  }

  const ctx = getAudioContext();
  if (!ctx) {
    return false;
  }

  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // ignore autoplay restrictions in headless or locked contexts
      });
    }

    const start = ctx.currentTime + 0.015;
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(1, start);

    const warmthFilter = ctx.createBiquadFilter();
    warmthFilter.type = 'lowpass';
    warmthFilter.Q.setValueAtTime(0.55, start);
    const cutoffHz =
      bellId === 'temple_bell' ? 3800 : bellId === 'soft_chime' ? 3000 : 2100;
    warmthFilter.frequency.setValueAtTime(cutoffHz, start);

    warmthFilter.connect(bus);
    bus.connect(ctx.destination);

    const sources: TrackedSource[] = [];
    let endTime = start;

    switch (bellId) {
      case 'singing_bowl':
        endTime = scheduleSingingBowlStrike(ctx, warmthFilter, sources, start, 1, 5.5);
        break;
      case 'temple_bell':
        endTime = scheduleTempleBell(ctx, warmthFilter, sources, start);
        break;
      case 'soft_chime':
        endTime = scheduleSoftChime(ctx, warmthFilter, sources, start);
        break;
      case 'triple_bowl':
        endTime = scheduleTripleBowl(ctx, warmthFilter, sources, start);
        break;
    }

    const voice: ActiveVoice = {
      ctx,
      bus,
      sources,
      cleanupTimer: null,
      stopped: false,
    };

    const totalMs = Math.max(200, Math.ceil((endTime - ctx.currentTime + 0.15) * 1000));
    voice.cleanupTimer = window.setTimeout(() => {
      if (activeVoice === voice) {
        activeVoice = null;
      }
      voice.stopped = true;
      try {
        warmthFilter.disconnect();
        bus.disconnect();
      } catch {
        // ignore cleanup errors
      }
    }, totalMs);

    activeVoice = voice;
    return true;
  } catch {
    return false;
  }
}
