// A stand-in reference desk that fails one gate stage, for Seam A's failing-gate tests.
// It speaks the desk program's protocol: `check` prints {results} and exits 1 when any failed;
// `serve` prints {ready, port} once listening and answers GET /health.
import { createServer } from "node:http";

const fail = process.argv.find((a) => a.startsWith("--fail="))?.slice("--fail=".length);
const command = process.argv.find((a) => a === "check" || a === "serve");

if (command === "check") {
  const results = [{ name: "E1 rain jacket", passed: true, detail: "as expected" }];
  if (fail === "decisions") results.push({ name: "E9 cook kit", passed: false, detail: "amountCents: wanted 4343, got 4400" });
  process.stdout.write(`${JSON.stringify({ results })}\n`);
  process.exit(results.every((r) => r.passed) ? 0 : 1);
}

if (command === "serve") {
  const server = createServer((req, res) => {
    res.writeHead(fail === "health" ? 503 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: fail === "health" ? "starting" : "ok" }));
  });
  server.listen(0, "127.0.0.1", () => {
    process.stdout.write(`${JSON.stringify({ ready: true, port: server.address().port })}\n`);
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}
