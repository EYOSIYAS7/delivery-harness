// "fetch failed" alone hid why the relay's polls and a GitHub call failed (contract-check attempt 9): the cause is named.
import { describe, expect, it } from "vitest";
import { errorMessage } from "../src/errors.js";

describe("errorMessage", () => {
  it("names the cause of a failed fetch: its code and message", () => {
    const err = new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    expect(errorMessage(err)).toBe("fetch failed (UND_ERR_SOCKET: other side closed)");
  });

  it("is the bare message when there is no cause, and the text of anything not an Error", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain")).toBe("plain");
  });
});
