import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgentRef, layerStatus } from "../src/core.ts";
import { decideControl } from "../src/registry.ts";
import { gradeFor, validateTarget } from "../src/checker.ts";
import { buildPassport } from "../src/passport.ts";

test("agent id parsing", () => {
  assert.deepEqual(parseAgentRef("56900"), { kind: "erc8004", chain: 1, id: "56900" });
  assert.deepEqual(parseAgentRef("base:123"), { kind: "erc8004", chain: 8453, id: "123" });
  assert.equal(parseAgentRef("not an id!!").kind, "invalid");
});

test("layer status", () => {
  assert.equal(layerStatus([{ status: "verified" }, { status: "verified" }]), "verified");
  assert.equal(layerStatus([{ status: "verified" }, { status: "failed" }]), "partial");
  assert.equal(layerStatus([{ status: "not_applicable" }]), "not_applicable");
});

test("control decision", () => {
  const base = { chain: 1, id: "1", wallet: "0xabc", found: true, owner: "0xabc" } as any;
  assert.equal(decideControl(base).method, "owner");
  assert.equal(decideControl({ ...base, owner: "0xdef", agentWallet: "0xabc" }).method, "agent_wallet");
  assert.equal(decideControl({ ...base, owner: "0xdef", isController: true }).method, "adapter_controller");
  assert.equal(decideControl({ ...base, owner: "0xdef" }).verified, false);
  assert.equal(decideControl({ ...base, found: false }).verified, false);
});

test("grades and target guard", () => {
  assert.equal(gradeFor(95), "A");
  assert.equal(gradeFor(85), "B");
  assert.equal(gradeFor(75), "C");
  assert.equal(gradeFor(65), "D");
  assert.equal(gradeFor(10), "F");
  assert.ok(validateTarget("https://example.com").url);
  assert.ok(validateTarget("http://127.0.0.1").error);
  assert.ok(validateTarget("http://localhost:8080").error);
  assert.ok(validateTarget("https://example.com:8443").error);
});

test("invalid agent is rejected without network", async () => {
  const r: any = await buildPassport("nope!!");
  assert.equal(r.error, "invalid_agent");
});
