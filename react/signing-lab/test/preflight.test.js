import test from "node:test";
import assert from "node:assert/strict";
import { preflight } from "../src/preflight.js";
import * as evm from "../src/evm.js";
import * as tron from "../src/tron.js";
import * as sol from "../src/sol.js";
import * as sui from "../src/sui.js";
const ok = { valid: true, address: true, parameters: true, diffs: [] };
const feeDiff = [
  { field: "gasPrice", actual: "110000000" },
  { field: "gasLimit", actual: "23100" },
];
const params = [
  {
    from: "0x123",
    nonce: "0x20b",
    value: "0x1",
    gas: "0x5208",
    gasPrice: "0x5f5e100",
    data: "0x",
  },
];
const mock = {
  eth_chainId: "0x61",
  eth_getTransactionCount: "0x20b",
  eth_getBalance: "0x10000000000000",
  eth_gasPrice: "0x5f5e100",
  eth_getBlockByNumber: { gasLimit: "0x1000000" },
  eth_estimateGas: "0x5208",
  eth_call: "0x",
};
test("Reject unsafe changes before any RPC and fail closed on network errors", async () => {
  let calls = 0;
  const chain = {
    name: "BSC",
    load: async () => {
      calls++;
      throw Error("offline");
    },
  };
  for (const change of [
    { address: false },
    { valid: false },
    { parameters: false, diffs: [{ field: "to" }] },
    { parameters: false, diffs: [...feeDiff, { field: "value" }] },
  ]) {
    assert.equal(
      (await preflight(chain, params, { ...ok, ...change })).status,
      "blocked",
    );
  }
  assert.equal(
    (await preflight(chain, params, { ...ok, address: null })).status,
    "unknown",
  );
  assert.equal(calls, 0);
  assert.equal(
    (
      await preflight(chain, params, {
        ...ok,
        parameters: false,
        diffs: feeDiff,
      })
    ).status,
    "unknown",
  );
  assert.equal(calls, 1);
});
test("BSC uses returned gas and only read methods", async () => {
  const calls = [];
  const result = await evm.preflight(params, feeDiff, null, (method, args) => {
    calls.push(method);
    if (method === "eth_call") {
      assert.equal(BigInt(args[0].gas), 23100n);
      assert.equal(BigInt(args[0].gasPrice), 110000000n);
    }
    return mock[method];
  });
  assert.equal(result.status, "ready");
  assert.deepEqual([...new Set(calls)], Object.keys(mock));
  for (const override of [
    { eth_getBalance: "0x1" },
    { eth_getTransactionCount: "0x20c" },
    { eth_estimateGas: "0x6000" },
  ]) {
    assert.equal(
      (
        await evm.preflight(
          params,
          feeDiff,
          null,
          (m) => ({ ...mock, ...override })[m],
        )
      ).status,
      "blocked",
    );
  }
  assert.equal(
    (
      await evm.preflight(
        [{ ...params[0], data: "0xa9059cbb" }],
        [],
        null,
        (m) => (m === "eth_call" ? "0x" + "0".repeat(64) : mock[m]),
      )
    ).status,
    "blocked",
  );
});
test("Solana never replaces a stale blockhash", async () => {
  for (const err of [null, "BlockhashNotFound"]) {
    const result = await sol.preflight(
      { transaction: "unsigned" },
      [],
      null,
      (m, [tx, options]) => {
        assert.equal(m, "simulateTransaction");
        assert.equal(tx, "unsigned");
        assert.equal(options.replaceRecentBlockhash, false);
        assert.equal(options.sigVerify, false);
        return { value: { err } };
      },
    );
    assert.equal(result.status, err ? "blocked" : "ready");
  }
});
test("Sui uses real gas and simulation checks", async () => {
  for (const mocked of [true, false]) {
    const result = await sui.preflight({ transaction: "AQ==" }, [], null, {
      core: {
        simulateTransaction: async (opts) => {
          assert.equal(opts.checksEnabled, true);
          return {
            gasPaymentMocked: mocked,
            Transaction: { status: { success: true } },
          };
        },
      },
    });
    assert.equal(result.status, mocked ? "unknown" : "ready");
  }
});
test("TRON checks expiration, reference block and spendable balance", async () => {
  const raw = {
    expiration: Date.now() - 1,
    ref_block_bytes: "0001",
    ref_block_hash: "ab".repeat(8),
    contract: [
      { type: "TransferContract", parameter: { value: { amount: 42 } } },
    ],
  };
  const req = { transaction: { raw_data: raw, raw_data_hex: "aa" } };
  assert.equal((await tron.preflight(req)).status, "blocked");
  raw.expiration = Date.now() + 30000;
  const responses = {
    getnowblock: {
      block_header: { raw_data: { number: 2, timestamp: Date.now() } },
    },
    getblockbynum: { blockID: "0".repeat(16) + raw.ref_block_hash },
    getaccount: { address: "owner", balance: 42 },
    getaccountresource: { freeNetLimit: 1000 },
    getchainparameters: {},
  };
  const run = () => tron.preflight(req, [], null, (m) => responses[m]);
  assert.equal((await run()).status, "ready");
  responses.getaccount.balance = 1;
  assert.equal((await run()).status, "blocked");
});
