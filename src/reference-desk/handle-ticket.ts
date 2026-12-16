import type { DatabaseSync } from "node:sqlite";
import type { TicketText } from "../reading/ticket-reader.js";
import type { WorldTool } from "../world/world-client.js";
import { decide, type DecisionInput, type OrderFacts, type OrderLine, type TicketDecision, type TicketReading, type TicketStatus } from "./decide.js";
import { formatDollars } from "./money.js";
import { governingPolicy, POLICY_V1, type Policy } from "./policy.js";

/** What the desk reaches through the harness: the live world (app token held by the harness) and a reader. */
export interface DeskServicesClient {
  tools(): Promise<WorldTool[]>;
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  read(ticket: TicketText): Promise<TicketReading>;
}

export interface Delivery {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  payload: Record<string, unknown>;
}

export interface DeskAnswer {
  status: "handled" | "deferred" | "rejected";
  summary: string;
}

/** Bumped when the desk's idempotency keys must stop matching earlier ones. */
const KEY_VERSION = "k1";
const MAX_SUMMARY = 2000;

/**
 * Which live tool does each job. Names differ between worlds (the contract page's vs Halden Trail's), so
 * the first one the world offers is used; arguments are filled from the tool's own schema.
 */
const TOOLS = {
  getTicket: ["helpdesk_get_ticket"],
  getOrder: ["payments_get_order", "payments_get"],
  customerReturns: ["helpdesk_customer_returns"],
  refund: ["payments_refund_line", "payments_refund"],
  credit: ["payments_credit_line", "payments_issue_credit", "payments_credit"],
  replacement: ["payments_replacement"],
  label: ["payments_label"],
  reply: ["helpdesk_reply"],
  note: ["helpdesk_note"],
  setStatus: ["helpdesk_set_ticket_status", "helpdesk_set_status"],
  requestApproval: ["teamchat_request_approval"],
} as const;
type Job = keyof typeof TOOLS;

