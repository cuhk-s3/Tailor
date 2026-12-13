// The evaluator launches this timer inside the sandbox. Its stdout is reserved for elapsed time.
import {spawn} from "node:child_process";
const [program, ...args] = process.argv.slice(2);
const start = process.hrtime.bigint();
const child = spawn(program, args, {stdio: ["ignore", 2, 2]});
child.on("error", error => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("close", code => {
  if (code === 0)
    console.log(Number(process.hrtime.bigint() - start) / 1e9);
  else
    process.exitCode = code ?? 1;
});
