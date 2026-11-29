"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  marketRequest, newest, number, seconds, type Agents, type Current, type Level, type Market, type Replay,
} from "../lib/market";

const statusLabels = { READY: "Ready", COMPLETED: "Completed", STOPPED: "Stopped", FAILED: "Failed" };
const strategies = { MARKET_MAKER: "Market maker", NOISE: "Noise", MOMENTUM: "Momentum", VALUE: "Value" };
const profiles = { "aix-demo": 300, "aix-500": 500 };

export function MarketDashboard({ initial }: { initial: Current | null }) {
  const [market, setMarket] = useState(initial?.market ?? null);
  const [online, setOnline] = useState(initial !== null);
  const [streaming, setStreaming] = useState(false);
  const [scenarioId, setScenarioId] = useState<keyof typeof profiles>("aix-demo");
  const [count, setCount] = useState("300");
  const [seed, setSeed] = useState("42");
  const [events, setEvents] = useState("500");
  const [pending, setPending] = useState("");
  const [auto, setAuto] = useState(false);
  const [error, setError] = useState("");
  const [replay, setReplay] = useState<{ runId: string; result: Replay } | null>(null);
  const [agentPage, setAgentPage] = useState<{ runId: string; cursors: string[] }>({ runId: "", cursors: ["0"] });
  const [agentResult, setAgentResult] = useState<{ runId: string; cursor: string; page: Agents } | null>(null);
  const [agentError, setAgentError] = useState(false);
  const paused = useRef(false);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const run = market?.run;
  const runId = run?.runId;
  const status = run?.status;
  const ready = status === "READY";
  const revision = run?.revision;
  const cursors = agentPage.runId === runId ? agentPage.cursors : ["0"];
  const cursor = cursors.at(-1) ?? "0";

  useEffect(() => {
    if (!runId || status !== "READY") return;
    const source = new EventSource("/api/market/" + runId + "/events");
    source.addEventListener("market", event => {
      const next = JSON.parse(event.data) as Market;
      if (next.run.runId !== runId) return;
      setMarket(previous => previous?.run.runId === runId ? newest(previous, next) : previous);
      setOnline(true);
      setStreaming(true);
    });
    source.onerror = () => setStreaming(false);
    return () => source.close();
  }, [runId, status]);

  useEffect(() => {
    if (streaming && status === "READY") return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const started = generation.current;
      try {
        const current = await marketRequest<Current>("current", undefined, abort.signal);
        if (started === generation.current && !abort.signal.aborted) {
          setMarket(previous => newest(previous, current.market));
          setOnline(true);
        }
      } catch {
        if (!abort.signal.aborted && started === generation.current) setOnline(false);
      }
      if (!abort.signal.aborted) timer = setTimeout(poll, 1_200);
    }
    timer = setTimeout(poll, 500);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [streaming, status]);

  useEffect(() => {
    if (!runId || cursor === "0") return;
    const abort = new AbortController();
    marketRequest<Agents>(`${runId}/agents?cursor=${cursor}&limit=15`, undefined, abort.signal)
      .then(page => {
        if (!abort.signal.aborted) {
          setAgentResult({ runId, cursor, page });
          setAgentError(false);
        }
      })
      .catch(() => { if (!abort.signal.aborted) setAgentError(true); });
    return () => abort.abort();
  }, [cursor, runId, revision, online]);

  function apply(next: Market) {
    generation.current++;
    setMarket(previous => newest(previous, next));
    setOnline(true);
  }

  async function action(label: string, operation: () => Promise<void>) {
    if (!online || inFlight.current) return;
    inFlight.current = true;
    generation.current++;
    setPending(label);
    setError("");
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Market action failed."); }
    finally {
      generation.current++;
      inFlight.current = false;
      setPending("");
      setAuto(false);
    }
  }

  function start(event: FormEvent) {
    event.preventDefault();
    void action("Creating run…", async () => {
      apply(await marketRequest<Market>("create", { scenarioId, seed, agentCount: Number(count) }));
      setReplay(null);
      setStreaming(false);
    });
  }

  function advance(continuous: boolean) {
    if (!runId) return;
    void action(continuous ? "Running…" : "Advancing…", async () => {
      paused.current = false;
      setAuto(continuous);
      let next: Market;
      do {
        next = await marketRequest<Market>(runId + "/advance", { events: Number(events) });
        apply(next);
      } while (continuous && !paused.current && next.run.status === "READY");
    });
  }

  const busy = pending !== "";
  const agents = cursor === "0" ? market?.agents
    : agentResult?.runId === runId && agentResult?.cursor === cursor ? agentResult?.page : null;
  const activeReplay = replay && replay.runId === runId ? replay.result : null;
  const percent = run ? Number(BigInt(run.processedEvents) * 100n / BigInt(run.maxEvents)) : 0;
  const spread = market?.book.bids[0] && market?.book.asks[0]
    ? number(BigInt(market.book.asks[0].price) - BigInt(market.book.bids[0].price)) : "—";

  return (
    <main>
      <header className="topbar">
        <span className="wordmark">AI Exchange</span>
        <span className="connection"><i className={online ? "on" : ""} />{online ? "Backend connected" : "Backend unavailable"}</span>
        <a className="source" href="https://github.com/DTN104/ai-exchange">GitHub ↗</a>
      </header>

      <div className="market-heading">
        <div><h1>AIX <span>Synthetic market</span></h1>
          <p className="subtitle">{run ? `${number(run.agentCount)} traders · Seed ${run.seed}` : "Start a run to see simulated orders and trades."}</p></div>
        <span className="run-state" data-state={run?.status ?? "idle"}>
          {run ? (auto ? "Running" : statusLabels[run.status]) : "No active run"}
        </span>
      </div>

      {!online && <p className="message" role="status">Start the local Java server to use the dashboard. It will reconnect automatically.</p>}
      <section className="control" aria-label="Simulation controls">
        {!ready ? <form onSubmit={start}>
          <label>Scenario<select value={scenarioId} onChange={event => {
            const profile = event.target.value as keyof typeof profiles;
            setScenarioId(profile);
            setCount(String(profiles[profile]));
          }}><option value="aix-demo">AIX demo</option><option value="aix-500">AIX scale test</option></select></label>
          <label>Traders<input type="number" min="1" max="500" value={count} required onChange={event => setCount(event.target.value)} /></label>
          <label>Seed<input type="text" inputMode="text" pattern="0|-?[1-9][0-9]*" maxLength={20} value={seed} required
            onChange={event => setSeed(event.target.value)} /></label>
          <button className="primary" disabled={busy || !online}>Start run</button>
          {runId && (status === "STOPPED" || status === "COMPLETED") &&
            <button type="button" disabled={busy || !online} onClick={() => void action("Verifying journal…", async () => {
              const result = await marketRequest<Replay>(runId + "/replay-verifications", {});
              setReplay({ runId, result });
            })}>Verify replay</button>}
        </form> : <div className="advance-controls">
          <label>Events per step<input type="number" min="1" max="2000" value={events} disabled={busy}
            onChange={event => setEvents(event.target.value)} /></label>
          <button className="primary" disabled={!online || busy || !validStep(events)} onClick={() => advance(true)}>Run continuously</button>
          <button disabled={!online || busy || !validStep(events)} onClick={() => advance(false)}>Advance one step</button>
          {auto && <button onClick={() => {
            paused.current = true;
            setAuto(false);
            setPending("Pausing after this step…");
          }}>Pause</button>}
          <button disabled={!online || busy} onClick={() => void action("Sealing journal…", async () => {
            apply(await marketRequest<Market>(runId + "/stop", {}));
          })}>Stop run</button>
          <span className="feed">{online && streaming ? "Live updates" : "Checking for updates"}</span>
        </div>}
        <div className="feedback" aria-live="polite">
          {pending && <p>{pending}</p>}
          {error && <p className="error">{error}</p>}
          {!error && status === "FAILED" && <p className="error">This run failed. Start a new run to continue.</p>}
          {activeReplay && <p className="success">Replay verified · {number(activeReplay.journalCommands)} journaled commands</p>}
        </div>
      </section>

      <section className="metrics" aria-label="Market metrics">
        <div><span>Reference price</span><strong>{run ? number(run.referencePrice) : "—"}</strong><small>ticks</small></div>
        <div><span>Bid–ask spread</span><strong>{spread}</strong><small>ticks</small></div>
        <div><span>Trades</span><strong>{run ? number(run.tradeCount) : "—"}</strong><small>matched fills</small></div>
        <div><span>Virtual time</span><strong>{run ? seconds(run.simTimeNanos) : "—"}</strong><small>seconds</small></div>
      </section>

      <div className="market-grid">
        <section className="panel" aria-labelledby="book-title">
          <div className="panel-heading"><h2 id="book-title">Order book</h2><span>Top 12 price levels</span></div>
          <div className="book">
            <Book title="Bids" side="bid" levels={market?.book.bids ?? []} />
            <Book title="Asks" side="ask" levels={market?.book.asks ?? []} />
          </div>
        </section>
        <section className="panel" aria-labelledby="trades-title">
          <div className="panel-heading"><h2 id="trades-title">Recent trades</h2><span>Newest first</span></div>
          <div className="table-scroll"><table><thead><tr><th scope="col">Virtual time (s)</th><th scope="col">Price</th><th scope="col">Lots</th></tr></thead>
            <tbody>{market?.trades.items.length ? market.trades.items.toReversed().map(trade =>
              <tr key={trade.sequence}><td>{seconds(trade.simTimeNanos)}</td><td>{number(trade.price)}</td><td>{number(trade.quantity)}</td></tr>)
              : <tr><td className="empty" colSpan={3}>No trades yet</td></tr>}</tbody>
          </table></div>
        </section>
      </div>

      <section className="panel trader-panel" aria-labelledby="traders-title">
        <div className="panel-heading"><h2 id="traders-title">Traders</h2><span>Equity marked at the reference price</span></div>
        <div className="table-scroll"><table>
          <thead><tr>{["Trader", "Strategy", "Cash", "Reserved cash", "Shares", "Reserved shares", "Equity"].map(label =>
            <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{agents?.items.length ? agents.items.map(agent =>
            <tr key={agent.traderId}><td>#{agent.traderId}</td><td>{strategies[agent.strategy]}</td>
              {[agent.availableCash, agent.reservedCash, agent.availableShares, agent.reservedShares, agent.equity].map((value, index) =>
                <td key={index}>{number(value)}</td>)}</tr>) :
            <tr><td colSpan={7} className="empty">{!run ? "No traders yet" : agentError ? "Trader data unavailable" : "Loading traders…"}</td></tr>}</tbody>
        </table></div>
        {runId && <div className="pagination" aria-label="Trader pages">
          <button disabled={cursors.length === 1} onClick={() => setAgentPage({ runId, cursors: cursors.slice(0, -1) })}>Previous</button>
          <span>Page {cursors.length}</span>
          <button disabled={!agents?.nextCursor} onClick={() => {
            if (agents?.nextCursor) setAgentPage({ runId, cursors: [...cursors, agents.nextCursor] });
          }}>Next</button>
        </div>}
      </section>

      {run && <section className="run-details" aria-label="Run verification">
        <div><span>Simulation events</span><strong>{number(run.processedEvents)} / {number(run.maxEvents)}</strong>
          <progress value={percent} max={100} aria-label="Simulation progress" /></div>
        <div><span>Journaled commands</span><strong>{number(run.commandSequence)}</strong></div>
        <div><span>State hash</span><code>{run.stateHash}</code></div>
      </section>}
    </main>
  );
}

function validStep(value: string) {
  const count = Number(value);
  return Number.isInteger(count) && count >= 1 && count <= 2000;
}

function Book({ title, side, levels }: { title: string; side: string; levels: Level[] }) {
  const max = levels.reduce((largest, level) => BigInt(level.quantity) > largest ? BigInt(level.quantity) : largest, 1n);
  return <div className={`book-side ${side}`}>
    <h3>{title}</h3><table><thead><tr><th scope="col">Price</th><th scope="col">Lots</th></tr></thead>
      <tbody>{levels.length ? levels.map(level => <tr key={level.price}>
        <td>{number(level.price)}</td>
        <td style={{ backgroundSize: `${BigInt(level.quantity) * 100n / max}% 100%` }}>{number(level.quantity)}</td>
      </tr>) : <tr><td className="empty" colSpan={2}>No {title.toLowerCase()}</td></tr>}</tbody></table>
  </div>;
}
