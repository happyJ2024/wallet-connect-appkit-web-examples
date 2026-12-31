import { ready, blocked, unknown, rpc as readRpc } from "./preflight.js";
import { operation, compare, signer, detached } from "./verification.js";
import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  unpackMint,
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Buffer } from "buffer";
import { check } from "./chains.js";
const signature = (r) => bs58.decode(r.signature ?? r);
export function message(from, text) {
  const bytes = Buffer.from(text);
  return operation(
    { pubkey: from, message: bs58.encode(bytes) },
    from,
    (out, r) => verifyDetached(out, r, bytes),
  );
}
function verifyDetached(out, r, bytes) {
  const key = new PublicKey(r.pubkey ?? out.expected);
  out.valid = nacl.sign.detached.verify(bytes, signature(r), key.toBytes());
  if (out.valid) signer(out, key.toBase58());
  detached(out);
}
function fields(message) {
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  return {
    version: message.version,
    feePayer: keys[0],
    recentBlockhash: message.recentBlockhash,
    header: message.header,
    keys,
    instructions: message.compiledInstructions.map((ix) => {
      const data = Buffer.from(ix.data);
      const item = {
        program: keys[ix.programIdIndex],
        accounts: ix.accountKeyIndexes.map((i) => keys[i] ?? i),
        data: data.toString("hex"),
      };
      if (
        item.program === SystemProgram.programId.toBase58() &&
        data.length === 12 &&
        data.readUInt32LE() === 2
      )
        item.lamports = data.readBigUInt64LE(4).toString();
      if (
        [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID].some(
          (p) => p.toBase58() === item.program,
        ) &&
        data.length === 10 &&
        data[0] === 12
      ) {
        item.amount = data.readBigUInt64LE(1).toString();
        item.decimals = data[9];
      }
      return item;
    }),
    lookups: message.addressTableLookups.map((l) => ({
      key: l.accountKey.toBase58(),
      writable: l.writableIndexes,
      readonly: l.readonlyIndexes,
    })),
  };
}
export async function transaction(
  from,
  { to, token, value, expectedDecimals },
  rpc = new Connection("https://api.devnet.solana.com"),
) {
  check(value < 2n ** 64n, "数量超出 u64");
  const owner = new PublicKey(from),
    target = new PublicKey(to);
  const tx = new Transaction({
    feePayer: owner,
    recentBlockhash: (await rpc.getLatestBlockhash()).blockhash,
  });
  if (token) {
    const mint = new PublicKey(token);
    const info = await rpc.getAccountInfo(mint);
    const program = info?.owner;
    check(
      program &&
        (program.equals(TOKEN_PROGRAM_ID) ||
          program.equals(TOKEN_2022_PROGRAM_ID)),
      "Mint 不属于 SPL Token 或 Token-2022",
    );
    const { decimals } = unpackMint(mint, info, program);
    check(
      expectedDecimals === undefined || decimals === expectedDecimals,
      "Mint 精度与预设不一致",
    );
    const src = getAssociatedTokenAddressSync(mint, owner, false, program);
    const dest = getAssociatedTokenAddressSync(mint, target, false, program);
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        owner,
        dest,
        target,
        mint,
        program,
      ),
      createTransferCheckedInstruction(
        src,
        mint,
        dest,
        owner,
        value,
        decimals,
        [],
        program,
      ),
    );
  } else
    tx.add(
      SystemProgram.transfer({
        fromPubkey: owner,
        toPubkey: target,
        lamports: value,
      }),
    );
  const bytes = tx.serializeMessage();
  const params = {
    transaction: tx
      .serialize({ requireAllSignatures: false })
      .toString("base64"),
    pubkey: from,
  };
  return operation(params, from, (out, r) => {
    if (!r.transaction) return verifyDetached(out, r, bytes);
    const raw = Buffer.from(r.transaction, "base64");
    const signed = VersionedTransaction.deserialize(raw);
    const message = signed.message;
    const actual = Buffer.from(message.serialize());
    compare(out, fields(tx.compileMessage()), fields(message));
    if (out.parameters && !bytes.equals(actual))
      compare(out, bytes.toString("hex"), actual.toString("hex"), "message");
    check(Buffer.from(signed.serialize()).equals(raw), "交易编码不规范");
    check(signed.signatures.length > 0, "未收到 Solana 签名");
    out.valid = signed.signatures.every((sig, i) =>
      nacl.sign.detached.verify(
        actual,
        sig,
        message.staticAccountKeys[i].toBytes(),
      ),
    );
    if (out.valid) signer(out, message.staticAccountKeys[0].toBase58());
  });
}

export function transactionSignature(r) {
  if (!r.transaction) return r.signature ?? r;
  return bs58.encode(
    VersionedTransaction.deserialize(Buffer.from(r.transaction, "base64"))
      .signatures[0],
  );
}

export async function preflight(
  params,
  _diffs,
  signal,
  query = (method, args) =>
    readRpc("https://api.devnet.solana.com", method, args, signal),
) {
  const { value } = await query("simulateTransaction", [
    params.transaction,
    {
      sigVerify: false,
      replaceRecentBlockhash: false,
      encoding: "base64",
      commitment: "confirmed",
    },
  ]);
  if (!value || !("err" in value)) return unknown("节点未返回模拟状态。");
  if (value.err)
    return blocked(
      value.err === "BlockhashNotFound"
        ? "区块哈希已过期或不可用，请重新构建交易。"
        : "Solana 模拟失败：" + JSON.stringify(value.err).slice(0, 160),
    );
  return ready("Devnet 使用原区块哈希模拟成功。签名已在本地验证。");
}
