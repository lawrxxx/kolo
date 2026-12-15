import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The Stellar SDK's server code is only used in API routes.
  serverExternalPackages: ["@stellar/stellar-sdk"],
};

export default nextConfig;
