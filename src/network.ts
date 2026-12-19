import { Agent, setGlobalDispatcher } from "undici";

/**
 * Gives every fetch in the process longer to open a connection (Node's default is 10 s). Found on contract-check
 * attempt 10: about 1 in 15 connections to Sim Hours took ~19 s to open on this network (lost SYNs, resent), and
 * failed with UND_ERR_CONNECT_TIMEOUT though they would have succeeded. Only connecting waits longer; each call
 * keeps its own overall timeout.
 */
export function patientConnections(connectTimeoutMs: number): Agent {
  const agent = new Agent({ connect: { timeout: connectTimeoutMs } });
  setGlobalDispatcher(agent);
  patientConnections.lastConnectTimeoutMs = connectTimeoutMs;
  return agent;
}
patientConnections.lastConnectTimeoutMs = 0;
