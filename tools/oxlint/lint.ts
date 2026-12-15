import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

// Keep unrelated .env secrets out of lint plugins and the editor and commit hook off paid requests.
if (existsSync(".env")) {
    const env = parseEnv(readFileSync(".env", "utf8"));
    for (const name of ["TYPESAFE_BASE_URL", "TYPESAFE_API_KEY"]) {
        const value = env[name];
        if (value !== undefined) process.env[name] ??= value;
    }
}

if (process.env.TYPESAFE_API_KEY?.trim() && !process.env.TYPESAFE_BASE_URL?.trim()) {
    throw new Error("Set TYPESAFE_BASE_URL before running Jev with an OpenRouter key.");
}

const vp = fileURLToPath(import.meta.resolve("vite-plus/bin"));
const result = spawnSync(process.execPath, [vp, "lint", ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
