// Child process for SherpaDiarizer (docs/plans/real-interview-lessons.md, Gate review G13). Never imported by the server.
// Usage: node [tsx hooks] real-diarize-worker.ts <wav> <out.json> <segmentation.onnx> <embedding.onnx>
// Writes [{ start_ms, end_ms, speaker }] to <out.json> and exits 0; on any failure exits 1 and writes nothing.
// Prints nothing. Uses erasable TypeScript only, so plain Node type stripping can run it too.
import fs from "node:fs";

interface SherpaModule {
  readWave(path: string): { samples: Float32Array; sampleRate: number };
  OfflineSpeakerDiarization: new (cfg: unknown) => {
    sampleRate?: number;
    process(samples: Float32Array): Array<{ start: number; end: number; speaker: number }>;
  };
}

async function main(): Promise<void> {
  const [wav, out, segModel, embModel] = process.argv.slice(2);
  if (!wav || !out || !segModel || !embModel) process.exit(1);
  const pkg = "sherpa-onnx-node";   // a variable specifier: no type declarations needed, nothing resolved at typecheck
  const mod = (await import(pkg)) as SherpaModule & { default?: SherpaModule };
  const sherpa: SherpaModule = typeof mod.OfflineSpeakerDiarization === "function" ? mod : (mod.default as SherpaModule);
  const sd = new sherpa.OfflineSpeakerDiarization({
    segmentation: { pyannote: { model: segModel }, numThreads: 2 },
    embedding: { model: embModel, numThreads: 2 },
    clustering: { numClusters: -1, threshold: 0.5 },
    minDurationOn: 0.2,
    minDurationOff: 0.5,
  });
  const wave = sherpa.readWave(wav);
  if (typeof sd.sampleRate === "number" && sd.sampleRate !== wave.sampleRate) process.exit(1);
  const segs = sd.process(wave.samples);
  const spans = (Array.isArray(segs) ? segs : []).map((s) => ({
    start_ms: Math.round(Number(s.start) * 1000),
    end_ms: Math.round(Number(s.end) * 1000),
    speaker: Number(s.speaker),
  }));
  fs.writeFileSync(out, JSON.stringify(spans), "utf8");
}

main().then(() => process.exit(0), () => process.exit(1));
