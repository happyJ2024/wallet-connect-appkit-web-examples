import test from "node:test";
import assert from "node:assert/strict";
import { Wallet } from "ethers";
import { Keypair, Transaction as SolTx } from "@solana/web3.js";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction as SuiTx } from "@mysten/sui/transactions";
import { TronWeb, Trx, utils } from "tronweb";
import { networks, payments, Transaction, Psbt, crypto } from "bitcoinjs-lib";
import { Signer, BitcoinMessage } from "bip322-js";
import * as ecc from "@bitcoinerlab/secp256k1";
import { randomBytes } from "node:crypto";
import wif from "wif";
import { chains, sign, amount } from "../src/chains.js";
import * as btc from "../src/btc.js";
import * as evm from "../src/evm.js";
import * as sol from "../src/sol.js";
import * as sui from "../src/sui.js";
import * as tron from "../src/tron.js";

const text = "helloworld";
async function verify(op, r, other) {
  assert.equal(await op.verify(r), true);
  if (op.params.transaction || op.params.psbt || op.params[0]?.gas) {
    const out = await other.analyze(r);
    assert.equal(out.valid, true, JSON.stringify(out));
    if (out.expected === (await op.analyze(r)).expected) {
      assert.equal(out.address, true);
      assert.equal(out.parameters, false);
      assert(out.diffs.length);
    } else {
      assert.equal(out.address, false);
      assert.equal(out.parameters, true);
    }
  }
  assert.notEqual(
    await Promise.resolve()
      .then(() => other.verify(r))
      .catch(() => false),
    true,
  );
}
test("BSC · message, native and BEP-20", async () => {
  const k = Wallet.createRandom(),
    from = k.address,
    to = Wallet.createRandom().address;
  await verify(
    evm.message(from, text),
    await k.signMessage(text),
    evm.message(from, text + "!"),
  );
  const rpc = {
    getNetwork: () => ({ chainId: 97n }),
    getTransactionCount: () => 1,
    send: () => "0x12",
    estimateGas: () => 60000n,
  };
  for (const token of ["", presets.BSC.contractAddress]) {
    const op = await evm.transaction(from, { to, value: 1n, token }, rpc);
    const { gas, ...args } = op.params[0];
    assert.equal(args.type, "0x1");
    assert.deepEqual(args.accessList, []);
    const signed = await k.signTransaction({ ...args, gasLimit: gas });
    assert(signed.startsWith("0x01"));
    assert.match(evm.transactionSignature(signed), /^0x[0-9a-f]{130}$/);
    await verify(
      op,
      signed,
      await evm.transaction(from, { to, value: 2n, token }, rpc),
    );
  }
});
test("Solana · message and transaction", async () => {
  const k = Keypair.generate(),
    from = k.publicKey.toBase58(),
    to = Keypair.generate().publicKey.toBase58();
  await verify(
    sol.message(from, text),
    {
      signature: bs58.encode(
        nacl.sign.detached(Buffer.from(text), k.secretKey),
      ),
    },
    sol.message(to, text),
  );
  const rpc = { getLatestBlockhash: () => ({ blockhash: to }) };
  const op = await sol.transaction(from, { to, value: 1n }, rpc);
  const tx = SolTx.from(Buffer.from(op.params.transaction, "base64"));
  tx.sign(k);
  assert.equal(
    sol.transactionSignature({
      transaction: tx.serialize().toString("base64"),
    }),
    bs58.encode(tx.signature),
  );
  await verify(
    op,
    { transaction: tx.serialize().toString("base64") },
    await sol.transaction(from, { to, value: 2n }, rpc),
  );
});
test("Sui · message and BCS transaction", async () => {
  const k = new Ed25519Keypair(),
    from = k.toSuiAddress();
  await verify(
    sui.message(from, text),
    await k.signPersonalMessage(Buffer.from(text)),
    sui.message(from, "bad"),
  );
  const tx = new SuiTx();
  tx.setSender(from);
  tx.setGasPrice(1000);
  tx.setGasBudget(1000000);
  tx.setGasPayment([
    { objectId: from, version: "1", digest: bs58.encode(randomBytes(32)) },
  ]);
  tx.transferObjects([tx.splitCoins(tx.gas, [1])[0]], from);
  const bytes = await tx.build();
  await verify(
    sui.intent(from, bytes, "transaction"),
    await k.signTransaction(bytes),
    sui.intent(new Ed25519Keypair().toSuiAddress(), bytes, "transaction"),
  );
});
test("TRON · message and signed transfer", async () => {
  const { privateKey, address } = await TronWeb.createAccount(),
    from = address.base58;
  const to = (await TronWeb.createAccount()).address;
  await verify(
    tron.message(from, text),
    Trx.signMessageV2(text, privateKey),
    tron.message(from, "bad"),
  );
  const builder = {
    sendTrx: (_, amount) => {
      const tx = {
        raw_data: {
          contract: [
            {
              type: "TransferContract",
              parameter: {
                type_url: "type.googleapis.com/protocol.TransferContract",
                value: {
                  owner_address: address.hex,
                  to_address: to.hex,
                  amount,
                },
              },
            },
          ],
          timestamp: 1700000000000,
          expiration: 1700000060000,
          ref_block_bytes: "1234",
          ref_block_hash: "1234567812345678",
        },
      };
      const pb = utils.transaction.txJsonToPb(tx);
      return {
        ...tx,
        txID: utils.transaction.txPbToTxID(pb).slice(2),
        raw_data_hex: utils.transaction.txPbToRawDataHex(pb),
      };
    },
  };
  const op = await tron.transaction(
    from,
    { to: to.base58, value: 1n },
    builder,
  );
  const signed = utils.crypto.signTransaction(
    privateKey,
    structuredClone(op.params.transaction.transaction),
  );
  await verify(
    op,
    signed,
    await tron.transaction(from, { to: to.base58, value: 2n }, builder),
  );
});
for (const tap of [false, true])
  test(
    tap ? "Taproot · Schnorr PSBT only" : "SegWit · ECDSA messages and PSBT",
    async () => {
      const key = randomBytes(32),
        pubkey = Buffer.from(ecc.pointFromScalar(key)),
        network = networks.testnet;
      const internalPubkey = pubkey.subarray(1);
      const { address: from, output } = tap
        ? payments.p2tr({ internalPubkey, network })
        : payments.p2wpkh({ pubkey, network });
      const sig = Signer.sign(wif.encode(239, key, true), from, text);
      assert.throws(() => btc.message(from, text, "bip322"));
      if (tap) {
        assert.throws(() => btc.message(from, text));
        assert.throws(() => btc.message(from, text, "ecdsa"));
      } else {
        const op = btc.message(from, text);
        assert.equal(op.params.protocol, "ecdsa");
        for (const options of [undefined, { segwitType: "p2wpkh" }]) {
          const raw = BitcoinMessage.sign(text, key, true, options);
          await verify(op, raw.toString("base64"), btc.message(from, "bad"));
          const response = { address: from, signature: raw.toString("hex") };
          assert.equal(await op.verify(response), true);
          assert.equal(
            await op.verify({ ...response, protocol: "bip322" }),
            false,
          );
          assert.equal(await op.verify({ ...response, address: "bad" }), false);
        }
        assert.equal(await op.verify(sig), false);
        assert.equal(await op.verify("smp" + sig), false);
        assert.throws(() =>
          btc.message(payments.p2pkh({ pubkey, network }).address, text),
        );
      }
      const prev = new Transaction();
      prev.addInput(randomBytes(32), 0);
      prev.addOutput(output, 4000);
      const read = async () => ({
        json: () => [
          {
            txid: prev.getId(),
            vout: 0,
            status: { confirmed: true },
            value: 4000,
          },
        ],
        text: () => prev.toHex(),
      });
      const build = (value) =>
        btc.transaction(from, { to: from, value, fee: "300" }, read);
      const transferParams = { to: from, value: 1n, fee: "300" };
      for (const [entries, reason] of [
        [[], /没有可用 UTXO/],
        [[{ status: { confirmed: false }, value: 4000 }], /均未确认/],
        [[{ status: { confirmed: true }, value: 300 }], /最大单笔/],
        [[{ status: { confirmed: true }, value: 302 }], /找零最多/],
      ]) {
        await assert.rejects(
          btc.transaction(from, transferParams, async () => ({
            json: () => entries,
          })),
          reason,
        );
      }
      const op = await build(1n);
      assert.equal(op.params.broadcast, false);
      assert.equal(op.params.autoFinalize, false);
      function signPsbt(op, all = false) {
        const signed = Psbt.fromBase64(op.params.psbt, { network });
        if (tap) {
          const tweaked = ecc.privateAdd(
            pubkey[0] === 3 ? ecc.privateNegate(key) : key,
            crypto.taggedHash("TapTweak", internalPubkey),
          );
          signed.updateInput(0, { tapInternalKey: internalPubkey });
          if (all) signed.updateInput(0, { sighashType: 1 });
          signed.signInput(
            0,
            {
              publicKey: Buffer.from(ecc.pointFromScalar(tweaked)),
              signSchnorr: (h) => Buffer.from(ecc.signSchnorr(h, tweaked)),
            },
            all ? [1] : undefined,
          );
        } else
          signed.signInput(0, {
            publicKey: pubkey,
            sign: (h) => Buffer.from(ecc.sign(h, key)),
          });
        return signed;
      }
      const signed = signPsbt(op);
      const readState =
        (spent = false, confirmed = true, minimumFee = 1) =>
        async (url, body) => {
          assert.equal(body, null);
          assert(
            [
              "tx/" + prev.getId() + "/outspend/0",
              "tx/" + prev.getId() + "/status",
              "v1/fees/recommended",
            ].some(
              (path) => url === "https://mempool.space/testnet4/api/" + path,
            ),
          );
          return { spent, confirmed, minimumFee };
        };
      const dust = await op.analyze({ psbt: signed.toBase64() });
      assert(dust.bitcoin, dust.finalizeError);
      const verdict = await btc.preflight(dust, [], null, readState());
      assert.equal(verdict.status, "blocked");
      assert(verdict.reasons.some((r) => r.includes("粉尘")));
      const standard = await build(1000n);
      const request = standard.params.psbt;
      for (const all of tap ? [false, true] : [false]) {
        const response = signPsbt(standard, all);
        const raw = response.toBase64();
        const result = await standard.analyze({
          psbt: all ? response.toHex() : raw,
        });
        assert(result.bitcoin, result.finalizeError);
        const final = response.clone().finalizeAllInputs().extractTransaction();
        assert.equal(result.bitcoin.txid, final.getId());
        assert.equal(result.bitcoin.vsize, final.virtualSize());
        assert.equal(result.bitcoin.witnessItems, tap ? 1 : 2);
        assert.equal(result.bitcoin.fee, 300);
        assert.equal(standard.params.psbt, request);
        assert(!JSON.stringify(result).includes(raw));
        const inspect = async (read) =>
          (await btc.preflight(result, [], null, read)).status;
        assert.equal(await inspect(readState()), "ready");
        assert.equal(await inspect(readState(true)), "blocked");
        assert.equal(await inspect(readState(false, false)), "blocked");
        assert.equal(await inspect(readState(false, true, 50)), "unknown");
        assert.equal(
          await inspect(async () => {
            throw Error("offline");
          }),
          "unknown",
        );
      }
      const mismatch = await standard.analyze({ psbt: signed.toBase64() });
      assert.equal(mismatch.bitcoin, undefined);
      await verify(op, { psbt: signed.toBase64() }, await build(2n));
      const input = signed.data.inputs[0];
      const bytes = tap ? input.tapKeySig : input.partialSig[0].signature;
      assert.equal(
        btc.transactionSignature({ psbt: signed.toBase64() }),
        bytes.toString("hex"),
      );
      bytes[10] ^= 1;
      const corrupted = await op.analyze({ psbt: signed.toBase64() });
      assert.equal(corrupted.parameters, true);
      assert.equal(corrupted.valid, false);
      assert.equal(corrupted.bitcoin, undefined);
      assert.notEqual(
        await Promise.resolve()
          .then(() => op.verify({ psbt: signed.toBase64() }))
          .catch(() => false),
        true,
      );
    },
  );
