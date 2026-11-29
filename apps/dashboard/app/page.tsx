import { MarketDashboard } from "./market-dashboard";
import { backendUrl, type Current } from "../lib/market";

export const dynamic = "force-dynamic";

export default async function Home() {
  let initial: Current | null = null;
  try {
    const response = await fetch(backendUrl + "/runs/current", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
    });
    if (response.ok) initial = await response.json();
  } catch {
    // The client keeps checking the local server when it is unavailable.
  }
  return <MarketDashboard initial={initial} />;
}
