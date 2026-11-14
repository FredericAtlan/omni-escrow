// Public Sepolia faucets for the 'Your wallet' mode and the help panel: gas (Sepolia ETH) and Circle's test USDC.
// Links only: the cockpit never calls a faucet. The USDC one is Circle's, the issuer of the escrow's test USDC.

export const FAUCETS = Object.freeze([
  { id: 'circle', asset: 'usdc', name: 'Circle', url: 'https://faucet.circle.com' },
  { id: 'google', asset: 'eth', name: 'Google Cloud Web3', url: 'https://cloud.google.com/application/web3/faucet/ethereum/sepolia' },
  { id: 'alchemy', asset: 'eth', name: 'Alchemy', url: 'https://www.alchemy.com/faucets/ethereum-sepolia' },
  { id: 'infura', asset: 'eth', name: 'Infura', url: 'https://www.infura.io/faucet/sepolia' },
  { id: 'quicknode', asset: 'eth', name: 'QuickNode', url: 'https://faucet.quicknode.com/ethereum/sepolia' },
  { id: 'pow', asset: 'eth', name: 'Sepolia PoW faucet (mining in the browser)', url: 'https://sepolia-faucet.pk910.de' },
]);

/** Faucets of one asset ('eth' or 'usdc'), in display order. */
export function faucetsFor(asset) {
  return FAUCETS.filter((f) => f.asset === asset);
}

/** Where to get a browser wallet when none is installed (top bar 'Connect your wallet'). Link only. */
export const WALLET_INSTALL = Object.freeze({ name: 'MetaMask', url: 'https://metamask.io/download/' });
