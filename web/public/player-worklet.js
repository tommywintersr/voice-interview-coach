// Playback worklet (runs on the audio rendering thread).
// A growable ring buffer of float samples fed with Int16 little-endian PCM at 44100 Hz.
// Messages in:  {type:"push", pcm: ArrayBuffer}   append audio
//               {type:"flush", hold: boolean}     drop everything queued (barge-in);
//                                                 with hold, queue but do not play new audio
//               {type:"release"}                  end a hold, play what is queued
//               {type:"stop"}                     end the processor
// Messages out: {type:"playing"}                  queue went from empty to non-empty
//               {type:"drained"}                  queue went from non-empty to empty

const INITIAL_CAPACITY = 44100 * 30;

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = INITIAL_CAPACITY;
    this.ring = new Float32Array(this.cap);
    this.read = 0;
    this.size = 0;
    this.held = false;
    this.stopped = false;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      switch (d.type) {
        case "push":
          if (d.pcm) this.push(d.pcm);
          break;
        case "flush":
          this.clear();
          this.held = !!d.hold;
          break;
        case "release":
          this.held = false;
          break;
        case "stop":
          this.stopped = true;
          this.clear();
          break;
      }
    };
  }

  clear() {
    const had = this.size > 0;
    this.read = 0;
    this.size = 0;
    if (had) this.port.postMessage({ type: "drained" });
  }

  grow(need) {
    let cap = this.cap * 2;
    while (cap < need) cap *= 2;
    const next = new Float32Array(cap);
    for (let i = 0; i < this.size; i++) next[i] = this.ring[(this.read + i) % this.cap];
    this.ring = next;
    this.cap = cap;
    this.read = 0;
  }

  push(buffer) {
    const view = new DataView(buffer);
    const n = buffer.byteLength >> 1;
    if (n === 0) return;
    if (this.size + n > this.cap) this.grow(this.size + n);
    const wasEmpty = this.size === 0;
    let w = (this.read + this.size) % this.cap;
    for (let i = 0; i < n; i++) {
      this.ring[w] = view.getInt16(i * 2, true) / 32768;
      w++;
      if (w === this.cap) w = 0;
    }
    this.size += n;
    if (wasEmpty) this.port.postMessage({ type: "playing" });
  }

  process(_inputs, outputs) {
    if (this.stopped) return false;
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const ch0 = out[0];
    const len = ch0.length;
    if (this.held || this.size === 0) {
      for (let c = 0; c < out.length; c++) out[c].fill(0);
      return true;
    }
    const k = Math.min(len, this.size);
    for (let i = 0; i < k; i++) {
      ch0[i] = this.ring[this.read];
      this.read++;
      if (this.read === this.cap) this.read = 0;
    }
    if (k < len) ch0.fill(0, k);
    for (let c = 1; c < out.length; c++) out[c].set(ch0);
    this.size -= k;
    if (this.size === 0) {
      this.read = 0;
      this.port.postMessage({ type: "drained" });
    }
    return true;
  }
}

registerProcessor("player-processor", PlayerProcessor);
