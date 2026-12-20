import { spawn, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const started = performance.now();
const pythonWorkers = process.env.BUNMINE_PYTHON_WORKERS ?? "4";
if (!Number.isSafeInteger(Number(pythonWorkers)) || Number(pythonWorkers) < 1) {
    throw new Error("BUNMINE_PYTHON_WORKERS must be a positive integer");
}
const lint = spawnSync(process.execPath, ["tools/run-python.mjs", "-m", "ruff", "check", "backend/"], { stdio: "inherit" });
if (lint.error) console.error(lint.error);
if (lint.status !== 0 || lint.error) process.exit(lint.status ?? 1);

function run(name, args) {
    return new Promise(resolve => {
        const child = spawn(process.execPath, args, { stdio: "inherit" });
        child.on("error", error => console.error(name, error));
        child.on("close", (code, signal) => {
            const ok = code === 0 && !signal;
            console.log(`[check] ${name}: ${ok ? "PASS" : "FAIL"}`);
            resolve(ok);
        });
    });
}

const results = await Promise.all([
    run("Frontend", ["tools/run-frontend-tests.mjs"]),
    run("Python", ["tools/run-python.mjs", "-m", "pytest", "-q", "-n", pythonWorkers, "--dist", "loadfile", "-o", "cache_dir=tmp/pytest-cache"]),
]);
console.log(`[check] Total: ${((performance.now() - started) / 1000).toFixed(2)}s`);
process.exitCode = results.every(Boolean) ? 0 : 1;