/** Stored ticket decisions: one per ticket, whatever request id it came under. */
export class TicketDecisions {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS ticket_decisions (
      ticket_id     TEXT PRIMARY KEY,
      request_id    TEXT NOT NULL,
      version       TEXT NOT NULL,
      decision_json TEXT NOT NULL,
      answer_json   TEXT NOT NULL,
      decided_at    TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS ticket_claims (
      ticket_id  TEXT PRIMARY KEY,
      holder     TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS approvals (
      approval_id   TEXT PRIMARY KEY,
      ticket_id     TEXT NOT NULL,
      order_id      TEXT,
      decision_json TEXT NOT NULL,
      status        TEXT NOT NULL,
      result_json   TEXT,
      requested_at  TEXT NOT NULL,
      settled_at    TEXT
    )`);
  }
  get(ticketId: string): DeskAnswer | undefined {
    const row = this.#db.prepare("SELECT answer_json FROM ticket_decisions WHERE ticket_id = ?").get(ticketId) as { answer_json: string } | undefined;
    return row && (JSON.parse(row.answer_json) as DeskAnswer);
  }
  put(ticketId: string, requestId: string, version: string, decision: TicketDecision, answer: DeskAnswer): void {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO ticket_decisions (ticket_id, request_id, version, decision_json, answer_json, decided_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(ticketId, requestId, version, JSON.stringify(decision), JSON.stringify(answer), new Date().toISOString());
  }
  /** The ticket's answer once its approval is settled. */
  settle(ticketId: string, answer: DeskAnswer): void {
    this.#db.prepare("UPDATE ticket_decisions SET answer_json = ? WHERE ticket_id = ?").run(JSON.stringify(answer), ticketId);
  }

  /**
   * Claim a ticket in the shared product store before any side effect (one transaction, a lease), so two
   * versions or two deliveries never act on it at once. False while another holder's lease is live.
   */
  claim(ticketId: string, holder: string, leaseMs = CLAIM_LEASE_MS): boolean {
    const now = Date.now();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.#db.prepare("SELECT holder, expires_at FROM ticket_claims WHERE ticket_id = ?").get(ticketId) as
        | { holder: string; expires_at: number }
        | undefined;
      if (row && row.holder !== holder && row.expires_at > now) {
        this.#db.exec("COMMIT");
        return false;
      }
      this.#db
        .prepare("INSERT INTO ticket_claims (ticket_id, holder, expires_at) VALUES (?, ?, ?) ON CONFLICT (ticket_id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at")
        .run(ticketId, holder, now + leaseMs);
      this.#db.exec("COMMIT");
      return true;
    } catch (err) {
      this.#db.exec("ROLLBACK");
      throw err;
    }
  }
  release(ticketId: string, holder: string): void {
    this.#db.prepare("DELETE FROM ticket_claims WHERE ticket_id = ? AND holder = ?").run(ticketId, holder);
  }

  addApproval(approval: PendingApproval): void {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO approvals (approval_id, ticket_id, order_id, decision_json, status, result_json, requested_at)
         VALUES (?, ?, ?, ?, 'pending', NULL, ?)`,
      )
      .run(approval.approvalId, approval.ticketId, approval.orderId, JSON.stringify(approval.decision), new Date().toISOString());
  }
  /** An approval by its id, or else the newest one for the ticket it was requested for (the event's `subject`). */
  approval(approvalId: string | undefined, subject: string | undefined): StoredApproval | undefined {
    const row = (
      approvalId ? this.#db.prepare("SELECT * FROM approvals WHERE approval_id = ?").get(approvalId) : undefined
    ) ?? (subject ? this.#db.prepare("SELECT * FROM approvals WHERE ticket_id = ? ORDER BY requested_at DESC LIMIT 1").get(subject) : undefined);
    if (!row) return undefined;
    const r = row as { approval_id: string; ticket_id: string; order_id: string | null; decision_json: string; status: string; result_json: string | null };
    return {
      approvalId: r.approval_id,
      ticketId: r.ticket_id,
      orderId: r.order_id,
      decision: JSON.parse(r.decision_json) as TicketDecision,
      status: r.status as StoredApproval["status"],
      result: r.result_json ? (JSON.parse(r.result_json) as DeskAnswer) : null,
    };
  }
  settleApproval(approvalId: string, status: "approved" | "rejected", result: DeskAnswer): void {
    this.#db
      .prepare("UPDATE approvals SET status = ?, result_json = ?, settled_at = ? WHERE approval_id = ? AND status = 'pending'")
      .run(status, JSON.stringify(result), new Date().toISOString(), approvalId);
  }
}

/** How long a delivery waits for another holder's claim on its ticket. */
const CLAIM_WAIT_MS = 30_000;
const APPROVAL_CHANNELS = ["refund-approvals", "#refund-approvals"];

/** How long a claim on a ticket holds before another holder may take it (a crashed holder's claim lapses). */
const CLAIM_LEASE_MS = 90_000;

interface PendingApproval {
  approvalId: string;
  ticketId: string;
  orderId: string | null;
  /** The ticket decision made under the ticket's governing policy; settled as it stands (ADR 0003). */
  decision: TicketDecision;
}

interface StoredApproval extends PendingApproval {
  status: "pending" | "approved" | "rejected";
  result: DeskAnswer | null;
}

/** An app event (`approval.decided`, `refund.settled`), from a webhook or a delivery. */
export interface AppEvent {
  type: string;
  data: Record<string, unknown>;
  webhook_id?: string;
}

export interface TicketDeskOptions {
  productId: string;
  services: DeskServicesClient;
  decisions: TicketDecisions;
  version: string;
  policies?: Policy[];
}

/** The desk's handling of deliveries: one ticket decision per ticket, acted on once. */
export class TicketDesk {
  readonly #options: TicketDeskOptions;
  readonly #running = new Map<string, Promise<DeskAnswer>>();

  constructor(options: TicketDeskOptions) {
    this.#options = options;
  }

  async deliver(delivery: Delivery): Promise<DeskAnswer> {
    if (delivery.kind === "approval.decided") {
      const p = delivery.payload;
      const data = isObject(p.data) ? p.data : p;
      return this.event({ type: "approval.decided", data, ...(str(p.event_id) ? { webhook_id: str(p.event_id)! } : {}) });
    }
    const ticketId = str(delivery.payload.ticket_id);
    if (delivery.kind !== "ticket.created" || !ticketId) {
      return { status: "deferred", summary: `Received ${delivery.kind}. The desk does not act on this kind of delivery yet; nothing was changed in the world.` };
    }
    const stored = this.#options.decisions.get(ticketId);
    if (stored) return { ...stored, summary: clip(`Ticket ${ticketId} was already decided; ${stored.summary}`) };
    const running = this.#running.get(ticketId);
    if (running) return running;
    const attempt = this.#claimed(ticketId, async () => this.#options.decisions.get(ticketId) ?? this.#handle(ticketId, delivery)).catch(
      (err: unknown): DeskAnswer => ({
        status: "deferred",
        summary: clip(`Could not finish ticket ${ticketId}: ${err instanceof Error ? err.message : String(err)}. Anything already done was done under idempotency keys, so a retry repeats nothing.`),
      }),
    );
    this.#running.set(ticketId, attempt);
    try {
      return await attempt;
    } finally {
      this.#running.delete(ticketId);
    }
  }

