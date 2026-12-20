import fs from "node:fs";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const started = performance.now();
const requested = process.env.BUNMINE_TEST_WORKERS;
const workers = requested === undefined
    ? Math.min(4, os.availableParallelism())
    : Number(requested);
if (!Number.isSafeInteger(workers) || workers < 1) {
    throw new Error("BUNMINE_TEST_WORKERS must be a positive integer");
}

function runBuild(args) {
    const start = performance.now();
    const result = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
    console.log(`[build] ${args.join(" ")}: ${((performance.now() - start) / 1000).toFixed(2)}s`);
}

// Local scheduling history is not part of the repository or build output.
const timingFile = "tmp/frontend-test-timings.json";
let previous = {};
try {
    const data = JSON.parse(fs.readFileSync(timingFile, "utf8"));
    if (data.workers === workers && data.seconds && typeof data.seconds === "object") {
        previous = data.seconds;
    }
} catch {
    // First run or unavailable history: use initial estimates.
}
const estimates = {
    "tests/subtitle-sidebar-tests.mjs": 15.67,
    "tests/highlighter-match-tests.mjs": 11.33,
    "tests/library-flow-tests.mjs": 9.56,
    "tests/image-subtitle-settings-tests.mjs": 9.06,
    "tests/manual-card-update-tests.mjs": 8.78,
    "tests/subtitle-display-settings-tests.mjs": 8.58,
    "tests/player-flow-tests.mjs": 7.72,
    "tests/playback-restore-tests.mjs": 6.86,
    "tests/mining-mode-tests.mjs": 5.92,
    "tests/module-startup-tests.mjs library": 5.15,
};
const timings = {};
function estimate(args) {
    const key = args.join(" ");
    const value = previous[key];
    return Number.isFinite(value) && value > 0 ? value : estimates[key] ?? 2.5;
}

function runTest(args) {
    return new Promise(resolve => {
        const start = performance.now();
        const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
        const output = [];
        child.stdout.on("data", chunk => output.push(chunk));
        child.stderr.on("data", chunk => output.push(chunk));
        child.on("error", error => output.push(Buffer.from(String(error))));
        child.on("close", (code, signal) => {
            const ok = code === 0 && !signal;
            if (ok) timings[args.join(" ")] = (performance.now() - start) / 1000;
            console.log(`\n[${ok ? "PASS" : "FAIL"}] ${args.join(" ")} (${((performance.now() - start) / 1000).toFixed(2)}s)`);
            if (output.length) process.stdout.write(Buffer.concat(output));
            resolve(ok);
        });
    });
}

runBuild(["tools/build-frontend.mjs", "--compile"]);
runBuild(["tools/build-frontend.mjs"]);

const tasks = fs.readdirSync("tests")
    .filter(name => name.endsWith("-tests.mjs") && name !== "module-startup-tests.mjs")
    .sort()
    .map(name => [`tests/${name}`]);
tasks.push(["tests/module-startup-tests.mjs", "player"], ["tests/module-startup-tests.mjs", "library"]);

if (workers > 1) tasks.sort((a, b) => estimate(b) - estimate(a));
let next = 0;
let failed = 0;
const concurrency = Math.min(workers, tasks.length);
console.log(`Running ${tasks.length} frontend tests with ${concurrency} workers`);
await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < tasks.length) {
        const args = tasks[next++];
        if (!await runTest(args)) failed++;
    }
}));
console.log(`\nFrontend: ${tasks.length - failed}/${tasks.length} passed in ${((performance.now() - started) / 1000).toFixed(2)}s`);
if (!failed) {
    try {
        fs.mkdirSync("tmp", { recursive: true });
        fs.writeFileSync(timingFile, JSON.stringify({ workers, seconds: timings }, null, 2));
    } catch (error) {
        console.warn("Could not save frontend test timings:", error.message);
    }
}
process.exitCode = failed ? 1 : 0;
