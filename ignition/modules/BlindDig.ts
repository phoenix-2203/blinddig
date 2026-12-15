import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

// Dig fee: 0.0001 ETH (Sepolia). Override with --parameters if needed.
export default buildModule('BlindDigModule', (m) => {
  const fee = m.getParameter('fee', 100_000_000_000_000n);
  const blindDig = m.contract('BlindDig', [fee]);
  return { blindDig };
});