test("TRON requires transaction approval on an existing message-only session", async () => {
  const c = chains.find((chain) => chain.name === "TRON");
  const session = {
    topic: "old",
    namespaces: {
      tron: { accounts: [c.id + ":a"], methods: ["tron_signMessage"] },
    },
  };
  const client = { request: () => assert.fail("Unexpected wallet request") };
  await assert.rejects(
    sign(client, session, c, "a", "transaction", {}),
    /钱包未授权/,
  );
});
test("Only the ten signing methods can reach the signer", async () => {
  const calls = [];
  for (const c of chains) {
    const session = {
      topic: "t",
      namespaces: {
        [c.id]: {
          accounts: [c.id + ":a"],
          methods: [c.msg, c.tx],
        },
      },
    };
    for (const kind of ["message", "transaction"]) {
      await assert.rejects(
        sign(
          { request: ({ request }) => calls.push(request.method) },
          session,
          c,
          "a",
          kind,
          {
            analyze: () => ({ valid: false, address: null, parameters: null }),
          },
        ),
      );
    }
  }
  assert.deepEqual(calls, [
    "personal_sign",
    "eth_signTransaction",
    "signMessage",
    "signPsbt",
    "solana_signMessage",
    "solana_signTransaction",
    "tron_signMessage",
    "tron_signTransaction",
    "sui_signPersonalMessage",
    "sui_signTransaction",
  ]);
  for (const v of ["0", "1.1", "-1", "1e6", ""]) assert.throws(() => amount(v));
});

