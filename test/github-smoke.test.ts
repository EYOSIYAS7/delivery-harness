// Opt-in smoke test of the real GitHub App (issue 05): GITHUB_SMOKE=1 with the GITHUB_APP_* settings.
// Creates eyosiyas-factory/harness-smoke (kept, so the bot's authorship can be checked on GitHub;
// GITHUB_SMOKE_DELETE=1 deletes it afterwards), opens an issue, pushes one commit as the app, closes the issue.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { gitHubAppFromEnv } from "../src/github/github-app.js";

describe.skipIf(process.env.GITHUB_SMOKE !== "1")("the real GitHub App", () => {
  it("creates a repository, opens an issue, pushes a commit as the app and closes the issue", async () => {
    const app = gitHubAppFromEnv(process.env)!;
    const name = "harness-smoke";
    const repo = await app.ensureRepo(name, "Smoke test of the delivery harness's GitHub App");
    const issue = await app.ensureIssue(name, { title: "Smoke test: the harness can push", body: "Opened by the delivery harness's smoke test (issue 05)." });
    const who = await app.identity();

    const dir = mkdtempSync(join(tmpdir(), "gh-smoke-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email } });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "README.md"), `# harness-smoke\n\nWritten by the delivery harness at ${new Date().toISOString()}.\n`);
    git("add", "README.md");
    git("commit", "-q", "-m", `Smoke test commit\n\nRefs #${issue.number}\nRun: smoke\nStage: smoke`);
    const sha = git("rev-parse", "HEAD").trim();
    await app.push(dir, name, ["+main"]);
    await app.closeIssue(name, issue.number, `Done in ${sha}.`);

    console.log(JSON.stringify({ repo: repo.htmlUrl, created: repo.created, issue: issue.url, commit: sha, author: who.name }));
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    if (process.env.GITHUB_SMOKE_DELETE === "1") await app.deleteRepo(name);
  }, 120_000);
});
