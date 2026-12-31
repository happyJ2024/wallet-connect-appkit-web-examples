import { SignClient } from "@walletconnect/sign-client";
import { chains, approved } from "./chains.js";
let instance;
export function wallet() {
  if (!instance)
    instance = SignClient.init({
      projectId: import.meta.env.VITE_PROJECT_ID,
      metadata: {
        name: "WTFLab · 签名实验室",
        description: "Testnet signatures only",
        url: location.origin,
        icons: [location.origin + "/logo.svg"],
      },
    }).catch((e) => {
      instance = null;
      throw e;
    });
  return instance;
}
export function pair(client) {
  // Keep each network optional so a wallet can approve a subset.
  const optionalNamespaces = Object.fromEntries(
    chains.map((c) => [
      c.id.split(":")[0],
      {
        chains: [c.id],
        methods: [
          c.msg,
          ...(c.tx ? [c.tx] : []),
          ...(c.name === "Bitcoin" ? ["getAccountAddresses"] : []),
        ],
        events: ["accountsChanged", "chainChanged"],
      },
    ]),
  );
  return client.connect({ optionalNamespaces });
}

export function supportedChains(session) {
  return chains.filter((c) => approved(session, c).length);
}

export function restoreSession(sessions, topic) {
  const live = sessions.filter(
    (s) => s.expiry > Date.now() / 1000 && supportedChains(s).length,
  );
  if (topic !== null) return live.find((s) => s.topic === topic);
  // Migrate old single-network connections without mixing different wallets.
  return live
    .reverse()
    .sort((a, b) => supportedChains(b).length - supportedChains(a).length)[0];
}

export async function notifyChain(client, session, c) {
  if (!approved(session, c).length) return false;
  const [ns, ref] = c.id.split(":");
  const permitted = [session.namespaces[c.id], session.namespaces[ns]].some(
    (n) =>
      n?.events?.includes("chainChanged") &&
      n.accounts.some((a) => a.startsWith(c.id + ":")),
  );
  if (!permitted) return false;
  await client.emit({
    topic: session.topic,
    chainId: c.id,
    event: {
      name: "chainChanged",
      data: ns === "eip155" ? "0x" + Number(ref).toString(16) : ref,
    },
  });
  return true;
}
