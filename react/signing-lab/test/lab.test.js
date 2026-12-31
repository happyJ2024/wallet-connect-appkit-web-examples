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
    const signed = await k.signTransaction({ ...args, gasLimit: gas });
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
    tap
      ? "Taproot · BIP-322 and Schnorr"
      : "SegWit · BIP-137, BIP-322 and ECDSA",
    async () => {
      const key = randomBytes(32),
        pubkey = Buffer.from(ecc.pointFromScalar(key)),
        network = networks.testnet;
      const internalPubkey = pubkey.subarray(1);
      const { address: from, output } = tap
        ? payments.p2tr({ internalPubkey, network })
        : payments.p2wpkh({ pubkey, network });
      const sig = Signer.sign(wif.encode(239, key, true), from, text);
      await verify(btc.message(from, text), sig, btc.message(from, "bad"));
      assert.equal(btc.message(from, text).verify("smp" + sig), true);
      if (!tap) {
        const legacy = BitcoinMessage.sign(text, key, true, {
          segwitType: "p2wpkh",
        }).toString("base64");
        await verify(
          btc.message(from, text, "ecdsa"),
          legacy,
          btc.message(from, text),
        );
        assert.equal(btc.message(from, text, "ecdsa").verify(sig), false);
      } else assert.throws(() => btc.message(from, text, "ecdsa"));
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
      const op = await build(1n);
      assert.equal(op.params.broadcast, false);
      assert.equal(op.params.autoFinalize, false);
      const signed = Psbt.fromBase64(op.params.psbt, { network });
      if (tap) {
        const tweaked = ecc.privateAdd(
          pubkey[0] === 3 ? ecc.privateNegate(key) : key,
          crypto.taggedHash("TapTweak", internalPubkey),
        );
        signed.updateInput(0, { tapInternalKey: internalPubkey });
        signed.signInput(0, {
          publicKey: Buffer.from(ecc.pointFromScalar(tweaked)),
          signSchnorr: (h) => Buffer.from(ecc.signSchnorr(h, tweaked)),
        });
      } else
        signed.signInput(0, {
          publicKey: pubkey,
          sign: (h) => Buffer.from(ecc.sign(h, key)),
        });
      await verify(op, { psbt: signed.toBase64() }, await build(2n));
      const input = signed.data.inputs[0];
      const bytes = tap ? input.tapKeySig : input.partialSig[0].signature;
      assert.equal(
        btc.transactionSignature({ psbt: signed.toBase64() }),
        bytes.toString("hex"),
      );
      bytes[10] ^= 1;
      assert.notEqual(
        await Promise.resolve()
          .then(() => op.verify({ psbt: signed.toBase64() }))
          .catch(() => false),
        true,
      );
    },
  );
test("Only the ten signing methods can reach the signer", async () => {
  const calls = [];
  for (const c of chains) {
    const session = {
      topic: "t",
      namespaces: {
        [c.id]: { accounts: [c.id + ":a"], methods: [c.msg, c.tx] },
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
          { verify: () => false },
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

import { assetFor, presets, minimum, parseUnits } from "../src/assets.js";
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
      { verify: () => false },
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