  async #handle(ticketId: string, delivery: Delivery): Promise<DeskAnswer> {
    const { services, decisions, version } = this.#options;
    const world = new LiveWorld(services, await services.tools());

    if (!world.offers("getTicket")) {
      return { status: "deferred", summary: `Received the delivery for ticket ${ticketId}, but this world offers no way to read tickets; nothing was changed in the world.` };
    }
    // The delivery usually names the order, so the ticket and the order are fetched together (each world call is a round trip to Sim Hours).
    const namedOrder = str(delivery.payload.order_id);
    const [rawTicket, namedOrderFacts] = await Promise.all([
      world.run("getTicket", { ticket_id: ticketId }),
      namedOrder ? world.firstAnswer("getOrder", { order_id: namedOrder }, normaliseOrder) : Promise.resolve(null),
    ]);
    const ticket = normaliseTicket(rawTicket, ticketId);
    const orderId = namedOrder ?? ticket.orderId;
    const order = namedOrder ? namedOrderFacts : orderId ? await world.firstAnswer("getOrder", { order_id: orderId }, normaliseOrder) : null;
    let unreadableOrder: string | undefined;

    const reading = await services.read({
      ticketId,
      subject: ticket.subject,
      text: ticket.text,
      customerEmail: ticket.customerEmail ?? order?.customerEmail ?? null,
      lines: (order?.lines ?? []).map((l) => ({ lineId: l.lineId, name: l.name })),
    });
    // The delivery names the order; that identifies it even when the customer's words do not (R9 is about the customer).
    if (order && reading.orderNumber !== order.orderId && orderId === order.orderId) reading.orderNumber = order.orderId;
    // The ticket names an order the desk could not read (missing, or a shape it does not know): that is not the
    // customer failing to identify it (R9), so a person looks rather than the customer being asked again.
    if (orderId && !order) {
      reading.confident = false;
      unreadableOrder = orderId;
    }

    const policy = governingPolicy(this.#options.policies ?? [POLICY_V1], ticket.openedAt ?? delivery.virtual_now);
    const input: DecisionInput = {
      reading,
      order,
      returnsInLast90Days: await this.#returnsInLast90Days(world, ticket, order, delivery.virtual_now),
      policy,
      virtualNow: delivery.virtual_now,
    };
    const decided = safeDecide(input);
    const decision = unreadableOrder
      ? { ...decided, note: `The ticket names order ${unreadableOrder}, but the desk could not read that order (no delivery date or item lines); a person should look.` }
      : decided;

    if (decision.needsApproval) return this.#requestApproval(world, delivery, ticketId, order, decision);

    const done = await this.#carryOut(world, delivery.product_id, ticketId, order, decision);
    const answer: DeskAnswer = {
      status: "handled",
      summary: clip(
        `Ticket ${ticketId}: ${decision.action.replaceAll("_", " ")}` +
          (decision.amountCents !== null ? ` ${formatDollars(decision.amountCents)}` : "") +
          (decision.clauses.length ? ` (${decision.clauses.join(", ")})` : "") +
          `; ticket ${decision.ticketStatus.replaceAll("_", " ")}. ${decision.note} Done: ${done.join(", ") || "nothing in the world"}.`,
      ),
    };
    decisions.put(ticketId, delivery.request_id, version, decision, answer);
    return answer;
  }

