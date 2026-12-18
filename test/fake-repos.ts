// A stand-in for the GitHub App in tests: product repositories are bare git repositories in a temp folder,
// issues live in memory. Real git does the commits and pushes, so authorship and messages are really checked.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ProductRepos } from "../src/build/implement-stage.js";

export const BOT = { name: "test-app[bot]", email: "1+test-app[bot]@users.noreply.github.com" };

export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  comments: string[];
}

export class LocalRepos implements ProductRepos {
  readonly issues = new Map<string, FakeIssue[]>();
  readonly pushes: Array<{ repo: string; refs: string[] }> = [];

  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true });
  }

  repoUrl(name: string): string {
    return `https://github.example.test/test-org/${name}`;
  }

  path(name: string): string {
    return join(this.root, `${name}.git`);
  }

  async ensureRepo(name: string) {
    const created = !existsSync(this.path(name));
    if (created) execFileSync("git", ["init", "-q", "--bare", this.path(name)]);
    return { fullName: `test-org/${name}`, htmlUrl: this.repoUrl(name), created };
  }

  async ensureIssue(repo: string, issue: { title: string; body: string }) {
    const list = this.issues.get(repo) ?? [];
    this.issues.set(repo, list);
    const found = list.find((i) => i.title === issue.title);
    if (found) return { number: found.number, url: `${this.repoUrl(repo)}/issues/${found.number}`, created: false };
    const made: FakeIssue = { number: list.length + 1, title: issue.title, body: issue.body, state: "open", comments: [] };
    list.push(made);
    return { number: made.number, url: `${this.repoUrl(repo)}/issues/${made.number}`, created: true };
  }

  async closeIssue(repo: string, number: number, comment: string) {
    const issue = this.issues.get(repo)?.find((i) => i.number === number);
    if (!issue) throw new Error(`no issue #${number}`);
    issue.comments.push(comment);
    issue.state = "closed";
  }

  async identity() {
    return BOT;
  }

  async push(cwd: string, repo: string, refs: string[]) {
    this.pushes.push({ repo, refs });
    execFileSync("git", ["push", "-q", this.path(repo), ...refs], { cwd });
  }

  /** `git log` of a branch in the bare repository: sha, author, committer and message of each commit, newest first. */
  log(repo: string, branch: string): Array<{ sha: string; author: string; committer: string; message: string }> {
    const out = execFileSync("git", ["log", branch, "--format=%H%x1f%an <%ae>%x1f%cn <%ce>%x1f%B%x1e"], { cwd: this.path(repo), encoding: "utf8" });
    return out.split("\x1e").map((e) => e.trim()).filter(Boolean).map((e) => {
      const [sha, author, committer, message] = e.split("\x1f");
      return { sha: sha!, author: author!, committer: committer!, message: message!.trim() };
    });
  }

  files(repo: string, ref: string): string[] {
    return execFileSync("git", ["ls-tree", "-r", "--name-only", ref], { cwd: this.path(repo), encoding: "utf8" }).split("\n").filter(Boolean);
  }

  show(repo: string, ref: string, file: string): string {
    return execFileSync("git", ["show", `${ref}:${file}`], { cwd: this.path(repo), encoding: "utf8" });
  }

  branches(repo: string): string[] {
    return execFileSync("git", ["branch", "--format=%(refname:short)"], { cwd: this.path(repo), encoding: "utf8" }).split("\n").filter(Boolean);
  }
}
