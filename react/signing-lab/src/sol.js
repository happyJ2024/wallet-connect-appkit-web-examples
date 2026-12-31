import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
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
  return {
    params: { pubkey: from, message: bs58.encode(bytes) },
    verify: (r) =>
      nacl.sign.detached.verify(
        bytes,
        signature(r),
        new PublicKey(from).toBytes(),
      ),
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
  return {
    params: {
      transaction: tx
        .serialize({ requireAllSignatures: false })
        .toString("base64"),
      pubkey: from,
    },
    verify: (r) => {
      if (!r.transaction)
        return nacl.sign.detached.verify(bytes, signature(r), owner.toBytes());
      const signed = Transaction.from(Buffer.from(r.transaction, "base64"));
      return (
        bytes.equals(signed.serializeMessage()) && signed.verifySignatures()
      );
    },
  };
}

export function transactionSignature(r) {
  if (!r.transaction) return r.signature ?? r;
  const tx = Transaction.from(Buffer.from(r.transaction, "base64"));
  return tx.signature && bs58.encode(tx.signature);
}
