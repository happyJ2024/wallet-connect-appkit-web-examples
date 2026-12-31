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
| BSC Testnet | personal_sign | eth_signTransaction | BNB 与 DOGP（BEP-20）。使用 Type 1（EIP-2930），默认访问列表为空。可调整 Gas Limit。 |
| Bitcoin Testnet4 | signMessage | signPsbt | 原生 SegWit 或 Taproot。单笔已确认 UTXO，找零回原地址。需返回未最终封装的 PSBT。 |
| Solana Devnet | solana_signMessage | solana_signTransaction | SOL、PYUSD（Token-2022）与标准 SPL Token。接收地址为钱包地址，自动派生 ATA。 |
| TRON Shasta | tron_signMessage | tron_signTransaction | TRX 与 TGAP（TRC-20）。消息使用 signMessageV2。 |
| Sui Testnet | sui_signPersonalMessage | sui_signTransaction | SUI 与 USDC（Coin<T>）。钱包需要可用的 Gas 对象。 |

预设资产按币种输入十进制数量，Bitcoin 默认 1,000 sat，其余默认一个最小单位。签名前核对页面显示的整数。自定义代币直接输入最小单位正整数。测试验签不保证交易可上链。RPC 可能需要余额或真实的链上对象。每次切换链、账户、消息或交易字段后重新签名。

Bitcoin 消息仅支持原生 SegWit P2WPKH 的传统 ECDSA 签名。支持 Hex 和 Base64 编码，接受压缩公钥签名头 31–34 和 P2WPKH 签名头 39–42，均按恢复公钥核对 P2WPKH 地址。交易签名对原始 PSBT 的输入和输出进行核对。P2WPKH 验证 ECDSA，P2TR 仅验证密钥路径 Schnorr。钱包需返回 partialSig 或 tapKeySig。默认金额 0.00001000 BTC（1,000 sat），可手动修改。

## 如何核对验签结果

- **签名有效性**检查返回内容和签名能否通过密码学验证。对于 BSC 和 TRON，恢复出的地址可能与预期不同。不能只凭这一项确认签名人。
- **签名地址**比较验签所得地址与当前会话选中的账户。没有可验证的公钥或地址时显示“无法确认”。
- **交易参数**比较原始请求和返回交易。页面列出不同字段的请求值和返回值。仅收到签名时，页面按请求原文验签，并注明没有独立的返回交易可供比对。
- 三项全部通过才显示整体通过。无法核验和内容不一致都会保留原始返回值，不会触发广播。

| 网络 | 主要比对内容 |
|---|---|
| BSC | 交易类型、链 ID、Nonce、Gas、收款地址、wei 数量、合约调用与转账参数 |
| Bitcoin | 输入、输出、找零、矿工费、锁定时间、签名范围。输入变化时不信任钱包新提供的 UTXO |
| Solana | 交易版本、付款人、区块哈希、账户列表、程序、指令数据及转账数量 |
| TRON | 合约、金额、费用限制、区块引用、时间戳、过期时间及交易 ID 与原文的一致性 |
| Sui | 发送人、Gas 对象和预算、输入对象、命令、纯值和 BCS 编码 |

## 广播条件预检

交易签名返回后，页面显示“符合”“不符合”或“无法确认”。通过结果最多保留 30 秒。可点击“重新检查”，无需再次签名。消息签名不参与此项检查。

预检使用公开测试网节点。节点可见查询地址和模拟所需的未签名交易数据。页面不会把钱包返回的交易签名发送给 RPC 节点，也不提供广播按钮。预检通过不保证交易会被打包或执行成功。

- BSC 使用钱包实际 Gas 参数检查费用、余额、Nonce 和模拟执行。仅 Gas 单价或上限有变化时，仍可通过预检。请另行确认费用是否可接受。
- Bitcoin 请求保持 broadcast=false、autoFinalize=false。验签和参数检查通过后，网页将验证过的签名写入原始 PSBT 的本地副本，完成 finalize 并提取交易。网页核对见证数据和交易 ID，计算虚拟大小、费用及费率，检查输出金额、前序交易确认状态、UTXO 花费状态和测试网参考费率。只向公开接口查询前序交易及费率，不上传 PSBT、签名或最终交易。预检不等同于节点内存池验收。
- Solana 使用原区块哈希模拟。Sui 启用模拟校验，并要求真实 Gas 支付信息。
- TRON 检查过期时间、引用区块、账户与预估资源费用。TRC-20 还进行合约调用模拟。
- 其他参数变化按本页面授权规则拦截。节点超时、信息不完整或通过结果已过期时，不显示“符合”。
