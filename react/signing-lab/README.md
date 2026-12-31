# WalletConnect 多链签名实验室

从本目录运行。使用 Node.js 22.24+ 和 pnpm 12。在 .env.local 中设置 VITE_PROJECT_ID，并在 Reown 中允许测试域名。此 ID 会进入前端构建产物。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm build
pnpm exec vite preview --port 4176
```

Nginx 只发布 dist。钱包连接使用 WalletConnect Sign Client。扫码或复制配对链接，一次申请五条测试网。网页只使用当前钱包授权的网络。切换网络时，若钱包已授权 chainChanged，网页会发送网络变化通知。每次签名都指定目标链 ID。旧的单链会话需要断开后重新授权一次。签名只在钱包内生成。网页不需要私钥，不调用交易广播接口。已签名的交易可被第三方广播，请勿分享返回值。

| 网络 | 消息 | 交易 | 测试资产和限制 |
|---|---|---|---|
| BSC Testnet | personal_sign | eth_signTransaction | BNB 与 DOGP（BEP-20）。需钱包返回 EIP-155 原始签名交易。可调整 Gas Limit。 |
| Bitcoin Testnet | signMessage | signPsbt | 原生 SegWit 或 Taproot。单笔已确认 UTXO，找零回原地址。需返回未最终封装的 PSBT。 |
| Solana Devnet | solana_signMessage | solana_signTransaction | SOL、PYUSD（Token-2022）与标准 SPL Token。接收地址为钱包地址，自动派生 ATA。 |
| TRON Shasta | tron_signMessage | tron_signTransaction | TRX 与 TGAP（TRC-20）。消息使用 signMessageV2。 |
| Sui Testnet | sui_signPersonalMessage | sui_signTransaction | SUI 与 USDC（Coin<T>）。钱包需要可用的 Gas 对象。 |

预设资产按币种输入十进制数量，默认值为一个最小单位。签名前核对页面显示的整数。自定义代币直接输入最小单位正整数。测试验签不保证交易可上链。RPC 可能需要余额或真实的链上对象。每次切换链、账户、消息或交易字段后重新签名。

Bitcoin 消息支持 [BIP-322 Simple](https://bips.dev/322/) 和原生 SegWit 的 [BIP-137](https://bips.dev/137/) 紧凑签名。Taproot 使用 BIP-322。交易签名对原始 PSBT 的输入和输出进行核对。P2WPKH 验证 ECDSA，P2TR 仅验证密钥路径 Schnorr。钱包需返回 partialSig 或 tapKeySig。默认 1 sat 低于常规转账粉尘阈值。
