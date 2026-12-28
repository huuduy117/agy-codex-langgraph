import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveExecutable } from "../src/adapters/subprocess.js";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const webDir = path.join(rootDir, "web");

async function main() {
  const tsxCmd = await resolveExecutable(
    path.join(rootDir, "node_modules", ".bin", "tsx")
  );
  const viteCmd = await resolveExecutable(
    path.join(webDir, "node_modules", ".bin", "vite")
  );

  const apiServer = spawn(
    tsxCmd.executable,
    [...tsxCmd.prefixArgs, path.join(rootDir, "src", "server.ts")],
    {
      cwd: rootDir,
      stdio: "inherit",
      shell: false,
    }
  );

  const webServer = spawn(
    viteCmd.executable,
    [...viteCmd.prefixArgs, "--host", "127.0.0.1", "--port", "5173"],
    {
      cwd: webDir,
      stdio: "inherit",
      shell: false,
    }
  );

  const shutdown = () => {
    apiServer.kill("SIGTERM");
    webServer.kill("SIGTERM");
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  apiServer.on("exit", (code) => {
    webServer.kill("SIGTERM");
    process.exitCode = code ?? 0;
  });

  webServer.on("exit", (code) => {
    apiServer.kill("SIGTERM");
    process.exitCode = code ?? 0;
  });
}

main().catch((err) => {
  console.error("Failed to launch UI dev servers:", err);
  process.exitCode = 1;
});
