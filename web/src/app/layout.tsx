import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vaultline: obligation vaults with an emergency self-advance",
  description:
    "Lock USDC for rent, tuition or taxes on Stellar. Earn yield while it waits, and draw up to 30% of your own deposit in an emergency.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen">{children}</body>
    </html>
  );
}
