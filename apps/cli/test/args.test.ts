// Ordinary mistakes get one plain line: a misspelled option is named, errors never print a stack.
import { ManagerError } from "@agentic-analytics/core";
import { ModelError } from "@agentic-analytics/models";
import { describe, expect, it } from "vitest";
import { argsProblem, currencyProblem, errorLine, portProblem } from "../src/args.ts";

const main = {
  subCommands: {
    analyze: {
      args: { objective: { type: "string" }, yes: { type: "boolean" }, "small-model": { type: "boolean" }, out: { type: "string" } },
    },
    jobs: { subCommands: { ls: {}, rm: { args: { job: { type: "positional" } } } } },
  },
} as const;

describe("argsProblem", () => {
  it("names an unknown option and the closest valid one", () => {
    expect(argsProblem(main, ["analyze", "a.csv", "--objectve", "Grow"])).toBe(
      "unknown option --objectve for aa analyze; did you mean --objective?",
    );
    expect(argsProblem(main, ["jobs", "rm", "x", "--force"])).toBe("unknown option --force for aa jobs rm; it takes no options");
  });
  it("accepts known options in any spelling, their values, and --no- for switches", () => {
    for (const ok of [
      ["analyze", "a.csv", "--objective=Grow", "--yes"],
      ["analyze", "--objective", "-5% cost", "--smallModel", "--no-yes"],
      ["analyze", "--", "--odd-file-name"],
      ["jobs", "ls"],
    ])
      expect(argsProblem(main, ok)).toBeUndefined();
  });
  it("refuses a long name after one dash, which would be read as single letters and ignored", () => {
    expect(argsProblem(main, ["analyze", "a.csv", "-yes"])).toBe("unknown option -yes for aa analyze; did you mean --yes?");
    expect(argsProblem(main, ["analyze", "a.csv", "-out", "dir"])).toBe("unknown option -out for aa analyze; did you mean --out?");
    expect(argsProblem(main, ["analyze", "a.csv", "-small-model"])).toBe(
      "unknown option -small-model for aa analyze; did you mean --small-model?",
    );
  });
  it("names an unknown command and the closest one", () => {
    expect(argsProblem(main, ["analyse", "a.csv"])).toBe('unknown command "analyse"; did you mean "analyze"?');
    expect(argsProblem(main, ["jobs"])).toBe("aa jobs needs a command: ls, rm");
    expect(argsProblem(main, [])).toBe("give a command: analyze, jobs (see aa --help)");
  });
});

describe("values", () => {
  it("currency is three letters, as the API requires", () => {
    expect(currencyProblem("usd")).toBeUndefined();
    expect(currencyProblem(undefined)).toBeUndefined();
    expect(currencyProblem("dollars")).toBe('--currency must be a three-letter code such as USD, not "dollars"');
  });
  it("port is a number in range", () => {
    expect(portProblem("8080")).toBeUndefined();
    expect(portProblem("abc")).toBe('the port must be a number from 0 to 65535, not "abc"');
  });
});

describe("errorLine", () => {
  it("is one plain line for the usual mistakes", () => {
    const missing = Object.assign(new Error("ENOENT: no such file or directory, stat 'nope.csv'"), { code: "ENOENT", path: "nope.csv" });
    expect(errorLine(missing)).toBe("no such file or folder: nope.csv");
    expect(errorLine(new ManagerError("NOT_FOUND", "no job x"))).toBe("no job x (list jobs with `aa jobs ls`)");
    expect(errorLine(new ModelError("PROVIDER", "connect ECONNREFUSED"))).toBe(
      "the model did not answer (connect ECONNREFUSED). Run `aa doctor` to check your setup.",
    );
    expect(errorLine(new Error("first\n    at second"))).toBe("first");
  });
});