test("SPL Token · verify the mint and the exact amount", async () => {
  const k = Keypair.generate(),
    from = k.publicKey.toBase58(),
    to = Keypair.generate().publicKey.toBase58();
  const { TOKEN_PROGRAM_ID, MintLayout } = await import("@solana/spl-token");
  const data = Buffer.alloc(MintLayout.span);
  data[44] = 6;
  data[45] = 1;
  const rpc = {
    getLatestBlockhash: () => ({ blockhash: to }),
    getAccountInfo: () => ({ owner: TOKEN_PROGRAM_ID, data }),
  };
  const token = Keypair.generate().publicKey.toBase58();
  const build = (value) => sol.transaction(from, { to, token, value }, rpc);
  const op = await build(1n);
  const tx = SolTx.from(Buffer.from(op.params.transaction, "base64"));
  tx.sign(k);
  assert.equal(
    sol.transactionSignature({
      transaction: tx.serialize().toString("base64"),
    }),
    bs58.encode(tx.signature),
  );
  await verify(
    op,
    { transaction: tx.serialize().toString("base64") },
    await build(2n),
  );
});

test("TRC-20 · verify the signed contract call", async () => {
  const { privateKey, address } = await TronWeb.createAccount(),
    from = address.base58;
  const to = (await TronWeb.createAccount()).address,
    contract = {
      base58: presets.TRON.contractAddress,
      hex: TronWeb.address.toHex(presets.TRON.contractAddress),
    };
  const builder = {
    triggerSmartContract: (_, method, opts, params) => {
      assert.equal(method, "transfer(address,uint256)");
      const data =
        "a9059cbb" +
        to.hex.slice(2).padStart(64, "0") +
        BigInt(params[1].value).toString(16).padStart(64, "0");
      const tx = {
        raw_data: {
          contract: [
            {
              type: "TriggerSmartContract",
              parameter: {
                type_url: "type.googleapis.com/protocol.TriggerSmartContract",
                value: {
                  owner_address: address.hex,
                  contract_address: contract.hex,
                  data,
                },
              },
            },
          ],
          fee_limit: opts.feeLimit,
          timestamp: 1700000000000,
          expiration: 1700000060000,
          ref_block_bytes: "1234",
          ref_block_hash: "1234567812345678",
        },
      };
      const pb = utils.transaction.txJsonToPb(tx);
      return {
        transaction: {
          ...tx,
          txID: utils.transaction.txPbToTxID(pb).slice(2),
          raw_data_hex: utils.transaction.txPbToRawDataHex(pb),
        },
      };
    },
  };
  const build = (value) =>
    tron.transaction(
      from,
      { to: to.base58, token: contract.base58, value, fee: "100000000" },
      builder,
    );
  const op = await build(1n);
  const signed = utils.crypto.signTransaction(
    privateKey,
    structuredClone(op.params.transaction.transaction),
  );
  await verify(op, signed, await build(2n));
});

