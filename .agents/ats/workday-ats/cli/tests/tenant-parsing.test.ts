import { describe, expect, test } from "bun:test";
import { bareTenant, jobsUrl, jobDetailUrl, postingPageUrl } from "../src/helpers";

describe("bareTenant", () => {
  test("strips a numeric .wdN shard suffix", () => {
    expect(bareTenant("acme.wd5")).toBe("acme");
    expect(bareTenant("acme.wd12")).toBe("acme");
  });

  test("falls back to the input unchanged when there's no shard suffix", () => {
    expect(bareTenant("acme")).toBe("acme");
  });
});

describe("URL builders", () => {
  test("jobsUrl uses the full tenant for the host, bare tenant for the path", () => {
    expect(jobsUrl("acme.wd5", "External")).toBe("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs");
  });

  test("jobDetailUrl appends the externalPath to the same base", () => {
    expect(jobDetailUrl("acme.wd5", "External", "/job/Remote/Engineer_R-1")).toBe(
      "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Remote/Engineer_R-1",
    );
  });

  test("postingPageUrl builds the human-facing URL with an en-US locale segment", () => {
    expect(postingPageUrl("acme.wd5", "External", "/job/Remote/Engineer_R-1")).toBe(
      "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R-1",
    );
  });
});
