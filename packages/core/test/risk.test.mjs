import { test } from "node:test";
import assert from "node:assert/strict";
import { assessToken } from "../src/risk.mjs";
import { FIXTURES } from "../fixtures/tokens.mjs";

test("healthy fixture scores clean with no flags", () => {
  const r = assessToken(FIXTURES.healthy);
  assert.equal(r.verdict, "looks-clean");
  assert.equal(r.flags.length, 0);
  assert.ok(r.score >= 80);
});

test("risky fixture is flagged avoid/high-risk with evidence on every flag", () => {
  const r = assessToken(FIXTURES.risky);
  assert.ok(["high-risk", "avoid"].includes(r.verdict), r.verdict);
  const rules = r.flags.map((f) => f.rule);
  assert.ok(rules.includes("mint-authority-live"));
  assert.ok(rules.includes("holder-concentration"));
  assert.ok(rules.includes("thin-liquidity"));
  for (const f of r.flags) {
    assert.ok(f.source, "flag must cite its endpoint");
    assert.ok("value" in f && "threshold" in f);
  }
});

test("caution fixture lands in caution band", () => {
  const r = assessToken(FIXTURES.caution);
  assert.equal(r.verdict, "caution");
});