test("Sui · build and verify SUI and Coin<T> with local object fixtures", async () => {
  const k = new Ed25519Keypair(),
    from = k.toSuiAddress(),
    to = new Ed25519Keypair().toSuiAddress();
  const ref = () => ({
    objectId: new Ed25519Keypair().toSuiAddress(),
    version: "1",
    digest: bs58.encode(randomBytes(32)),
  });
  const gas = ref(),
    coin = ref();
  const client = {
    core: {
      getBalance: async () => ({
        balance: { balance: "100", coinBalance: "100", addressBalance: "0" },
      }),
      listCoins: async () => ({
        objects: [{ ...coin, balance: "100" }],
        hasNextPage: false,
      }),
      resolveTransactionPlugin: () => async (data, options, next) => {
        Object.assign(data.gasData, {
          price: "1000",
          budget: "1000000",
          owner: from,
          payment: [gas],
        });
        await next();
      },
    },
  };
  for (const token of ["", presets.Sui.contractAddress]) {
    const build = (value) =>
      sui.transaction(from, { to, token, value }, client);
    const op = await build(1n);
    const signed = await k.signTransaction(
      Buffer.from(op.params.transaction, "base64"),
    );
    await verify(op, signed, await build(2n));
  }
});

import {
  assetFor,
  defaultAmount,
  presets,
  minimum,
  parseUnits,
} from "../src/assets.js";
test("Bitcoin starts at 1000 sat and accepts custom amounts", () => {
  for (const c of chains) {
    const { decimal } = assetFor(c, "native");
    assert.equal(
      parseUnits(defaultAmount(c, "native"), decimal),
      c.name === "Bitcoin" ? 1000n : 1n,
    );
  }
  assert.equal(parseUnits("0.00000001", 8), 1n);
  assert.equal(parseUnits("0.00001234", 8), 1234n);
});
test("Nine assets · exact integer conversion and minimum amounts", () => {
  const assets = chains.flatMap((c) => [
    assetFor(c, "native"),
    ...(c.token ? [assetFor(c, "preset")] : []),
  ]);
  assert.deepEqual(
    assets.map((a) => [a.symbol, a.decimal]),
    [
      ["BNB", 18],
      ["DOGP", 18],
      ["BTC", 8],
      ["SOL", 9],
      ["PYUSD", 6],
      ["TRX", 6],
      ["TGAP", 18],
      ["SUI", 9],
      ["USDC", 6],
    ],
  );
  for (const { decimal } of assets) {
    assert.equal(parseUnits(minimum(decimal), decimal), 1n);
    assert.equal(
      parseUnits("1.25", decimal),
      125n * 10n ** BigInt(decimal - 2),
    );
    assert.throws(() => parseUnits(minimum(decimal + 1), decimal));
  }
  assert.equal(parseUnits("1.000000000000000001", 18), 1000000000000000001n);
  for (const v of ["0.0", "-1", "1e-6", "", "0x01"])
    assert.throws(() => parseUnits(v, 18));
});
test("PYUSD · Token-2022 program and associated accounts", async () => {
  const {
    TOKEN_2022_PROGRAM_ID: program,
    MintLayout,
    getAssociatedTokenAddressSync,
  } = await import("@solana/spl-token");
  const { PublicKey } = await import("@solana/web3.js");
  const data = Buffer.alloc(MintLayout.span);
  data[44] = 6;
  data[45] = 1;
  const k = Keypair.generate(),
    from = k.publicKey.toBase58(),
    dest = Keypair.generate().publicKey,
    to = dest.toBase58();
  const rpc = {
    getLatestBlockhash: () => ({ blockhash: to }),
    getAccountInfo: () => ({ owner: program, data }),
  };
  const token = presets.Solana.contractAddress,
    mint = new PublicKey(token);
  const build = (value, expectedDecimals = 6) =>
    sol.transaction(from, { to, token, value, expectedDecimals }, rpc);
  await assert.rejects(build(1n, 9));
  const op = await build(1n);
  const tx = SolTx.from(Buffer.from(op.params.transaction, "base64"));
  const [ata, transfer] = tx.instructions;
  assert(ata.keys[5].pubkey.equals(program));
  assert(transfer.programId.equals(program));
  assert(
    transfer.keys[0].pubkey.equals(
      getAssociatedTokenAddressSync(mint, k.publicKey, false, program),
    ),
  );
  assert(
    transfer.keys[2].pubkey.equals(
      getAssociatedTokenAddressSync(mint, dest, false, program),
    ),
  );
  tx.sign(k);
  assert.equal(
    sol.transactionSignature({
      transaction: tx.serialize().toString("base64"),
    }),
    bs58.encode(tx.signature),
  );
  await verify(
    op,
    { transaction: tx.serialize().toString("base64") },
    await build(2n),
  );
});

