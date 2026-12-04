// Real green-room media: the preview mic (openMicrophone(), unchanged) with an AnalyserNode
// for the mic check, and the stream hand-off at Join. No device enumeration (gate change 3).
import { createAudioContext, openMicrophone, releaseAudio } from "../../phonic/audio.ts";
import type { CallMedia } from "./deps.ts";

export class RealCallMedia implements CallMedia {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private raf = 0;
  private seq = 0;
  private listeners = new Set<(rms: number) => void>();
  private resumeHandler: (() => void) | null = null;

  async openPreview(): Promise<{ ok: true } | { ok: false; message: string }> {
    this.closePreview();
    const seq = ++this.seq;
    const mic = await openMicrophone();
    if (seq !== this.seq) {
      // Stale (Try again, Join or unmount happened meanwhile): never keep this stream.
      if (mic.ok) mic.stream.getTracks().forEach((t) => t.stop());
      return { ok: false, message: "Cancelled." };
    }
    if (!mic.ok) return { ok: false, message: mic.message };
    this.stream = mic.stream;
    try {
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(mic.stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      this.ctx = ctx;
      this.analyser = an;
      this.buf = new Float32Array(new ArrayBuffer(an.fftSize * 4));
      // Created without a click, so it may start suspended; the meter is neutral until it resumes.
      void ctx.resume().catch(() => undefined);
      const resume = () => { void this.ctx?.resume().catch(() => undefined); };
      this.resumeHandler = resume;
      window.addEventListener("pointerdown", resume, true);
      window.addEventListener("keydown", resume, true);
      this.loop();
    } catch {
      // The meter is a nicety; a failed analyser never blocks Join.
    }
    return { ok: true };
  }

  onPreviewLevel(cb: (rms: number) => void): () => void {
    this.listeners.add(cb);
    return () => { this.listeners.delete(cb); };
  }

  beginJoin(): { ok: true; ctx: AudioContext } | { ok: false; title: string; message: string } {
    const a = createAudioContext();
    if (!a.ok) return { ok: false, title: "Use Chrome", message: a.message };
    return { ok: true, ctx: a.ctx };
  }

  takeStream(): Promise<{ ok: true; stream: MediaStream } | { ok: false; message: string }> {
    this.seq++; // discard any openPreview still in flight
    const s = this.stream;
    this.stream = null; // ownership moves now: closePreview never stops these tracks
    this.stopPreviewGraph();
    if (s && s.getAudioTracks().some((t) => t.readyState === "live")) {
      return Promise.resolve({ ok: true, stream: s });
    }
    s?.getTracks().forEach((t) => t.stop());
    return openMicrophone().then((m) => (m.ok ? { ok: true as const, stream: m.stream } : { ok: false as const, message: m.message }));
  }

  closePreview(): void {
    this.seq++;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.stopPreviewGraph();
  }

  release(ctx: AudioContext | null, stream: MediaStream | null): Promise<void> {
    return releaseAudio(ctx, stream);
  }

  private loop(): void {
    const tick = () => {
      const an = this.analyser;
      const buf = this.buf;
      if (!an || !buf) return;
      let rms = 0;
      if (this.ctx?.state === "running") {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        rms = Math.sqrt(sum / buf.length);
      }
      for (const l of this.listeners) l(rms);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stopPreviewGraph(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.resumeHandler) {
      window.removeEventListener("pointerdown", this.resumeHandler, true);
      window.removeEventListener("keydown", this.resumeHandler, true);
      this.resumeHandler = null;
    }
    this.analyser = null;
    this.buf = null;
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => undefined);
    for (const l of this.listeners) l(0);
  }
}
