import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { listWallets } from "@/lib/signals/wallets";
import { WalletList } from "./wallet-list";

export default function WalletsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-24 text-muted sm:px-8">Loading wallets…</p>}>
      <Wallets />
    </Suspense>
  );
}

async function Wallets() {
  const user = await requireUser();
  return <WalletList wallets={await listWallets()} owner={user.isAdmin} />;
}