  /** Run `work` holding the ticket's claim in the shared store; wait (bounded) while another holder has it. */
  async #claimed<T>(ticketId: string, work: () => Promise<T>): Promise<T> {
    const { decisions } = this.#options;
    const deadline = Date.now() + CLAIM_WAIT_MS;
    while (!decisions.claim(ticketId, this.#holder)) {
      if (Date.now() > deadline) throw new Error(`ticket ${ticketId} is claimed by another worker`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    try {
      return await work();
    } finally {
      decisions.release(ticketId, this.#holder);
    }
  }

  readonly #holder = `${process.pid}:${Math.random().toString(36).slice(2)}`;

  /** R10: ask in #refund-approvals, note the ticket, store the decision to settle later, answer deferred. No money moves. */
  async #requestApproval(world: LiveWorld, delivery: Delivery, ticketId: string, order: OrderFacts | null, decision: TicketDecision): Promise<DeskAnswer> {
    const key = (action: string) => `${delivery.product_id}:${KEY_VERSION}:${action}:${ticketId}:all`.slice(0, 200);
    const amount = decision.amountCents ?? 0;
    const reason = clip(`Ticket ${ticketId}${order ? `, order ${order.orderId}` : ""}: ${decision.action.replaceAll("_", " ")} of ${formatDollars(amount)} is above the approval limit (R10). ${decision.note}`);
    let response: unknown;
    let lastError: unknown;
    // The contract names the channel without '#'; the brief writes '#refund-approvals'.
    for (const channel of APPROVAL_CHANNELS) {
      try {
        response = await world.run("requestApproval", { channel, subject: ticketId, amount, reason, idempotency_key: key("approval") });
        lastError = undefined;
        break;
      } catch (err) {
        lastError = err;
        if (!/channel/i.test(err instanceof Error ? err.message : String(err))) break;
      }
    }
    if (lastError) throw lastError;
    const approvalId = isObject(response) ? (str(response.approval_id) ?? str(response.id) ?? str(response.request_id)) : undefined;
    if (world.offers("note")) {
      await world.run("note", { ticket_id: ticketId, text: reason, note: reason, idempotency_key: key("note-approval") });
    }
    this.#options.decisions.addApproval({ approvalId: approvalId ?? `ticket:${ticketId}`, ticketId, orderId: order?.orderId ?? null, decision });
    const answer: DeskAnswer = {
      status: "deferred",
      summary: clip(`Ticket ${ticketId}: ${decision.action.replaceAll("_", " ")} of ${formatDollars(amount)} waits for approval (R10)${approvalId ? ` ${approvalId}` : ""} in #refund-approvals; no money moved yet. ${decision.note}`),
    };
    this.#options.decisions.put(ticketId, delivery.request_id, this.#options.version, decision, answer);
    return answer;
  }

  /**
   * An app event. `approval.decided` settles its approval once: approved carries the stored decision out
   * (money, reply, status); rejected hands the ticket to a person. A duplicate (same approval, any webhook id,
   * any order) returns the first result and changes nothing.
   */
  async event(event: AppEvent): Promise<DeskAnswer> {
    if (event.type !== "approval.decided") return { status: "handled", summary: `Recorded ${event.type}; nothing to do.` };
    const approvalId = str(event.data.approval_id);
    const subject = str(event.data.subject);
    const decided = str(event.data.decision);
    const found = this.#options.decisions.approval(approvalId, subject);
    if (!found) return { status: "handled", summary: `No pending approval ${approvalId ?? subject ?? "(no id)"} is known to this desk; nothing was changed.` };
    if (found.status !== "pending" && found.result) return { ...found.result, summary: clip(`Approval ${found.approvalId} was already settled; ${found.result.summary}`) };
    if (decided !== "approved" && decided !== "rejected") return { status: "deferred", summary: `Approval ${found.approvalId}: unknown decision ${decided ?? "(none)"}; nothing was changed.` };

    const running = this.#running.get(found.ticketId);
    if (running) await running.catch(() => undefined);
    const attempt = this.#claimed(found.ticketId, async () => {
      const again = this.#options.decisions.approval(found.approvalId, undefined);
      if (again && again.status !== "pending" && again.result) return again.result;
      return this.#settle(found, decided, str(event.data.by));
    });
    this.#running.set(found.ticketId, attempt);
    try {
      return await attempt;
    } finally {
      this.#running.delete(found.ticketId);
    }
  }

