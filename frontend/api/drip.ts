// Vercel serverless function: sends a tiny amount of Sepolia ETH to a fresh guest key so judges and players can
// play with no wallet and no popups. Testnet only. Set DRIP_PRIVATE_KEY (a throwaway, funded Sepolia key) in Vercel.
import { createPublicClient, createWalletClient, http, isAddress, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const AMOUNT = parseEther('0.0005'); // ~50 full runs at current Sepolia gas prices
const SKIP_ABOVE = parseEther('0.0002');

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, reason: 'POST only' });
  const key = process.env.DRIP_PRIVATE_KEY as `0x${string}` | undefined;
  if (!key) return res.status(503).json({ ok: false, reason: 'Guest gas is not configured' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  const address = body?.address;
  if (!isAddress(address)) return res.status(400).json({ ok: false, reason: 'Bad address' });

  const transport = http(process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com');
  const pub = createPublicClient({ chain: sepolia, transport });
  const bal = await pub.getBalance({ address });
  if (bal >= SKIP_ABOVE) return res.status(200).json({ ok: true, reason: 'Already has gas' });

  const wallet = createWalletClient({ account: privateKeyToAccount(key), chain: sepolia, transport });
  const hash = await wallet.sendTransaction({ to: address, value: AMOUNT });
  return res.status(200).json({ ok: true, hash });
}
