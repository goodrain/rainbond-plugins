// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_ANALYSIS_ROUNDS,
  MAX_ANALYSIS_ROUNDS_CEILING,
  resolveMaxAnalysisRounds,
} from "../../../src/server/runtime/round-budget-config";

afterEach(() => {
  delete process.env.COPILOT_MAX_ANALYSIS_ROUNDS;
});

describe("resolveMaxAnalysisRounds", () => {
  it("returns the default when the env var is unset", () => {
    delete process.env.COPILOT_MAX_ANALYSIS_ROUNDS;
    expect(resolveMaxAnalysisRounds()).toBe(DEFAULT_MAX_ANALYSIS_ROUNDS);
  });

  it("clamps an oversized override to the hard ceiling", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "99999";
    expect(resolveMaxAnalysisRounds()).toBe(MAX_ANALYSIS_ROUNDS_CEILING);
  });

  it("uses a valid positive integer override", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "80";
    expect(resolveMaxAnalysisRounds()).toBe(80);
  });

  it("falls back to default on a non-numeric value", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "abc";
    expect(resolveMaxAnalysisRounds()).toBe(DEFAULT_MAX_ANALYSIS_ROUNDS);
  });

  it("falls back to default on zero", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "0";
    expect(resolveMaxAnalysisRounds()).toBe(DEFAULT_MAX_ANALYSIS_ROUNDS);
  });

  it("falls back to default on a negative value", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "-5";
    expect(resolveMaxAnalysisRounds()).toBe(DEFAULT_MAX_ANALYSIS_ROUNDS);
  });

  it("falls back to default on a fractional value", () => {
    process.env.COPILOT_MAX_ANALYSIS_ROUNDS = "12.5";
    expect(resolveMaxAnalysisRounds()).toBe(DEFAULT_MAX_ANALYSIS_ROUNDS);
  });

  it("defaults to a value large enough for 45+ tool calls", () => {
    expect(DEFAULT_MAX_ANALYSIS_ROUNDS).toBeGreaterThanOrEqual(45);
  });
});
