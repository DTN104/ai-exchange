# AI Exchange

[![CI](https://github.com/DTN104/ai-exchange/actions/workflows/ci.yml/badge.svg)](https://github.com/DTN104/ai-exchange/actions/workflows/ci.yml)

An open-source market microstructure simulator built with Java and Next.js. The goal is a synthetic stock exchange with hundreds of strategy-driven traders, event sourcing and verifiable deterministic replay.

Run a local AIX market with up to 500 seeded traders. The dashboard shows matched trades, both sides of the order book, and trader balances while the simulation advances. Stop the run to verify the final state against its saved journal. See the [roadmap](docs/roadmap.md).

## Run the synthetic market

Requires Java 21. From the repository root:

```sh
./mvnw verify
mkdir -p data
./scripts/simulate.sh run scenarios/aix-demo.json 42 data/aix-demo.ndjson
./scripts/simulate.sh verify data/aix-demo.ndjson data/aix-demo-rerun.ndjson
```

The demo runs 300 traders for 10,000 virtual events. The first command prints the trade count, final state hash and event digest after checking state replay. The second reconstructs the scenario and seed from the journal and checks that a new run matches both hashes. Use a new output filename for each command. See the [simulation module](modules/simulation/README.md) and [synthetic profiles](scenarios/README.md).

## Start the market dashboard

Requires **Java 21** and **Node.js 22.23+ (22.x)** with npm. macOS ARM64 and Linux are supported. No global Maven, Docker, database, market feed, LLM key or paid service is needed. The first build downloads dependencies.

```sh
git clone https://github.com/DTN104/ai-exchange.git
cd ai-exchange
./mvnw verify
java -Xmx512m -jar apps/server/target/server-0.1.0.jar
```

In a second terminal, from the repository root:

```sh
cd apps/dashboard
npm ci
npm run dev
```

Open [the local dashboard](http://127.0.0.1:3000). Both processes bind to localhost. Choose a scenario, set the trader count and seed, and select **Start run**. Use **Advance one step** or **Run continuously** to process events. **Pause** waits for the current batch to finish. **Stop run** seals the journal so that **Verify replay** can compare it with the final state. The 300-trader demo runs for 10,000 events and the scale profile runs for 100,000 events.

The dashboard reads port 8080 via a same-origin route and switches to periodic checks when the event stream disconnects. Use `npm run build` and `npm start` in place of `npm run dev` for a production build.

The 512 MiB Java heap cap limits the heap only. The headless simulator and the web server are separate entry points.

## Verify the project

From the repository root:

```sh
./mvnw verify
npm --prefix apps/dashboard ci
npm --prefix apps/dashboard test
npm --prefix apps/dashboard run lint
npm --prefix apps/dashboard run typecheck
npm --prefix apps/dashboard run api:lint
npm --prefix apps/dashboard run build
node scripts/smoke.mjs
node --test scripts/smoke-signals.test.mjs
```

Stop any existing local servers before the smoke test. It needs ports 3000 and 8080 free, starts the production servers, walks a real market through the Next.js proxy and SSE, verifies journal replay and tests recovery after a backend restart. It stops its own servers and cleans up its temporary journals. Use `node scripts/smoke.mjs --profile` to run the 500-trader connected profile as well. Java integration tests use random ports.

## Repository layout

| Path | Responsibility | Implemented now |
| --- | --- | --- |
| `apps/server` | Spring Boot HTTP adapter | Run controls, paginated market views, SSE and replay verification |
| `apps/dashboard` | Next.js interface | Live AIX market and trader inspection |
| `modules/exchange-core` | Matching, risk and state reducers | In-memory Java library; [rules and example](modules/exchange-core/README.md) |
| `modules/journal` | Event storage and replay | Locked journal, checksums, offline replay; [format and example](modules/journal/README.md) |
| `modules/simulation` | Virtual time and seeded strategies | Four trader strategies and a [headless CLI](modules/simulation/README.md) |
| `api/openapi.yaml` | Authoritative HTTP contract | Local market and status endpoints |
| `scenarios` | Synthetic experiment configurations | Versioned [300- and 500-trader profiles](scenarios/README.md) |

Core modules will remain independent of Spring, HTTP and databases. Dependency versions are pinned: Spring Boot 4.1.2, Maven 3.9.16 (Wrapper 3.3.4), Next.js 16.4.5, React 19.3.1 and TypeScript 5.9.3. Maven distribution downloads are verified against a pinned SHA-256 checksum, derived after checking the published SHA-512.

## API

The [OpenAPI contract](api/openapi.yaml) describes run creation, bounded advance calls, stop and replay, and book, trades, agents and SSE. Status reports `stage: market` and `simulationAvailable: true` when the Java service is available.

The running server keeps projections for eight recent runs and up to 500 recent trades per run. It stores complete journals under `data/market-runs/` by default. After a Java restart, the web session starts with an empty list. Existing journals can still be checked with the CLI, and a sealed run that reached its scenario limit can be reproduced from its saved configuration and seed. The web server is designed for local use.

## Design and research

- [MVP architecture](docs/superpowers/specs/2026-10-19-ai-exchange-design.md)
- [ABIDES, Bristol Stock Exchange and exchange-core: comparison and verified licenses](docs/research/2026-10-19-market-simulators.md)
- [Scaffold implementation plan](docs/superpowers/plans/2026-11-04-ai-exchange-scaffold.md)
- [Matching/risk implementation plan](docs/superpowers/plans/2026-11-04-matching-risk.md)
- [Journal/replay implementation plan](docs/superpowers/plans/2026-11-04-journal-replay.md)
- [Trader simulation implementation plan](docs/superpowers/plans/2026-11-12-trader-simulation.md)
- [Market dashboard implementation plan](docs/superpowers/plans/2026-11-29-market-dashboard.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

This is a synthetic-market engineering project. It does not reproduce HOSE rules, predict real stock prices or provide a real-money trading venue. Strategy-driven agents do not require machine learning or a paid model API.

## License

[Apache License 2.0](LICENSE). Research references and dependencies retain their own licenses. No code from ABIDES, BSE or exchange-core has been copied or ported into this scaffold.