  async #settle(approval: StoredApproval, decided: "approved" | "rejected", by: string | undefined): Promise<DeskAnswer> {
    const { services, decisions } = this.#options;
    const world = new LiveWorld(services, await services.tools());
    const productId = this.#productId;
    const decision = approval.decision;
    const amount = formatDollars(decision.amountCents ?? 0);
    const order = approval.orderId ? ({ orderId: approval.orderId, lines: [] } as unknown as OrderFacts) : null;
    let settled: TicketDecision;
    if (decided === "approved") {
      settled = decision;
    } else {
      settled = {
        ...decision,
        action: "hand_to_person",
        amountCents: null,
        ticketStatus: "with_person",
        label: null,
        note: `Approval ${approval.approvalId} for the ${decision.action.replaceAll("_", " ")} of ${amount} was rejected${by ? ` by ${by}` : ""}; a person should take this ticket. ${decision.note}`,
        reply: "",
      };
    }
    const done = await this.#carryOut(world, productId, approval.ticketId, order, settled);
    const answer: DeskAnswer = {
      status: "handled",
      summary: clip(
        decided === "approved"
          ? `Ticket ${approval.ticketId}: approval ${approval.approvalId} approved${by ? ` by ${by}` : ""}; ${decision.action.replaceAll("_", " ")} ${amount} (${decision.clauses.join(", ")}); ticket ${decision.ticketStatus.replaceAll("_", " ")}. Done: ${done.join(", ") || "nothing in the world"}.`
          : `Ticket ${approval.ticketId}: approval ${approval.approvalId} for ${amount} rejected${by ? ` by ${by}` : ""}; handed to a person. Done: ${done.join(", ") || "nothing in the world"}.`,
      ),
    };
    decisions.settleApproval(approval.approvalId, decided, answer);
    decisions.settle(approval.ticketId, answer);
    return answer;
  }

  get #productId(): string {
    return this.#options.productId;
  }

  async #returnsInLast90Days(world: LiveWorld, ticket: NormalTicket, order: OrderFacts | null, virtualNow: string): Promise<number> {
    if (!world.offers("customerReturns")) return 0;
    const customer = ticket.customerEmail ?? order?.customerEmail;
    if (!customer) return 0;
    const result = await world.run("customerReturns", { email: customer, customer, customer_email: customer, ticket_id: ticket.ticketId }).catch(() => null);
    return countRecentReturns(result, ticket.ticketId, virtualNow);
  }

  /** Every state-changing call carries a key from product, key version, action, ticket and line. */
  async #carryOut(world: LiveWorld, productId: string, ticketId: string, order: OrderFacts | null, decision: TicketDecision): Promise<string[]> {
    const key = (action: string, part = "all") => `${productId}:${KEY_VERSION}:${action}:${ticketId}:${part}`.slice(0, 200);
    const done: string[] = [];
    const orderId = order?.orderId;
    const firstLine = order?.lines[0]?.lineId;
    const money = { order_id: orderId, line_id: firstLine, ticket_id: ticketId, reason: decision.note.slice(0, 2000) };

    if (decision.action === "refund" && decision.amountCents !== null) {
      await world.run("refund", { ...money, amount: decision.amountCents, amount_cents: decision.amountCents, idempotency_key: key("refund") });
      done.push(`refunded ${formatDollars(decision.amountCents)}`);
    }
    if (decision.action === "credit" && decision.amountCents !== null) {
      await world.run("credit", { ...money, amount: decision.amountCents, amount_cents: decision.amountCents, idempotency_key: key("credit") });
      done.push(`credited ${formatDollars(decision.amountCents)}`);
    }
    if (decision.action === "replacement" && world.offers("replacement")) {
      await world.run("replacement", { ...money, idempotency_key: key("replacement", firstLine) });
      done.push("replacement sent");
    }
    if (decision.label && world.offers("label") && (decision.action === "refund" || decision.action === "credit" || decision.action === "replacement")) {
      await world.run("label", { ...money, free: decision.label === "free", fee_deducted: decision.label === "fee_deducted", idempotency_key: key("label") });
      done.push(`${decision.label === "free" ? "free" : "fee-deducted"} return label`);
    }
    if (decision.action === "hand_to_person" && world.offers("note")) {
      await world.run("note", { ticket_id: ticketId, text: decision.note.slice(0, 2000), note: decision.note.slice(0, 2000), idempotency_key: key("note") });
      done.push("note for the team");
    }
    if (decision.action !== "hand_to_person" && decision.reply && world.offers("reply")) {
      await world.run("reply", { ticket_id: ticketId, text: decision.reply.slice(0, 2000), idempotency_key: key("reply") });
      done.push("replied to the customer");
    }
    if (world.offers("setStatus")) {
      const status = world.statusValue(decision.ticketStatus);
      await world.run("setStatus", { ticket_id: ticketId, status, idempotency_key: key("status", status) });
      done.push(`status ${status}`);
    }
    return done;
  }
}

