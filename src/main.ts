import { frontDoorOptionsFromEnv } from "./config.js";
import { startFrontDoor } from "./front-door.js";
import { patientConnections } from "./network.js";

patientConnections(Number(process.env.HARNESS_CONNECT_TIMEOUT_MS ?? 30_000));

const options = frontDoorOptionsFromEnv(process.env);
if (!options.identity.repo_url) console.warn("warning: HARNESS_REPO_URL is not set; describe will report an empty repo_url");

const frontDoor = await startFrontDoor(options);
console.log(`front door listening at ${frontDoor.url}`);
if (options.relay) console.log(`relay transport: taking Sim Hours' calls from ${options.relay.url}`);

const shutdown = async () => {
  await frontDoor.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
