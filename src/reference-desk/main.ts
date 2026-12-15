// The reference desk program (ADR 0001). INTERIM SCAFFOLDING: a hand-written Halden Trail refund
// app inside the harness repository, not a harness-built product. The harness runs it as one
// child process per version:
//
//   main.js check                                              run the decision tests; exit 1 if any fail
//   main.js serve --product <id> --version <v> --store <path>  serve on a free localhost port
//
// `serve` prints one JSON line {"ready":true,"port":N} once listening, answers GET /health, and
// exits when the harness closes its stdin (so a crashed harness leaves no desk behind) or on SIGTERM.
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { checkDecisions } from "./decision-examples.js";
import { openProductStore } from "./product-store.js";

const SCAFFOLDING = "Interim reference desk: hand-written scaffolding in the harness repository, not a harness-built product.";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { product: { type: "string" }, version: { type: "string" }, store: { type: "string" } },
});

if (positionals[0] === "check") {
  const results = checkDecisions();
  process.stdout.write(`${JSON.stringify({ results })}\n`);
  process.exitCode = results.every((r) => r.passed) ? 0 : 1;
} else if (positionals[0] === "serve") {
  const { product, version, store } = values;
  if (!product || !version || !store) {
    process.stderr.write("serve needs --product, --version and --store\n");
    process.exit(2);
  }
  const db = openProductStore(store, version);

  const server = createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", product_id: product, version, product_store: store, scaffolding: SCAFFOLDING }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const stop = () => {
    server.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.stdin.on("end", stop);
  process.stdin.resume();

  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    process.stdout.write(`${JSON.stringify({ ready: true, port })}\n`);
  });
} else {
  process.stderr.write("usage: main.js check | serve --product <id> --version <v> --store <path>\n");
  process.exit(2);
}
