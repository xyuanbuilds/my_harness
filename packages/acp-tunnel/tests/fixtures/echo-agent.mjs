// Stand-in ACP agent: echoes each stdin line back wrapped as {"echo": <line>}; prints cwd on "cwd".
import { createInterface } from "node:readline";
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line === '"cwd"') process.stdout.write(JSON.stringify({ cwd: process.cwd() }) + "\n");
  else if (line === '"exit"') process.exit(3);
  else process.stdout.write(JSON.stringify({ echo: JSON.parse(line) }) + "\n");
});
process.stderr.write("echo-agent ready\n");
