# Connected market verification

The 500-trader profile ran on a MacBook Pro with Apple M2 Pro, 32 GiB RAM and macOS ARM64. It used Java 21.0.10, Node 22.23.5, the production Next.js build, a 512 MiB Java heap limit and seed 42. The smoke runner submitted advances of 2,000 events through the Next.js proxy with a concurrent SSE consumer.

| Measure | Result |
| --- | ---: |
| Processed simulation events | 100,000 |
| Journaled commands | 59,163 |
| Matched trades | 25,016 |
| SSE snapshots received | 389 |
| Elapsed time from create to terminal response | 96.64 s |
| Sampled peak Java RSS | 407.5 MiB |
| Sampled peak Next.js process-tree RSS | 144.4 MiB |
| Sealed journal | 44,809,350 bytes (42.73 MiB) |

RSS was sampled every 500 ms while both servers were running, including the replay check. Elapsed time excludes service startup and replay verification. The SSE snapshot count depends on timing and may vary across runs. The profile uses an HTTP client for the measurements, so browser memory is outside the reported RSS.

Saved-event replay through the web API matched the final state hash and the milestone D event digest:

- State hash `151a962df62b2107d1f8e22fef056bbe50185ef91416d760001ea2407e72aa20`
- Event digest `c15e6d6b7831c6404ade3e50c1d6503aaaa6aaa8e6247641b85165cf00d749a1`

Reproduce with Java 21 and Node 22 from the repository root:

```sh
./mvnw verify
npm --prefix apps/dashboard ci
npm --prefix apps/dashboard run build
node scripts/smoke.mjs --profile
```

The default smoke test checks real create, advance, trader pagination, SSE reconnect, stop, saved-event replay and offline recovery. The profile adds automatic completion at the 500-trader event limit. Both use temporary journals.

A live Chromium session exercised start, advance, trader pagination, continuous run, pause, stop and replay on the production build. At 390 px viewport width, the page remained within the viewport and received newer data by polling with the SSE endpoint deliberately blocked.
