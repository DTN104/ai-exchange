export const backendUrl = "http://127.0.0.1:8080/api/v1";

export type Run = {
  runId: string;
  scenarioId: string;
  seed: string;
  status: "READY" | "COMPLETED" | "STOPPED" | "FAILED";
  revision: string;
  commandSequence: string;
  eventSequence: string;
  processedEvents: string;
  maxEvents: string;
  simTimeNanos: string;
  referencePrice: string;
  tradeCount: string;
  agentCount: number;
  stateHash: string;
};

export type Level = { price: string; quantity: string; orders: number };
export type Trade = { sequence: string; simTimeNanos: string; price: string; quantity: string };
export type Agent = {
  traderId: string;
  strategy: "MARKET_MAKER" | "NOISE" | "MOMENTUM" | "VALUE";
  availableCash: string;
  reservedCash: string;
  availableShares: string;
  reservedShares: string;
  equity: string;
};
export type Agents = { revision: string; referencePrice: string; nextCursor: string | null; items: Agent[] };
export type Market = {
  run: Run;
  book: { symbol: string; revision: string; bids: Level[]; asks: Level[] };
  trades: { revision: string; oldestRetainedSequence: string | null; items: Trade[] };
  agents: Agents;
};
export type Current = { market: Market | null };
export type Replay = { verified: boolean; stateHash: string; journalCommands: string };

export async function marketRequest<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/market/" + path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.message ?? "The market request failed.");
  return payload;
}

export function newest(previous: Market | null, next: Market | null) {
  if (previous && next && previous.run.runId === next.run.runId &&
      BigInt(previous.run.revision) > BigInt(next.run.revision)) return previous;
  return next;
}

export const number = (value: string | number | bigint) => BigInt(value).toLocaleString("en-US");
export const seconds = (nanoseconds: string) => {
  const milliseconds = BigInt(nanoseconds) / 1_000n / 1_000n;
  return `${milliseconds / 1_000n}.${String(milliseconds % 1_000n).padStart(3, "0")}`;
};