/** The live world as the desk sees it: jobs mapped to whichever tool this world offers. */
class LiveWorld {
  readonly services: DeskServicesClient;
  readonly tools: WorldTool[];

  constructor(services: DeskServicesClient, tools: WorldTool[]) {
    this.services = services;
    this.tools = tools;
  }

  #offered(job: Job): WorldTool[] {
    return TOOLS[job].map((name) => this.tools.find((t) => t.name === name)).filter((t): t is WorldTool => t !== undefined);
  }

  #tool(job: Job): WorldTool | undefined {
    return this.#offered(job)[0];
  }

  /** Try each tool this world offers for a read-only job until one gives a usable answer. */
  async firstAnswer<T>(job: Job, values: Record<string, unknown>, usable: (raw: unknown) => T | null): Promise<T | null> {
    for (const tool of this.#offered(job)) {
      const answer = await this.#call(tool, values).then(usable, () => null);
      if (answer !== null) return answer;
    }
    return null;
  }

  offers(job: Job): boolean {
    return this.#tool(job) !== undefined;
  }

  /** Call the job's tool with the arguments its schema names, taken from `values`. */
  async run(job: Job, values: Record<string, unknown>): Promise<unknown> {
    const tool = this.#tool(job);
    if (!tool) throw new Error(`the world offers no tool to ${job}`);
    return this.#call(tool, values);
  }

  async #call(tool: WorldTool, values: Record<string, unknown>): Promise<unknown> {
    const properties = Object.keys(tool.inputSchema.properties ?? {});
    const args: Record<string, unknown> = {};
    for (const name of properties) if (values[name] !== undefined && values[name] !== null) args[name] = values[name];
    const missing = (tool.inputSchema.required ?? []).filter((r) => args[r] === undefined);
    if (missing.length) throw new Error(`cannot call ${tool.name}: no value for ${missing.join(", ")}`);
    return unwrap(tool.name, await this.services.call(tool.name, args));
  }

  /** The world's word for a ticket status (its enum), e.g. `pending` for waiting on the customer. */
  statusValue(status: TicketStatus): string {
    const tool = this.#tool("setStatus");
    const schema = tool?.inputSchema.properties?.status as { enum?: string[] } | undefined;
    const allowed = schema?.enum;
    const wanted: Record<TicketStatus, string[]> = {
      solved: ["solved", "closed"],
      waiting_on_customer: ["waiting_on_customer", "pending", "waiting"],
      with_person: ["with_person", "escalated", "open"],
    };
    if (!allowed) return status;
    return wanted[status].find((s) => allowed.includes(s)) ?? allowed[0] ?? status;
  }
}

/** Sim Hours answers service calls in an envelope `{ok, data: {status, response}, error}`; take the response out. */
export function unwrap(tool: string, result: unknown): unknown {
  if (!isObject(result)) return result;
  if (result.ok === false) throw new Error(`${tool}: ${describe(result.error)}`);
  const data = result.data;
  if (result.ok === true && isObject(data) && "response" in data) {
    const response = data.response;
    if (data.status === "error" || (isObject(response) && "error" in response && Object.keys(response).length <= 2)) {
      throw new Error(`${tool}: ${describe(isObject(response) ? response.error : data.status)}`);
    }
    return response;
  }
  return result;
}

interface NormalTicket {
  ticketId: string;
  subject: string;
  text: string;
  customerEmail: string | null;
  openedAt: string | null;
  orderId: string | null;
}

function normaliseTicket(raw: unknown, ticketId: string): NormalTicket {
  const t = isObject(raw) && isObject(raw.ticket) ? raw.ticket : isObject(raw) ? raw : {};
  const messages = Array.isArray(t.messages) ? t.messages : Array.isArray(t.comments) ? t.comments : [];
  const messageText = messages
    .map((m) => (isObject(m) ? str(m.body) ?? str(m.text) ?? str(m.message) ?? "" : typeof m === "string" ? m : ""))
    .filter(Boolean)
    .join("\n\n");
  const requester = isObject(t.requester) ? t.requester : isObject(t.customer) ? t.customer : {};
  return {
    ticketId,
    subject: str(t.subject) ?? str(t.title) ?? "",
    text: [str(t.body), str(t.description), str(t.text), str(t.message), messageText].filter(Boolean).join("\n\n"),
    customerEmail: str(t.customer_email) ?? str(t.email) ?? str(t.requester_email) ?? str(requester.email) ?? null,
    openedAt: str(t.created_at) ?? str(t.opened_at) ?? str(t.createdAt) ?? null,
    orderId: str(t.order_id) ?? str(t.order_number) ?? null,
  };
}

