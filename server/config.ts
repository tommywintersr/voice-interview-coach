import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import type { AppConfigPublic } from "./types.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(repoRoot, ".env"), quiet: true });

const PHONE_RE = /^\+[1-9]\d{7,14}$/;

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function load() {
  const phonicApiKey = (process.env.PHONIC_API_KEY ?? "").trim();
  if (!phonicApiKey) {
    throw new Error("PHONIC_API_KEY is missing. Set it in .env at the repo root (see .env.example).");
  }
  const phoneRaw = (process.env.MY_PHONE_NUMBER ?? "").trim();
  let myPhoneNumber: string | null = null;
  if (phoneRaw) {
    if (!PHONE_RE.test(phoneRaw)) {
      throw new Error("MY_PHONE_NUMBER is not valid E.164 (expected like +15551234567). Fix it in .env or leave it empty.");
    }
    myPhoneNumber = phoneRaw;
  }
  const jobAppsRaw = (process.env.JOB_APPS_DIR ?? "").trim();
  return {
    phonicApiKey,
    candidateName: (process.env.CANDIDATE_NAME ?? "").trim() || "there",
    jobAppsDir: jobAppsRaw ? path.resolve(expandHome(jobAppsRaw)) : "",
    myPhoneNumber,
    dataDir: path.join(repoRoot, "data"),
  };
}

export const config = load();

export function publicConfig(): AppConfigPublic {
  const phone = config.myPhoneNumber;
  let career = false;
  if (config.jobAppsDir) {
    try {
      career = fs.statSync(path.join(config.jobAppsDir, "01-profile", "career-history.md")).isFile();
    } catch {
      career = false;
    }
  }
  return {
    candidate_name: config.candidateName,
    phone_enabled: phone !== null,
    phone_hint: phone ? `••${phone.slice(-2)}` : null,
    career_history_available: career,
  };
}
