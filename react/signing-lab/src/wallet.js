import { SignClient } from "@walletconnect/sign-client";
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
export function pair(client, c) {
  return client.connect({
    optionalNamespaces: {
      [c.id.split(":")[0]]: {
        chains: [c.id],
        methods: [
          c.msg,
          c.tx,
          ...(c.name === "Bitcoin" ? ["getAccountAddresses"] : []),
        ],
        events: ["accountsChanged", "chainChanged"],
      },
    },
  });
}
