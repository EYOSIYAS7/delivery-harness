import { z } from "zod";
import { errorMessage } from "../errors.js";
import type { TicketReading } from "../reference-desk/decide.js";

/** What a reader is given: the customer's words, and the order's lines so it can say which are meant. */
export interface TicketText {
  ticketId: string;
  subject: string;
  text: string;
  customerEmail: string | null;
  /** The order's lines (id and name, and a kit's parts), when the order is known. */
  lines: Array<{ lineId: string; name: string; kitParts?: Array<{ partId: string; name: string }> }>;
}

/** Turns a ticket's words into facts (ADR 0004). Never decides, never computes an amount. */
export interface TicketReader {
  readonly name: string;
  read(ticket: TicketText): Promise<TicketReading>;
}

const has = (text: string, pattern: RegExp) => pattern.test(text);

/**
 * The keyword reader: free, offline and predictable. It reads only what plain words make clear; when
 * the wanted outcome or the item's condition is unclear it says so, and the decision code then asks a
 * person or the customer rather than guess.
 */
export const keywordReader: TicketReader = {
  name: "keyword",
  async read(ticket) {
    const text = `${ticket.subject}\n${ticket.text}`.toLowerCase();

    const injuryOrSafety = has(text, /injur|\bhurt\b|\bburn(ed|t)?\b|cut (myself|my)|bleed|hospital|unsafe|danger|caught fire|\bsmok(e|ing)\b|allergic/);
    const legalThreat = has(text, /lawyer|attorney|\bsue\b|suing|legal action|\bcourt\b|small claims|solicitor/);
    const damagedOnArrival = has(
      text,
      /(arrived|came|showed up|delivered|received it|opened the box)[^.!?\n]{0,60}(damaged|broken|torn|crushed|cracked|ripped|dented|smashed)|damaged in (shipping|transit|the post)/,
    );
    const defect =
      !damagedOnArrival &&
      has(text, /defect|faulty|\bbroke\b|broken|stopped working|seam (split|came apart|failed)|\bleak|zip(per)? (broke|failed|split)|fell apart|came apart|\btorn\b|\brip(ped)?\b|delaminat|sole (came off|peel|separat)/);
    const wrongItem = has(text, /wrong (item|size|colou?r|product|one|model)|not what i ordered|sent (me )?the wrong|instead of (the|my|what)/);

    let condition: TicketReading["condition"] = "unknown";
    if (has(text, /unused|unworn|un-worn|unopened|unwashed|never (been )?(used|worn|opened|taken out)|tags (are )?(still )?(on|attached)|unopened|still (in|sealed)|original packaging|brand new|not (even )?(used|worn)/)) {
      condition = "unused";
    } else if (has(text, /\b(used|worn|wore|wearing)\b|after (a|one|two|three|a few|several) (hikes?|trips?|uses?|weeks?|walks?)/)) {
      condition = "used";
    }

    let wantedOutcome: TicketReading["wantedOutcome"] = "unclear";
    if (has(text, /refund|money back|reimburs|pay me back|return (it|them) for (a|my) (refund|money)/)) wantedOutcome = "refund";
    else if (has(text, /store credit|\bcredit\b|gift card/)) wantedOutcome = "credit";
    else if (has(text, /exchange|swap|different size|another size|bigger size|smaller size/)) wantedOutcome = "exchange";
    else if (has(text, /replace|replacement|send (me )?(a )?new one|send another/)) wantedOutcome = "replacement";
    else if (has(text, /\breturn\b/)) wantedOutcome = "refund";

    const missingParts = has(text, /missing (the |a |its |some )?|without (the|its)|lost (the|its)|didn'?t include/);
    const items: TicketReading["items"] = [];
    if (ticket.lines.length > 1) {
      for (const line of ticket.lines) {
        const words = line.name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3);
        if (words.length > 0 && words.some((w) => text.includes(w))) items.push({ lineId: line.lineId, ...(missingParts ? { missingParts } : {}) });
      }
    } else if (missingParts && ticket.lines[0]) {
      items.push({ lineId: ticket.lines[0].lineId, missingParts });
    }

    const orderNumber = /\b([a-z]{2,4}-\d{2,})\b/i.exec(`${ticket.subject}\n${ticket.text}`)?.[1]?.toUpperCase() ?? null;
    const email = /[\w.+-]+@[\w-]+\.[\w.-]+/.exec(ticket.text)?.[0] ?? ticket.customerEmail;
    const clearAboutWhatHappened = defect || damagedOnArrival || wrongItem;

    return {
      confident: wantedOutcome !== "unclear" || clearAboutWhatHappened,
      wantedOutcome,
      items,
      condition,
      defect,
      damagedOnArrival,
      wrongItem,
      injuryOrSafety,
      legalThreat,
      orderNumber,
      email,
    };
  },
};

/** The reading a model must give: the same facts as `TicketReading`, in snake case. */
const modelReadingSchema = z.object({
  confident: z.boolean(),
  wanted_outcome: z.enum(["refund", "credit", "exchange", "replacement", "unclear"]),
  items: z.array(z.object({ line_id: z.string(), kit_part_id: z.string().nullable().optional(), missing_parts: z.boolean().optional() })),
  condition: z.enum(["unused", "used", "unknown"]),
  defect: z.boolean(),
  damaged_on_arrival: z.boolean(),
  wrong_item: z.boolean(),
  injury_or_safety: z.boolean(),
  legal_threat: z.boolean(),
  order_number: z.string().nullable(),
  email: z.string().nullable(),
});

