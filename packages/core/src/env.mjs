// Minimal .env loader (no deps). Looks at ./.env then ./.env (repo root).
import { readFileSync, existsSync } from "node:fs";
export function loadEnv() {
  for (const path of [".env", "./.env", ".././.env"]) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
    break;
  }
}
