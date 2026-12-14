#!/usr/bin/env node
import { spawnSync } from "node:child_process";

function run(name, command, args) {
  console.log(`\n== ${name}`);
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`FAIL: ${name}`);
    process.exitCode = 1;
  }
}

const python = process.platform === "win32" ? "python" : "python3";
run("lint", process.execPath, ["tools/lint.mjs"]);
run("app tests", process.execPath, ["--test"]);
run("Python syntax", python, ["-m", "compileall", "-q", "server", "tests/py", "tools"]);
run("Python tests", python, ["-m", "unittest", "discover", "-s", "tests/py", "-t", "."]);
