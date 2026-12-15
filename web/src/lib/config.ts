// Public configuration, inlined at build time by Next.js. Defaults point at the
// live Testnet deployment in /deployment.json, so the app works even when the
// NEXT_PUBLIC_* variables are not set; override them after a fresh deploy.
const DEFAULTS = {
  vaultlineId: "CDVGJUXFFMNHRRF67DAFDHTPDXTHELZWP2IVM2LSUTBFAGZKREL2YOLS",
  adapterId: "CBVHL5TPIB7R7JUUWWX226CUZVFYRNVCUWQGMAREAUWUGIZSXR3MY2TX",
  usdcId: "CBW2JNJB2YEWTS6VAV3NJQ2OTLPNZNUUHHGJPBBAKBCWABELL46ONZVL",
  relayer: "GAFYYEZXRJ6RCJ2VJSUJYDKII3FTXF3GZZPRR3US3QBW4EI7UKA4TW2L",
};

export const config = {
  network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || "testnet",
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL || "https://soroban-testnet.stellar.org",
  passphrase: process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE || "Test SDF Network ; September 2015",
  vaultlineId: process.env.NEXT_PUBLIC_VAULTLINE_CONTRACT_ID || DEFAULTS.vaultlineId,
  adapterId: process.env.NEXT_PUBLIC_YIELD_ADAPTER_ID || DEFAULTS.adapterId,
  usdcId: process.env.NEXT_PUBLIC_USDC_TOKEN_ID || DEFAULTS.usdcId,
  usdcIssuer: process.env.NEXT_PUBLIC_USDC_ISSUER || DEFAULTS.relayer,
  relayerPublicKey: process.env.NEXT_PUBLIC_RELAYER_PUBLIC_KEY || DEFAULTS.relayer,
  friendbot: "https://friendbot.stellar.org",
  expert: "https://stellar.expert/explorer/testnet",
  // OpenZeppelin smart-account (stellar-accounts v0.8.0) and WebAuthn verifier, Testnet.
  accountWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
};

export const isConfigured = Boolean(config.vaultlineId && config.usdcId && config.relayerPublicKey);

export const DECIMALS = 7;
export const UNIT = 10_000_000n;
export const DEMO_YIELD = 185_000_000n; // 18.50 USDC
export const FAUCET_AMOUNT = 1_000n * UNIT;

export const expertTx = (hash: string) => `${config.expert}/tx/${hash}`;
export const expertAccount = (addr: string) =>
  addr.startsWith("C") ? `${config.expert}/contract/${addr}` : `${config.expert}/account/${addr}`;

/** Contract error codes from contracts/vaultline/vaultline/src/lib.rs */
export const VAULTLINE_ERRORS: Record<number, string> = {
  1: "AlreadyInitialized",
  2: "NotInitialized",
  3: "VaultNotFound",
  4: "InvalidAmount",
  5: "ExceedsEmergencyCap",
  6: "VaultStillLocked",
  7: "VaultSettled",
  8: "InvalidUnlockTime",
  9: "ArithmeticOverflow",
  10: "NothingToRepay",
  11: "InvalidName",
};
