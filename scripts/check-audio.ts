// Offline checks for docs/plans/audio.md (no network beyond 127.0.0.1). Run: npx tsx scripts/check-audio.ts
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import {
  assertPhonicDeleteAllowed, audioFilePath, CaptureError, captureToDir, findFfmpeg, MSG, parseWavHeader, wavDurationMs,
} from "../server/audio.ts";
import { HttpError } from "../server/store.ts";
import type { Session, Turn } from "../server/types.ts";

const SECRET = "SECRET123";
let passed = 0;
const failures: string[] = [];
async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    origLog(`ok   ${name}`);
  } catch (e) {
    failures.push(name);
    origLog(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------- console capture (hygiene) ----------
const captured: string[] = [];
const origLog = console.log.bind(console);
const origErr = console.error.bind(console);
console.log = (...a: unknown[]) => { captured.push(a.map(String).join(" ")); };
console.error = (...a: unknown[]) => { captured.push(a.map(String).join(" ")); };
const seen: string[] = []; // every thrown message/stack/JSON and every returned object
function remember(x: unknown): void {
  if (x instanceof Error) seen.push(`${x.name} ${x.message} ${x.stack ?? ""} ${JSON.stringify(x)} ${String((x as { cause?: unknown }).cause ?? "")}`);
  else seen.push(JSON.stringify(x));
}

// ---------- WAV synthesis ----------
function makeWav(o: { format?: number; channels: number; rate: number; bits: number; seconds: number; dataSize?: number }): Buffer {
  const format = o.format ?? 1;
  const blockAlign = o.channels * (o.bits / 8);
  const byteRate = o.rate * blockAlign;
  const frames = Math.round(o.rate * o.seconds);
  const data = Buffer.alloc(frames * blockAlign);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < o.channels; c++) {
      const v = Math.sin((2 * Math.PI * 440 * i) / o.rate) * 0.3;
      const off = i * blockAlign + c * (o.bits / 8);
      if (o.bits === 16) data.writeInt16LE(Math.round(v * 32767), off);
      else data[off] = format === 7 ? (Math.round(v * 100) + 128) & 0xff : Math.round((v + 1) * 127);
    }
  }
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8, "latin1");
  h.write("fmt ", 12, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(format, 20);
  h.writeUInt16LE(o.channels, 22);
  h.writeUInt32LE(o.rate, 24);
  h.writeUInt32LE(byteRate, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(o.bits, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(o.dataSize ?? data.length, 40);
  return Buffer.concat([h, data]);
}

const pcmMono16k = makeWav({ channels: 1, rate: 16000, bits: 16, seconds: 2.5 });
const pcmStereo44 = makeWav({ channels: 2, rate: 44100, bits: 16, seconds: 3 });
const ulaw8k = makeWav({ format: 7, channels: 1, rate: 8000, bits: 8, seconds: 3 });
const streamed = makeWav({ channels: 1, rate: 16000, bits: 16, seconds: 2, dataSize: 0xffffffff });
const shortWav = makeWav({ channels: 1, rate: 16000, bits: 16, seconds: 0.5 });
const bigWav = makeWav({ channels: 1, rate: 44100, bits: 16, seconds: 12 }); // ~1.06 MB

// ---------- parseWavHeader ----------
await check("parseWavHeader: PCM16 mono 16 kHz", () => {
  const h = parseWavHeader(pcmMono16k);
  assert.ok(h);
  assert.deepEqual([h.format, h.channels, h.sampleRate, h.byteRate, h.dataOffset], [1, 1, 16000, 32000, 44]);
  assert.equal(wavDurationMs(h, pcmMono16k.length), 2500);
});
await check("parseWavHeader: stereo 44.1 kHz", () => {
  const h = parseWavHeader(pcmStereo44);
  assert.ok(h);
  assert.deepEqual([h.channels, h.sampleRate, h.byteRate], [2, 44100, 176400]);
  assert.equal(wavDurationMs(h, pcmStereo44.length), 3000);
});
await check("parseWavHeader: µ-law 8 kHz (format 7)", () => {
  const h = parseWavHeader(ulaw8k);
  assert.ok(h);
  assert.deepEqual([h.format, h.channels, h.sampleRate, h.byteRate], [7, 1, 8000, 8000]);
  assert.equal(wavDurationMs(h, ulaw8k.length), 3000);
});
await check("parseWavHeader: data size 0xFFFFFFFF uses the file length", () => {
  const h = parseWavHeader(streamed);
  assert.ok(h);
  assert.equal(h.dataBytes, null);
  assert.equal(wavDurationMs(h, streamed.length), 2000);
});
await check("parseWavHeader: non-RIFF is null", () => {
  assert.equal(parseWavHeader(Buffer.from("<!doctype html><html>nope</html>")), null);
  assert.equal(parseWavHeader(Buffer.alloc(3)), null);
});

// ---------- local server + fetch shim ----------
const routes: Record<string, (req: http.IncomingMessage, res: http.ServerResponse) => void> = {};
let hits: Record<string, number> = {};
const server = http.createServer((req, res) => {
  const p = (req.url ?? "").split("?")[0];
  hits[p] = (hits[p] ?? 0) + 1;
  const r = routes[p];
  if (!r) { res.statusCode = 404; res.end(); return; }
  r(req, res);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as AddressInfo).port;
const url = (p: string) => `https://127.0.0.1:${port}${p}?X-Amz-Signature=${SECRET}&X-Amz-Credential=abc`;
let fetchCalls = 0;
let lastAuth: string | undefined | null = null;
const fetchShim: typeof fetch = async (input, init) => {
  fetchCalls++;
  const u = String(input);
  const hdrs = new Headers(init?.headers);
  lastAuth = hdrs.get("authorization");
  const r = await fetch(u.replace(/^https:/, "http:"), init);
  const out = new Response(r.body, { status: r.status, headers: r.headers });
  Object.defineProperty(out, "url", { value: u });
  return out;
};
const throwingFetch: typeof fetch = async (input) => {
  fetchCalls++;
  throw new TypeError(`fetch failed for ${String(input)}`, { cause: new Error(`connect ECONNREFUSED ${String(input)}`) });
};
const send = (body: Buffer, type = "audio/wav", extra: Record<string, string> = {}) =>
  (_req: http.IncomingMessage, res: http.ServerResponse) => {
    res.writeHead(200, { "Content-Type": type, "Content-Length": String(body.length), ...extra });
    res.end(body);
  };
routes["/wav"] = send(pcmStereo44);
routes["/gz"] = send(zlib.gzipSync(pcmStereo44), "application/octet-stream");
routes["/ulaw"] = send(ulaw8k);
routes["/html"] = send(Buffer.from("<html><body>Access denied</body></html>"), "text/html");
routes["/short"] = send(shortWav);
routes["/big"] = send(bigWav);
routes["/big-chunked"] = (_req, res) => { res.writeHead(200, { "Content-Type": "audio/wav" }); res.end(bigWav); };
routes["/gz-big"] = send(zlib.gzipSync(bigWav), "application/octet-stream");
let once401 = 0;
routes["/401once"] = (req, res) => {
  if (once401++ === 0) { res.statusCode = 401; res.end("expired"); return; }
  send(pcmMono16k)(req, res);
};
routes["/401"] = (_req, res) => { res.statusCode = 401; res.end("expired"); };
routes["/slow"] = (_req, res) => {
  res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": String(bigWav.length) });
  res.write(bigWav.subarray(0, 64 * 1024));
  // never finishes; the test aborts
};

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "check-audio-"));
let n = 0;
const newDir = () => { const d = path.join(tmpRoot, String(n++)); fs.mkdirSync(d); return d; };
const tmpLeft = (d: string) => fs.readdirSync(d).filter((f) => f.endsWith(".tmp"));
const base = (extra: Partial<Parameters<typeof captureToDir>[2]> = {}) =>
  ({ signal: new AbortController().signal, fetchImpl: fetchShim, minFreeBytes: 0, ...extra });

async function expectFail(p: Promise<unknown>, reason: RegExp | string, message?: string): Promise<CaptureError> {
  try {
    const r = await p;
    remember(r);
  } catch (e) {
    remember(e);
    assert.ok(e instanceof CaptureError, `expected CaptureError, got ${e instanceof Error ? e.name : typeof e}`);
    if (typeof reason === "string") assert.equal(e.reason, reason);
    else assert.match(e.reason, reason);
    if (message) assert.equal(e.message, message);
    return e;
  }
  throw new Error("expected a failure");
}

function ffprobe(file: string): Promise<{ codec: string; channels: number; rate: number; duration: number } | null> {
  return new Promise((resolve) => {
    execFile("/opt/homebrew/bin/ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels:format=duration", "-of", "json", file], (err, out) => {
      if (err) return resolve(null);
      const j = JSON.parse(String(out));
      resolve({ codec: j.streams[0].codec_name, channels: Number(j.streams[0].channels), rate: Number(j.streams[0].sample_rate), duration: Number(j.format.duration) });
    });
  });
}