import {
  pair,
  restoreSession,
  notifyChain,
  supportedChains,
} from "../src/wallet.js";
test("One proposal covers all five networks and routes changes through a single topic", async () => {
  const { optionalNamespaces } = await pair({ connect: (params) => params });
  assert.equal(Object.keys(optionalNamespaces).length, 5);
  const session = {
    topic: "shared",
    expiry: Date.now() / 1000 + 1000,
    namespaces: {},
  };
  for (const c of chains) {
    const ns = c.id.split(":")[0],
      n = optionalNamespaces[ns];
    assert.deepEqual(n.chains, [c.id]);
    assert.deepEqual(n.methods, [
      c.msg,
      c.tx,
      ...(c.name === "Bitcoin" ? ["getAccountAddresses"] : []),
    ]);
    session.namespaces[ns] = { ...n, accounts: [c.id + ":account"] };
  }
  assert.equal(supportedChains(session).length, 5);
  const events = [];
  const client = { emit: (params) => events.push(params) };
  for (const c of [...chains, chains[0]])
    assert(await notifyChain(client, session, c));
  assert.deepEqual(
    events.map((x) => x.chainId),
    [...chains, chains[0]].map((c) => c.id),
  );
  assert(
    events.every(
      (x) => x.topic === "shared" && x.event.name === "chainChanged",
    ),
  );
  const old = {
    ...session,
    topic: "other",
    namespaces: { eip155: session.namespaces.eip155 },
  };
  assert.equal(restoreSession([session, old], null), session);
  assert.equal(restoreSession([session, old], "other"), old);
  assert.equal(restoreSession([session, old], ""), undefined);
  assert.equal(restoreSession([old], "shared"), undefined);
  assert.equal(
    restoreSession([{ ...session, expiry: 1 }], "shared"),
    undefined,
  );
  assert.equal(await notifyChain(client, old, chains[1]), false);
  old.namespaces.eip155.events = [];
  assert.equal(await notifyChain(client, old, chains[0]), false);
  assert.equal(events.length, 6);
});

