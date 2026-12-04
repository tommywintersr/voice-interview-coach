// Mic capture worklet (runs on the audio rendering thread).
// The AudioContext runs at 44100 Hz, so each 128-sample render quantum is 2.9 ms.
// We accumulate quanta into fixed 882-sample frames (20 ms), mix to mono, convert
// to Int16 little-endian and post every frame to the main thread, including
// silent and muted frames (a paused stream gets closed by Phonic with 4506).
// A frame is always exactly 882 samples, well under Phonic's 40 ms (1764) limit.

const FRAME_SAMPLES = 882;

class MicFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(FRAME_SAMPLES);
    this.fill = 0;
    this.muted = false;
    this.stopped = false;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.type === "mute") this.muted = !!d.muted;
      else if (d.type === "stop") this.stopped = true;
    };
  }

  emitFrame() {
    const buf = new ArrayBuffer(FRAME_SAMPLES * 2);
    const view = new DataView(buf);
    let sumSq = 0;
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      let s = this.frame[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      sumSq += s * s;
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    this.fill = 0;
    this.port.postMessage({ type: "frame", pcm: buf, rms: Math.sqrt(sumSq / FRAME_SAMPLES) }, [buf]);
  }

  process(inputs) {
    if (this.stopped) return false;
    const channels = (inputs && inputs[0]) || [];
    const nch = channels.length;
    // No input channels (track not yet live or ended): treat the quantum as silence
    // so the stream never pauses.
    const len = nch > 0 ? channels[0].length : 128;
    for (let i = 0; i < len; i++) {
      let s = 0;
      if (!this.muted && nch > 0) {
        for (let c = 0; c < nch; c++) s += channels[c][i];
        s /= nch;
      }
      this.frame[this.fill++] = s;
      if (this.fill === FRAME_SAMPLES) this.emitFrame();
    }
    return true;
  }
}

registerProcessor("mic-frame-processor", MicFrameProcessor);
