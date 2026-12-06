let context: AudioContext | undefined;
const gains = new WeakMap<HTMLMediaElement, { source: MediaElementAudioSourceNode; gain: GainNode; connected: boolean }>();

// HTMLMediaElement.volume stops at 1. A gain node lets positive dB settings
// use the same multiplier as waveform drawing and exported audio.
export function setEditAudioGain(audio: HTMLMediaElement, value: number, playing: boolean): void {
  let nodes = gains.get(audio);
  if (!nodes && playing) {
    context ??= new AudioContext();
    const gain = context.createGain();
    const source = context.createMediaElementSource(audio);
    nodes = { source, gain, connected: false };
    gains.set(audio, nodes);
  }
  if (nodes) {
    if (!nodes.connected) {
      nodes.source.connect(nodes.gain);
      nodes.gain.connect(context!.destination);
      nodes.connected = true;
    }
    audio.volume = 1;
    nodes.gain.gain.value = Math.max(0, value);
    if (playing && context?.state === "suspended") void context.resume().catch(() => undefined);
  } else {
    audio.volume = Math.min(1, Math.max(0, value));
  }
}

export function releaseEditAudioGain(audio: HTMLMediaElement): void {
  const nodes = gains.get(audio);
  nodes?.source.disconnect();
  nodes?.gain.disconnect();
  if (nodes) nodes.connected = false;
}
