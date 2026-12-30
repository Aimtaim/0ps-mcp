import { test } from "node:test";
import assert from "node:assert/strict";
import { failedState, resultState } from "../src/live-log.js";

test("Plan checkpoints waiting on approval or a provider are not successes", () => {
  assert.equal(resultState({status:"awaiting_approval"}), "pending");
  assert.equal(resultState({status:"running", action:"need_provider"}), "pending");
  assert.equal(resultState({status:"running"}), "running");
  assert.equal(resultState({status:"provider_disabled"}), "failed");
  assert.equal(resultState({status:"limit_exceeded"}), "failed");
  assert.equal(resultState({status:"completed"}), "ok");
  assert.equal(failedState("RECOVERY_PARTIAL"), "partial");
  assert.equal(resultState({ok:false, code:"RECOVERY_PARTIAL"}), "partial");
});

test("Multi-file reads distinguish denied, failed, partial and empty documents", () => {
  const denied = {error:"FORBIDDEN", get message() { throw Error("Do not inspect file details"); }};
  const empty = {status:"empty"};
  const missingParser = {status:"parser_unavailable"};
  assert.equal(resultState({files:[denied, {error:"PERMISSION_DENIED"}]}), "denied");
  assert.equal(resultState({files:[denied, missingParser]}), "failed");
  assert.equal(resultState({files:[empty, missingParser]}), "partial");
  assert.equal(resultState({files:[empty, {status:"ok"}]}), "ok");
});

test("Search results account for extraction errors even when there are no hits", () => {
  assert.equal(resultState({scanned:0, errors:[]}), "ok");
  assert.equal(resultState({scanned:1, errors:[{status:"error"}]}), "failed");
  assert.equal(resultState({scanned:2, errors:[{status:"error"}]}), "partial");
});

test("Read bundles retain shared failures and check resolved document results", () => {
  const forbidden = {ok:false, error:{code:"FORBIDDEN"}};
  const timeout = {ok:false, error:{code:"TIMEOUT"}};
  const text = {ok:true, result:{status:"ok"}};
  const unsupported = {ok:true, result:{status:"unsupported"}};
  assert.equal(resultState({ok:false, results:[forbidden, forbidden]}), "denied");
  assert.equal(resultState({ok:false, results:[timeout, timeout]}), "timeout");
  assert.equal(resultState({ok:false, results:[timeout, forbidden]}), "failed");
  assert.equal(resultState({ok:true, results:[text, unsupported]}), "partial");
  assert.equal(resultState({ok:true, partial:true, results:[text, timeout]}), "partial");
  assert.equal(resultState({ok:true, results:[text, text]}), "ok");
});
