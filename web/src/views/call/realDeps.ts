// Real wiring: InterviewClient + audio.ts + api.finish. Kept apart from deps.ts so the demo
// never imports a value from client.ts, api.ts or audio.ts.
import { api } from "../../api.ts";
import { InterviewClient } from "../../phonic/client.ts";
import type { InterviewCallbacks } from "../../phonic/client.ts";
import type { CallDeps, CallDriver } from "./deps.ts";
import { RealCallMedia } from "./media.ts";

export function realDeps(sessionId: string): CallDeps {
  return {
    createDriver(cb: InterviewCallbacks): CallDriver {
      const client = new InterviewClient(sessionId, cb);
      return {
        // The real path always passes the 44.1 kHz context from beginJoin and a live stream.
        start: (ctx, stream) => client.start(ctx!, stream!),
        setMuted: (m) => client.setMuted(m),
        end: () => client.end(),
        dispose: () => client.dispose(),
      };
    },
    media: new RealCallMedia(),
    finish: async () => { await api.finish(sessionId); },
    guardUnload: true,
  };
}
