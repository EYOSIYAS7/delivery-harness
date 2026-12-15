import { z } from "zod";

/** The `describe` answer (Factory contract v1): the single source for its shape. */
export const describeAnswerSchema = z.object({
  contract_version: z.literal("1"),
  name: z.string(),
  version: z.string(),
  repo_url: z.string(),
  /** Coding harnesses the stages are routed to. */
  harnesses: z.array(z.string()),
  /** Models the harness may use. */
  models: z.array(z.string()),
});

export type DescribeAnswer = z.infer<typeof describeAnswerSchema>;

/** What the harness says about itself; `describe` adds the contract version. */
export type HarnessIdentity = Omit<DescribeAnswer, "contract_version">;

export function describeAnswer(identity: HarnessIdentity): DescribeAnswer {
  return describeAnswerSchema.parse({ contract_version: "1", ...identity });
}