const ffmpeg = await findFfmpeg();
origLog(`ffmpeg: ${ffmpeg ?? "not found (ffmpeg cases skipped)"}`);

// ---------- captureToDir ----------
for (const [label, route] of [["gzipped WAV", "/gz"], ["plain WAV", "/wav"]] as const) {
  if (ffmpeg) {
    await check(`captureToDir: ${label} -> mono 44.1 kHz audio.m4a`, async () => {
      const d = newDir();
      const r = await captureToDir(d, url(route), base({ ffmpeg }));
      remember(r);
      assert.equal(r.file, "audio.m4a");
      assert.equal(r.mime, "audio/mp4");
      assert.ok(Math.abs(r.duration_ms - 3000) <= 20);
      assert.deepEqual([r.channels, r.sample_rate], [2, 44100]);
      assert.deepEqual(fs.readdirSync(d), ["audio.m4a"]);
      assert.equal(r.bytes, fs.statSync(path.join(d, "audio.m4a")).size);
      const p = await ffprobe(path.join(d, "audio.m4a"));
      if (p) {
        assert.equal(p.codec, "aac");
        assert.equal(p.channels, 1);
        assert.equal(p.rate, 44100);
        assert.ok(Math.abs(p.duration * 1000 - 3000) < 100);
      }
    });
  }
  await check(`captureToDir: ${label} with ffmpeg null -> audio.wav`, async () => {
    const d = newDir();
    const r = await captureToDir(d, url(route), base({ ffmpeg: null }));
    remember(r);
    assert.equal(r.file, "audio.wav");
    assert.equal(r.mime, "audio/wav");
    assert.ok(Math.abs(r.duration_ms - 3000) <= 20);
    assert.deepEqual(fs.readdirSync(d), ["audio.wav"]);
    assert.deepEqual(fs.readFileSync(path.join(d, "audio.wav")), pcmStereo44);
  });
}
await check("captureToDir: no Authorization header on the download", async () => {
  lastAuth = "unset";
  await captureToDir(newDir(), url("/wav"), base({ ffmpeg: null }));
  assert.equal(lastAuth, null);
});
await check("captureToDir: body over maxBytes (content-length) rejected, no tmp", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/big"), base({ ffmpeg: null, maxBytes: 1024 * 1024 })), "too_large", MSG.size);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: chunked body over maxBytes rejected, no tmp", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/big-chunked"), base({ ffmpeg: null, maxBytes: 1024 * 1024 })), "too_large", MSG.size);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: gunzipped WAV over maxBytes rejected, no tmp", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/gz-big"), base({ ffmpeg: null, maxBytes: 1024 * 1024 })), "too_large", MSG.size);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: HTML body rejected with the format message", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/html"), base({ ffmpeg: null })), "bad_format", MSG.format);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: under 1 s rejected", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/short"), base({ ffmpeg: null })), "too_short", MSG.format);
  assert.deepEqual(fs.readdirSync(d), []);
});
if (ffmpeg) {
  await check("captureToDir: µ-law with ffmpeg -> playable mono 44.1 kHz m4a", async () => {
    const d = newDir();
    const r = await captureToDir(d, url("/ulaw"), base({ ffmpeg }));
    remember(r);
    assert.equal(r.file, "audio.m4a");
    assert.deepEqual([r.channels, r.sample_rate, r.duration_ms], [1, 8000, 3000]);
    const p = await ffprobe(path.join(d, "audio.m4a"));
    if (p) assert.deepEqual([p.codec, p.channels, p.rate], ["aac", 1, 44100]);
  });
}
await check("captureToDir: µ-law without ffmpeg fails with the install message", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/ulaw"), base({ ffmpeg: null })), "no_ffmpeg", MSG.ffmpeg);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: PCM over maxWavFallbackBytes without ffmpeg fails with the install message", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/wav"), base({ ffmpeg: null, maxWavFallbackBytes: 100_000 })), "no_ffmpeg", MSG.ffmpeg);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: broken ffmpeg falls back to the PCM WAV", async () => {
  const d = newDir();
  const r = await captureToDir(d, url("/wav"), base({ ffmpeg: "/usr/bin/false" }));
  assert.equal(r.file, "audio.wav");
  assert.deepEqual(fs.readdirSync(d), ["audio.wav"]);
});
await check("captureToDir: 401 on the first download triggers exactly one re-GET", async () => {
  once401 = 0;
  let refreshes = 0;
  const d = newDir();
  const r = await captureToDir(d, url("/401once"), base({ ffmpeg: null, refreshUrl: async () => { refreshes++; return url("/401once"); } }));
  assert.equal(refreshes, 1);
  assert.equal(r.file, "audio.wav");
});
await check("captureToDir: 401 twice fails after one re-GET", async () => {
  let refreshes = 0;
  const d = newDir();
  await expectFail(captureToDir(d, url("/401"), base({ ffmpeg: null, refreshUrl: async () => { refreshes++; return url("/401"); } })), "http_401", MSG.network);
  assert.equal(refreshes, 1);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: http: URL refused before any request", async () => {
  fetchCalls = 0;
  const d = newDir();
  await expectFail(captureToDir(d, `http://127.0.0.1:${port}/wav?X-Amz-Signature=${SECRET}`, base({ ffmpeg: null })), "bad_url", MSG.network);
  assert.equal(fetchCalls, 0);
});
await check("captureToDir: redirect to http: refused", async () => {
  const redirShim: typeof fetch = async (input, init) => {
    const r = await fetch(String(input).replace(/^https:/, "http:"), init);
    const out = new Response(r.body, { status: r.status, headers: r.headers });
    Object.defineProperty(out, "url", { value: `http://127.0.0.1:${port}/wav?X-Amz-Signature=${SECRET}` });
    return out;
  };
  const d = newDir();
  await expectFail(captureToDir(d, url("/wav"), base({ ffmpeg: null, fetchImpl: redirShim })), "bad_redirect", MSG.network);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: a throwing fetch maps to the fixed network message", async () => {
  const d = newDir();
  const e = await expectFail(captureToDir(d, url("/wav"), base({ ffmpeg: null, fetchImpl: throwingFetch })), "network", MSG.network);
  assert.equal((e as { cause?: unknown }).cause, undefined);
});
await check("captureToDir: abort mid-download leaves no tmp", async () => {
  const d = newDir();
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 300);
  await expectFail(captureToDir(d, url("/slow"), { ...base({ ffmpeg: null }), signal: ctrl.signal }), "aborted", MSG.interrupted);
  assert.deepEqual(tmpLeft(d), []);
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: commit() false skips the final rename", async () => {
  const d = newDir();
  await expectFail(captureToDir(d, url("/wav"), base({ ffmpeg: null, commit: () => false })), "session_gone");
  assert.deepEqual(fs.readdirSync(d), []);
});
await check("captureToDir: missing folder is not recreated", async () => {
  const d = path.join(tmpRoot, "gone");
  await expectFail(captureToDir(d, url("/wav"), base({ ffmpeg: null })), /session_gone/);
  assert.equal(fs.existsSync(d), false);
});
await check("captureToDir: re-fetch as wav removes an older m4a", async () => {
  const d = newDir();
  fs.writeFileSync(path.join(d, "audio.m4a"), "old");
  const r = await captureToDir(d, url("/wav"), base({ ffmpeg: null }));
  assert.equal(r.file, "audio.wav");
  assert.deepEqual(fs.readdirSync(d), ["audio.wav"]);
});