const SYSTEM_PROMPT = `You read one customer ticket for an outdoor-gear shop's returns desk and report facts only.
Never decide what the shop should do and never compute money. Reply with one JSON object and nothing else:
{"confident": boolean, "wanted_outcome": "refund"|"credit"|"exchange"|"replacement"|"unclear",
 "items": [{"line_id": string, "kit_part_id": string|null, "missing_parts": boolean}],
 "condition": "unused"|"used"|"unknown", "defect": boolean, "damaged_on_arrival": boolean, "wrong_item": boolean,
 "injury_or_safety": boolean, "legal_threat": boolean, "order_number": string|null, "email": string|null}
Rules: "items" names only line_ids from the order lines given, and is empty when the order has one line or the customer
does not say which, unless the customer returns one part of a kit; "kit_part_id" is one of the kit part ids listed for
that line when the customer returns only that part, else null; "condition" is "unused" only when the customer says the item is unused or unworn; "defect" means it
failed in use, "damaged_on_arrival" means it arrived damaged; "wrong_item" means the shop sent a different item from the
one ordered (a size or fit the customer chose that does not suit is not a wrong item); "injury_or_safety" is true for any injury, burn, fire or
safety risk; "legal_threat" for lawyers, suing or court; "confident" is false when the ticket is ambiguous, mixes
requests, or you are unsure of any fact above. Copy order numbers and emails exactly as written, else null.`;

export interface ModelReaderOptions {
  apiKey: string;
  /** OpenAI-compatible chat completions base URL. */
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  /** Let the model think before answering. Off by default: with it, NVIDIA's free models take 10–30 s, without it under 1 s. */
  thinking?: boolean;
  fetch?: typeof fetch;
}

/**
 * A model reader over an OpenAI-compatible chat API (NVIDIA's API catalogue by default, Nemotron Super with thinking off).
 * Its answer must match the reading schema and may only name the order's own lines, or the read fails.
 */
export function modelReader(options: ModelReaderOptions): TicketReader {
  const baseUrl = (options.baseUrl ?? "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");
  const model = options.model ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const doFetch = options.fetch ?? fetch;
  return {
    name: model,
    async read(ticket) {
      const lines =
        ticket.lines
          .map((l) => `- ${l.lineId}: ${l.name}${l.kitParts?.length ? ` (kit parts: ${l.kitParts.map((p) => `${p.partId} = ${p.name}`).join(", ")})` : ""}`)
          .join("\n") || "(order not known)";
      const response = await doFetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 1200,
          chat_template_kwargs: { enable_thinking: options.thinking ?? false },
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              content: `Order lines:\n${lines}\n\nCustomer email on file: ${ticket.customerEmail ?? "unknown"}\n\nTicket subject: ${ticket.subject}\n\nTicket text:\n${ticket.text}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 12_000),
      });
      if (!response.ok) throw new Error(`the model answered HTTP ${response.status}`);
      const body = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> };
      const content = body.choices?.[0]?.message?.content ?? "";
      const json = /\{[\s\S]*\}/.exec(content)?.[0];
      if (!json) throw new Error("the model gave no JSON reading");
      const parsed = modelReadingSchema.safeParse(JSON.parse(json));
      if (!parsed.success) throw new Error(`the model's reading does not match the schema: ${parsed.error.message.slice(0, 200)}`);
      const r = parsed.data;
      const known = new Set(ticket.lines.map((l) => l.lineId));
      if (r.items.some((i) => !known.has(i.line_id))) throw new Error("the model named an order line that does not exist");
      return {
        confident: r.confident,
        wantedOutcome: r.wanted_outcome,
        items: r.items.map((i) => ({
          lineId: i.line_id,
          ...(i.kit_part_id ? { kitPartId: i.kit_part_id } : {}),
          ...(i.missing_parts ? { missingParts: true } : {}),
        })),
        condition: r.condition,
        defect: r.defect,
        damagedOnArrival: r.damaged_on_arrival,
        wrongItem: r.wrong_item,
        injuryOrSafety: r.injury_or_safety,
        legalThreat: r.legal_threat,
        orderNumber: r.order_number,
        email: r.email,
      };
    },
  };
}

/**
 * Try readers in order; the first that answers wins. A reader that fails (rate limit, timeout, bad JSON)
 * is logged and the next is tried. The last reader should be one that cannot fail, the keyword reader.
 */
export function readerChain(readers: TicketReader[], log: (line: string) => void): TicketReader {
  return {
    name: readers.map((r) => r.name).join(" → "),
    async read(ticket) {
      let lastError: unknown;
      for (const reader of readers) {
        const started = Date.now();
        try {
          const reading = await reader.read(ticket);
          log(`reader ${reader.name}: read ticket ${ticket.ticketId} in ${Date.now() - started} ms`);
          return reading;
        } catch (err) {
          lastError = err;
          log(`reader ${reader.name}: could not read ticket ${ticket.ticketId} after ${Date.now() - started} ms (${errorMessage(err)}); trying the next reader`);
        }
      }
      throw new Error(`no reader could read ticket ${ticket.ticketId}: ${errorMessage(lastError)}`);
    },
  };
}
