# Market dashboard implementation plan

Implement milestone E from the [MVP design](../specs/2026-10-19-ai-exchange-design.md). Keep OpenAPI authoritative. Build and test the full flow in an isolated branch based on trader-simulation.

1. Define the HTTP contract for run lifecycle, projections, event streaming and sealed journal verification. Use decimal strings for 64-bit values and money.
2. Add an owner thread with a single admitted mutation and immutable projections. Retain the latest eight runs in the running server and up to 500 recent trades per run. Keep journal files on disk. Send full, bounded SSE snapshots with polling fallback.
3. Build a local dashboard with run controls, best bids and asks, recent trades, and a paged trader table. Use the existing warm neutral palette for the market views. Keep writes behind the same-origin Next.js route.
4. Verify the live Spring and Next.js flow, including reconnect and saved-event replay. Run the 500-trader profile through the web endpoints on the Mac and record elapsed time, memory and journal size.