// ---------- URL hygiene ----------
await check("URL hygiene: secret never in errors, results or console", () => {
  const all = [...seen, ...captured].join("\n");
  assert.equal(all.includes(SECRET), false, "SECRET123 leaked");
  assert.equal(/X-Amz/i.test(all), false, "X-Amz leaked");
  assert.ok(seen.length > 10);
});

// ---------- delete guard and file lookup (pure) ----------
const sess = (audio: Session["audio"], id = "20990101-000000-abcd"): Session => ({
  id, created_at: "", updated_at: "", input: {} as Session["input"], title: "", status: "done", error: null, mode: "web",
  conversation_id: "conv_fake", started_at: null, ended_at: null, plan_summary: null, outcome: null,
  transcript_source: "phonic", phonic_deleted: false, audio,
});
const rec = (state: NonNullable<Session["audio"]>["state"]): NonNullable<Session["audio"]> =>
  ({ state, file: state === "saved" ? "audio.m4a" : null, bytes: null, duration_ms: null, t0: null, saved_at: null, message: null });
const code409 = (fn: () => void) => {
  try { fn(); } catch (e) { assert.ok(e instanceof HttpError); assert.equal(e.status, 409); assert.equal(e.code, "audio_not_saved"); return e.message; }
  throw new Error("expected 409");
};
await check("assertPhonicDeleteAllowed: saved and unavailable pass; others 409 unless without_audio", () => {
  const prev = process.env.KEEP_CALL_AUDIO;
  delete process.env.KEEP_CALL_AUDIO;
  assertPhonicDeleteAllowed(sess(rec("saved")), false);
  assertPhonicDeleteAllowed(sess(rec("unavailable")), false);
  assert.equal(code409(() => assertPhonicDeleteAllowed(sess(rec("pending")), false)), "The recording is still being saved. Try again in a minute.");
  assert.equal(code409(() => assertPhonicDeleteAllowed(sess(rec("failed")), false)), "The recording isn't saved on this computer yet.");
  code409(() => assertPhonicDeleteAllowed(sess(null), false));
  code409(() => assertPhonicDeleteAllowed(sess(undefined), false));
  for (const a of [rec("pending"), rec("failed"), null, undefined]) assertPhonicDeleteAllowed(sess(a), true);
  process.env.KEEP_CALL_AUDIO = "0";
  assertPhonicDeleteAllowed(sess(null), false);
  if (prev === undefined) delete process.env.KEEP_CALL_AUDIO; else process.env.KEEP_CALL_AUDIO = prev;
});
await check("audioFilePath: null unless saved, a literal name, and the file exists", () => {
  assert.equal(audioFilePath(sess(rec("pending"))), null);
  assert.equal(audioFilePath(sess(rec("saved"))), null); // no such session folder
  assert.equal(audioFilePath(sess({ ...rec("saved"), file: "../../.env" as "audio.m4a" })), null);
  assert.equal(audioFilePath(sess(rec("saved"), "../x")), null);
});


server.closeAllConnections();
server.close();
fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log = origLog;
console.error = origErr;
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
