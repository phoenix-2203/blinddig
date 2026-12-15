import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export default buildModule('GoldRushModule', (m) => {
  const goldRush = m.contract('GoldRush');
  return { goldRush };
});