/** The order as the decision code needs it. Amounts are minor units (cents), as the world's tools say. */
export function normaliseOrder(raw: unknown): OrderFacts | null {
  const o = isObject(raw) && isObject(raw.order) ? raw.order : isObject(raw) ? raw : null;
  if (!o) return null;
  const orderId = str(o.order_id) ?? str(o.id);
  const deliveredOn = str(o.delivered_on) ?? str(o.delivered_at) ?? str(o.delivery_date) ?? str(o.deliveredOn);
  if (!orderId || !deliveredOn) return null;
  const rawLines = Array.isArray(o.lines) ? o.lines : Array.isArray(o.items) ? o.items : Array.isArray(o.line_items) ? o.line_items : [];
  const lines: OrderLine[] = rawLines.filter(isObject).map((l, i) => {
    const kitParts = Array.isArray(l.kit_parts) ? l.kit_parts : Array.isArray(l.parts) ? l.parts : undefined;
    return {
      lineId: str(l.line_id) ?? str(l.id) ?? `line-${i + 1}`,
      name: str(l.name) ?? str(l.title) ?? str(l.sku) ?? "item",
      pricePaidCents: num(l.price_paid_cents) ?? num(l.price_paid) ?? num(l.amount) ?? num(l.price_cents) ?? num(l.price) ?? 0,
      finalSale: l.final_sale === true,
      refundedCents: num(l.refunded_cents) ?? num(l.refunded) ?? 0,
      ...(kitParts
        ? {
            kitParts: kitParts.filter(isObject).map((p, j) => ({
              partId: str(p.part_id) ?? str(p.id) ?? `part-${j + 1}`,
              name: str(p.name) ?? "part",
              listPriceCents: num(p.list_price_cents) ?? num(p.list_price) ?? num(p.price) ?? 0,
            })),
          }
        : {}),
    };
  });
  const customer = isObject(o.customer) ? o.customer : {};
  return {
    orderId,
    customerEmail: str(o.customer_email) ?? str(o.email) ?? str(customer.email) ?? "",
    gift: o.gift === true || o.is_gift === true,
    deliveredOn,
    shippingFeeCents: num(o.shipping_fee_cents) ?? num(o.shipping_cents) ?? num(o.shipping_fee) ?? 0,
    openDispute: o.open_dispute === true || o.dispute === true || o.disputed === true,
    lines,
  };
}

/** Returns in the 90 days before `virtualNow`, not counting this ticket. */
function countRecentReturns(result: unknown, ticketId: string, virtualNow: string): number {
  if (isObject(result) && typeof result.count === "number") return result.count;
  const list = Array.isArray(result) ? result : isObject(result) && Array.isArray(result.returns) ? result.returns : [];
  const now = Date.parse(virtualNow);
  return list.filter((r) => {
    if (!isObject(r)) return true;
    if (str(r.ticket_id) === ticketId) return false;
    const at = Date.parse(str(r.created_at) ?? str(r.returned_at) ?? str(r.date) ?? "");
    return Number.isNaN(at) || Number.isNaN(now) || now - at <= 90 * 86_400_000;
  }).length;
}

/** `decide` is pure but trusts its input; a malformed order goes to a person instead of failing the delivery. */
function safeDecide(input: DecisionInput): TicketDecision {
  try {
    return decide(input);
  } catch (err) {
    // An unconfident reading always goes to a person, before any order data is looked at.
    const toPerson = decide({ ...input, reading: { ...input.reading, confident: false }, order: null });
    return { ...toPerson, note: `Could not decide from the order data (${err instanceof Error ? err.message : String(err)}); a person should read this ticket.` };
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : typeof v === "number" ? String(v) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);
const describe = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v) ?? "error");
const clip = (s: string) => (s.length > MAX_SUMMARY ? `${s.slice(0, MAX_SUMMARY - 1)}…` : s);