import { signatureView } from "../src/chains.js";
test("Keep rejected signatures and the raw response separate from the verdict", async () => {
  const c = chains[0],
    session = {
      topic: "t",
      namespaces: { eip155: { accounts: ["eip155:97:a"], methods: [c.msg] } },
    };
  let received;
  const raw = { signature: "invalid" };
  await assert.rejects(
    sign(
      { request: async () => raw },
      session,
      c,
      "a",
      "message",
      { analyze: () => ({ valid: false, address: null, parameters: null }) },
      [],
      (data) => (received = signatureView(evm, "message", data)),
    ),
  );
  assert.equal(received.signature, "invalid");
  assert.deepEqual(JSON.parse(received.raw), raw);
  assert.deepEqual(signatureView(evm, "transaction", "not-a-transaction"), {
    raw: "not-a-transaction",
    signature: undefined,
  });
  assert.equal(
    signatureView(tron, "transaction", { result: { signature: ["abc"] } })
      .signature,
    "abc",
  );
  assert.equal(
    signatureView(sui, "transaction", { signature: "def", bytes: "ghi" })
      .signature,
    "def",
  );
});

test("EVM · identify changes to type and fees independently of the signer", async () => {
  const k = Wallet.createRandom(),
    other = Wallet.createRandom(),
    from = k.address;
  const rpc = {
    getNetwork: () => ({ chainId: 97n }),
    getTransactionCount: () => 523,
    send: () => 100000000n,
  };
  const op = await evm.transaction(
    from,
    { to: from, value: 1n, gas: 21000n },
    rpc,
  );
  const tx = {
    type: 1,
    accessList: [],
    to: from,
    value: 1n,
    chainId: 97,
    nonce: 523,
    gasPrice: 110000000n,
    gasLimit: 23100n,
  };
  const raw = await k.signTransaction(tx);
  const out = await op.analyze(raw);
  assert.deepEqual(
    [out.valid, out.address, out.parameters],
    [true, true, false],
  );
  assert.deepEqual(
    out.diffs.map((d) => d.field),
    ["gasPrice", "gasLimit"],
  );
  assert.equal(await op.verify(raw), false);
  const legacy = await op.analyze(
    await k.signTransaction({
      ...tx,
      type: 0,
      accessList: null,
      gasPrice: 100000000n,
      gasLimit: 21000n,
    }),
  );
  assert.deepEqual(legacy.diffs, [
    { field: "type", expected: "1", actual: "0" },
  ]);
  const wrong = await op.analyze(
    await other.signTransaction({
      ...tx,
      gasPrice: 100000000n,
      gasLimit: 21000n,
    }),
  );
  assert.deepEqual(
    [wrong.valid, wrong.address, wrong.parameters],
    [true, false, true],
  );
  assert.equal(wrong.actual, other.address);
  const changed = await op.analyze(
    await k.signTransaction({
      ...tx,
      chainId: 1,
      nonce: 9,
      to: other.address,
      value: 12345678901234567890n,
    }),
  );
  assert.equal(
    changed.diffs.find((d) => d.field === "value").actual,
    "12345678901234567890",
  );
  for (const name of ["chainId", "nonce", "to"])
    assert(changed.diffs.some((d) => d.field === name));
  const bad = await op.analyze("0x1234");
  assert.notEqual(bad.valid, true);
  assert.equal(bad.address, null);
  assert.equal(bad.parameters, null);
});
test("Solana · compare an altered transfer and a detached signature", async () => {
  const sender = Keypair.generate(),
    from = sender.publicKey.toBase58();
  const to = Keypair.generate().publicKey.toBase58();
  const build = (value, key) =>
    sol.transaction(
      key,
      { to, value },
      { getLatestBlockhash: () => ({ blockhash: to }) },
    );
  const op = await build(1n, from);
  const tx = SolTx.from(
    Buffer.from((await build(3n, from)).params.transaction, "base64"),
  );
  tx.sign(sender);
  const out = await op.analyze({
    transaction: tx.serialize().toString("base64"),
  });
  assert.deepEqual(
    [out.valid, out.address, out.parameters],
    [true, true, false],
  );
  assert(
    out.diffs.some(
      (d) => d.field === "instructions[0].lamports" && d.actual === "3",
    ),
  );
  const detached = await op.analyze({ signature: bs58.encode(tx.signature) });
  assert.deepEqual(
    [detached.valid, detached.address, detached.parameters],
    [false, null, null],
  );
  const alternate = Keypair.generate();
  const other = SolTx.from(
    Buffer.from(
      (await build(1n, alternate.publicKey.toBase58())).params.transaction,
      "base64",
    ),
  );
  other.sign(alternate);
  const wrong = await op.analyze({
    transaction: other.serialize().toString("base64"),
  });
  assert.deepEqual(
    [wrong.valid, wrong.address, wrong.parameters],
    [true, false, false],
  );
});

test("WalletConnect · return the report on a mismatch and never request a broadcast", async () => {
  const k = Wallet.createRandom(),
    c = chains[0];
  const op = await evm.transaction(
    k.address,
    { to: k.address, value: 1n, gas: 21000n },
    {
      getNetwork: () => ({ chainId: 97n }),
      getTransactionCount: () => 1,
      send: () => 1n,
    },
  );
  const session = {
    topic: "test",
    namespaces: {
      eip155: { accounts: [c.id + ":" + k.address], methods: [c.tx] },
    },
  };
  const calls = [];
  const client = {
    request: async ({ request }) => {
      calls.push(request.method);
      const { gas, ...tx } = request.params[0];
      return k.signTransaction({ ...tx, gasLimit: gas, value: 2n });
    },
  };
  await assert.rejects(
    sign(client, session, c, k.address, "transaction", op),
    (error) => {
      assert.deepEqual(error.report.diffs, [
        { field: "value", expected: "1", actual: "2" },
      ]);
      assert.equal(error.report.address, true);
      assert.equal(error.report.valid, true);
      return true;
    },
  );
  assert.deepEqual(calls, ["eth_signTransaction"]);
});
