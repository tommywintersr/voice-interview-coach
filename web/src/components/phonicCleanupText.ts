// Pure wording for PhonicCleanupLine (no React, no CSS), so check-setup.ts can test it offline.
import type { PhonicCleanup } from "../../../server/types.ts";

/** The text for a state. Never includes an id or URL. */
export function cleanupText(c: PhonicCleanup): string {
  switch (c.state) {
    case "waiting": return "Deleting from Phonic once the recording is saved…";
    case "deleting": return "Deleting from Phonic…";
    case "deleted":
      return c.verified ? "Deleted from Phonic (confirmed)" : "Deleted from Phonic; Phonic is still finishing the removal";
    case "held":
      return c.reason === "no_transcript"
        ? "No transcript was saved for this call, so it is still on Phonic."
        : "The recording couldn't be saved, so this call is still on Phonic.";
    case "failed":
      return c.message || "Couldn't delete this call from Phonic.";
  }
}

export const NO_REPLAY_TEXT = "The recording could not be saved before the delete, so there is no replay for this call.";
