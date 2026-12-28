/** Every network the app names, by its logo: Gloam's own, and those money can be sent on to. */
import { NETWORKS } from './networks';

const BEYOND: Readonly<Record<string, number>> = {
  Arbitrum: require('../../assets/chains/arbitrum.png'),
  Optimism: require('../../assets/chains/optimism.png'),
  Polygon: require('../../assets/chains/polygon.png'),
  Avalanche: require('../../assets/chains/avalanche.png'),
  Unichain: require('../../assets/chains/unichain.png'),
  'World Chain': require('../../assets/chains/world.png'),
  Linea: require('../../assets/chains/linea.png'),
  Monad: require('../../assets/chains/monad.png'),
  HyperEVM: require('../../assets/chains/hyperliquid.png'),
};

export const chainLogo = (name: string): number | undefined => NETWORKS.find((n) => n.name === name)?.logo ?? BEYOND[name];
