// swap-linea-usdc-to-weth-pancake.ts
import "dotenv/config";
import { appendFileSync } from "fs";
import {
  Hex,
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  formatUnits,
  http,
  parseAbi,
  parseEther,
  parseUnits,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// ==== 1. Network config ====

if (!process.env.SANDBOX_ID) {
  throw new Error("SANDBOX_ID not set in .env");
}
const lineaForkRpcUrl = `https://rpc.buildbear.io/${process.env.SANDBOX_ID}`;

const chainId = Number(process.env.CHAIN_ID || "59144");

const lineaFork = defineChain({
  id: chainId,
  name: "BuildBear Linea Mainnet Fork",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: {
      http: [lineaForkRpcUrl],
    },
  },
  blockExplorers: {
    default: {
      name: "BuildBear Explorer",
      url:
        process.env.EXPLORER_URL ||
        `https://explorer.buildbear.io/${process.env.SANDBOX_ID}`,
      apiUrl:
        process.env.EXPLORER_API_URL ||
        `https://api.buildbear.io/${process.env.SANDBOX_ID}/api`,
    },
  },
});

// ==== 2. Signer setup ====

const privateKey: Hex =
  (process.env.PRIVATE_KEY as Hex) ||
  (() => {
    const pk = generatePrivateKey();
    appendFileSync(".env", `\nPRIVATE_KEY=${pk}`);
    console.log("Generated new PRIVATE_KEY and appended to .env");
    return pk;
  })();

const account = privateKeyToAccount(privateKey);

const publicClient = createPublicClient({
  chain: lineaFork,
  transport: http(lineaForkRpcUrl),
});

const walletClient = createWalletClient({
  account,
  chain: lineaFork,
  transport: http(lineaForkRpcUrl),
});

// ==== 3. Tokens + Router (PancakeSwap v3) ====

// Linea USDC
const USDC = "0x176211869cA2b568f2A7D4EE941E073a821EE1ff" as const;

// Linea WETH
const WETH = "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f" as const;

// PancakeSwap v3 SwapRouter on LINEA
const PANCAKE_V3_ROUTER = "0x1b81D678ffb9C0263b24A97847620C99d213eB14" as const;

// Fee tier (500 => 0.05%) (10 to showcase failure and debug tx)
const FEE_TIER = 500 as const;
// const FEE_TIER = 10 as const;

// ==== 4. ABIs ====

const erc20Abi = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const routerAbi = parseAbi([
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) external payable returns (uint256 amountOut)",
]);

// ==== 5. Helpers ====

async function getTokenBalance(token: `0x${string}`): Promise<bigint> {
  return (await publicClient.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  })) as bigint;
}

async function main() {
  console.log("====================================");
  console.log("BuildBear Linea → PancakeSwap v3 Swap");
  console.log("------------------------------------");
  console.log("RPC URL:", lineaForkRpcUrl);
  console.log("Chain ID:", chainId);
  console.log("EOA (signer):", account.address);
  console.log("====================================");

  const ethBefore = await publicClient.getBalance({
    address: account.address,
  });

  const usdcBefore = await getTokenBalance(USDC);
  const wethBefore = await getTokenBalance(WETH);

  console.log("🟠 ETH balance before:", formatEther(ethBefore));
  console.log("🟠 USDC balance before:", formatUnits(usdcBefore, 6));
  console.log("🟠 WETH balance before:", formatUnits(wethBefore, 18));
  console.log("====================================");

  if (usdcBefore === 0n) {
    console.log(`⚠️ No USDC in the wallet: ${account.address}`);
    console.log("Use BuildBear ERC20 faucet to get USDC.");
    return;
  }

  const amountIn = parseUnits("100", 6); // 100 USDC

  if (usdcBefore < amountIn) {
    console.log(
      `⚠️ Not enough USDC. Have ${formatUnits(
        usdcBefore,
        6
      )}, need ${formatUnits(amountIn, 6)}`
    );
    return;
  }

  // Approve Pancake router
  console.log("🟠 Approving PancakeSwap router...");
  const approveHash = await walletClient.writeContract({
    address: USDC,
    abi: erc20Abi,
    functionName: "approve",
    args: [PANCAKE_V3_ROUTER, amountIn],
  });
  await publicClient.waitForTransactionReceipt({ hash: approveHash });
  console.log(`   ✅ Approve tx: ${approveHash}`);
  console.log("====================================");

  // Perform swap
  console.log(
    `🟠 Swapping ${formatUnits(amountIn, 6)} USDC → WETH on PancakeSwap v3...`
  );

  const swapHash = await walletClient.writeContract({
    address: PANCAKE_V3_ROUTER,
    abi: routerAbi,
    functionName: "exactInputSingle",
    args: [
      {
        tokenIn: USDC,
        tokenOut: WETH,
        fee: FEE_TIER,
        recipient: account.address,
        // deadline: BigInt(Math.floor(Date.now() / 1000)),
        deadline: BigInt(Math.floor(Date.now() / 1000) - 60 * 10), // showcase failure with past deadline
        amountIn,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  const receipt = await publicClient.waitForTransactionReceipt({
    hash: swapHash,
  });

  console.log("   ✅ Swap included:");
  console.log(`      Hash: ${receipt.transactionHash}`);
  console.log("====================================");

  // Balances after swap
  const ethAfter = await publicClient.getBalance({ address: account.address });
  const usdcAfter = await getTokenBalance(USDC);
  const wethAfter = await getTokenBalance(WETH);

  console.log("🟢 ETH after:", formatEther(ethAfter));
  console.log("🟢 USDC after:", formatUnits(usdcAfter, 6));
  console.log("🟢 WETH after:", formatUnits(wethAfter, 18));

  console.log("------------------------------------");
  // ============== REAL-TIME PRICE USING EXECUTED SWAP ==============
  const usdcSpent = usdcBefore - usdcAfter;
  const wethReceived = wethAfter - wethBefore;

  if (wethReceived > 0n) {
    const ethPrice =
      Number(formatUnits(usdcSpent, 6)) / Number(formatUnits(wethReceived, 18));
    console.log(
      `🏪 Effective ETH Price (from executed swap): $${ethPrice.toFixed(
        2
      )} USDC`
    );
  } else {
    console.log("⚠️ Could not compute ETH price (swap returned 0 WETH)");
  }
  console.log("==============================================================");

  console.log("🟢 USDC spent:", formatUnits(usdcBefore - usdcAfter, 6));
  console.log("🟢 WETH received:", formatUnits(wethAfter - wethBefore, 18));
  console.log("====================================");
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
