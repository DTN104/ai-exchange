package io.aiexchange.server.market;

import io.aiexchange.journal.JournalReplay;
import io.aiexchange.simulation.Scenario;
import io.aiexchange.simulation.SimulationRun;
import jakarta.annotation.PreDestroy;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Service;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@Service
final class MarketRuns {
    private static final int RUN_HISTORY = 8;
    private static final int TRADE_HISTORY = 500;
    private static final long PUBLISH_INTERVAL = TimeUnit.MILLISECONDS.toNanos(200);
    private static final org.slf4j.Logger LOG = LoggerFactory.getLogger(MarketRuns.class);

    record Replay(boolean verified, boolean sealed, String stateHash, String eventDigest,
                  String journalCommands, String journalBytes) {}

    private final Path directory;
    private final ExecutorService owner = Executors.newSingleThreadExecutor(Thread.ofPlatform()
            .daemon(true).name("aix-market").factory());
    private final Object admission = new Object();
    private boolean busy;
    private boolean stopping;
    private volatile List<MarketView> history = List.of();
    private Active active;
    private long revision;

    MarketRuns(@Value("${aiexchange.journal-directory:data/market-runs}") String directory) {
        this.directory = Path.of(directory);
    }

    MarketView current() {
        var snapshot = history;
        return snapshot.isEmpty() ? null : snapshot.getFirst();
    }

    MarketView find(UUID id) {
        return history.stream().filter(view -> view.run().runId().equals(id)).findFirst()
                .orElseThrow(() -> new MarketFailure(404, "RUN_NOT_FOUND", "This run is no longer available in this server session."));
    }

    MarketView create(String scenarioId, long seed, Integer agentCount) {
        return mutate(() -> {
            if (active != null) throw conflict("Stop the active run before starting a new one.");
            var scenario = loadScenario(scenarioId, agentCount);
            var id = UUID.randomUUID();
            var buffer = new ArrayDeque<MarketView.Trade>();
            Files.createDirectories(directory);
            var run = SimulationRun.create(path(id), id.toString(), scenario, seed, trade -> {
                if (buffer.size() == TRADE_HISTORY) buffer.removeFirst();
                buffer.addLast(MarketView.trade(trade));
            });
            var created = new Active(id, scenarioId, seed, scenario.maxEvents(), run, buffer);
            try {
                var view = publish(created, "READY");
                active = created;
                return view;
            } catch (IOException | RuntimeException failure) {
                try { run.close(); } catch (IOException close) { failure.addSuppressed(close); }
                throw failure;
            }
        });
    }

    MarketView advance(UUID id, int events) {
        return mutate(() -> {
            var session = requireActive(id);
            try {
                long lastProjection = System.nanoTime();
                for (int remaining = events; remaining > 0;) {
                    int batch = Math.min(remaining, 100);
                    var progress = session.run.advance(batch);
                    remaining -= batch;
                    if (progress.status() == SimulationRun.Status.EVENT_LIMIT) {
                        return finish(session, "COMPLETED");
                    }
                    if (remaining == 0) break;
                    long now = System.nanoTime();
                    if (now - lastProjection >= PUBLISH_INTERVAL) {
                        publish(session, "READY");
                        lastProjection = now;
                    }
                }
                return publish(session, "READY");
            } catch (IOException | RuntimeException failure) {
                fail(session, failure);
                throw failure;
            }
        });
    }

    MarketView stop(UUID id) {
        return mutate(() -> {
            var session = requireActive(id);
            try {
                return finish(session, "STOPPED");
            } catch (IOException | RuntimeException failure) {
                fail(session, failure);
                throw failure;
            }
        });
    }

    Replay verify(UUID id) {
        return mutate(() -> {
            var view = find(id);
            if (!List.of("STOPPED", "COMPLETED").contains(view.run().status()))
                throw conflict("Stop the run before verifying its sealed journal.");
            try {
                var report = JournalReplay.read(path(id));
                if (!report.sealed() || !id.toString().equals(report.manifest().runId())
                        || !report.stateHash().equals(view.run().stateHash()))
                    throw new MarketFailure(422, "REPLAY_MISMATCH", "Replay differs from the final market state.");
                return new Replay(true, true, report.stateHash(), report.eventDigest(),
                        MarketView.decimal(report.journalCommands()), MarketView.decimal(report.journalBytes()));
            } catch (java.nio.file.FileSystemException error) {
                throw error;
            } catch (IOException invalid) {
                LOG.warn("Replay verification failed for {}", id, invalid);
                throw new MarketFailure(422, "INVALID_JOURNAL", "The journal could not be validated.");
            }
        });
    }

    private MarketView finish(Active session, String status) throws IOException {
        session.run.close();
        var view = publish(session, status);
        active = null;
        return view;
    }

    private void fail(Active session, Exception failure) {
        active = null;
        try { session.run.close(); } catch (IOException close) { failure.addSuppressed(close); }
        try { publish(session, "FAILED"); } catch (IOException | RuntimeException projection) {
            failure.addSuppressed(projection);
            var previous = current();
            if (previous != null && previous.run().runId().equals(session.id)) {
                var run = previous.run();
                remember(new MarketView(new MarketView.Run(run.runId(), run.scenarioId(), run.seed(), "FAILED",
                        MarketView.decimal(++revision), run.commandSequence(), run.eventSequence(), run.processedEvents(),
                        run.maxEvents(), run.simTimeNanos(), run.referencePrice(), run.tradeCount(), run.agentCount(),
                        run.stateHash()), previous.bids(), previous.asks(), previous.recent(), previous.traders()));
            }
        }
    }

    private MarketView publish(Active session, String status) throws IOException {
        var view = MarketView.capture(session.id, session.scenario, session.seed, session.maxEvents, ++revision,
                status, session.run.progress(), session.run.snapshot(), List.copyOf(session.trades));
        remember(view);
        return view;
    }

    private void remember(MarketView view) {
        var next = new ArrayList<MarketView>(RUN_HISTORY);
        next.add(view);
        history.stream().filter(old -> !old.run().runId().equals(view.run().runId()))
                .limit(RUN_HISTORY - 1L).forEach(next::add);
        history = List.copyOf(next);
    }

    private Active requireActive(UUID id) {
        find(id);
        if (active == null || !active.id.equals(id)) throw conflict("This run has already ended.");
        return active;
    }

    private Path path(UUID id) { return directory.resolve(id + ".ndjson"); }

    private static Scenario loadScenario(String id, Integer count) throws IOException {
        if (!id.equals("aix-demo") && !id.equals("aix-500"))
            throw new MarketFailure(422, "UNKNOWN_SCENARIO", "Choose aix-demo or aix-500.");
        try (var input = new ClassPathResource("scenarios/" + id + ".json").getInputStream()) {
            var scenario = Scenario.load(input);
            if (count == null) return scenario;
            var parameters = new HashMap<>(scenario.parameters());
            parameters.put("agentCount", count.longValue());
            return Scenario.fromParameters(parameters);
        }
    }

    private static MarketFailure conflict(String message) { return new MarketFailure(409, "RUN_CONFLICT", message); }

    private <T> T mutate(Callable<T> operation) {
        java.util.concurrent.Future<T> task;
        synchronized (admission) {
            if (stopping) throw new MarketFailure(503, "SERVER_STOPPING", "The server is shutting down.");
            if (busy) throw conflict("Another run action is in progress.");
            busy = true;
            task = owner.submit(() -> {
                try { return operation.call(); }
                finally { synchronized (admission) { busy = false; } }
            });
        }
        try {
            return task.get();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new MarketFailure(503, "REQUEST_INTERRUPTED", "The action may still be in progress. Refresh the run.");
        } catch (ExecutionException failed) {
            if (failed.getCause() instanceof MarketFailure expected) throw expected;
            LOG.error("Market action failed", failed.getCause());
            throw new MarketFailure(503, "RUN_FAILURE", "The market action failed. Check the run and server logs.");
        }
    }

    @PreDestroy void shutdown() {
        synchronized (admission) {
            stopping = true;
            owner.submit(() -> {
                if (active != null) {
                    try { active.run.close(); }
                    catch (IOException failure) { LOG.warn("Could not close market journal", failure); }
                }
            });
            owner.shutdown();
        }
        try {
            if (!owner.awaitTermination(15, TimeUnit.SECONDS)) owner.shutdownNow();
        } catch (InterruptedException interrupted) {
            owner.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }

    private record Active(UUID id, String scenario, long seed, long maxEvents,
                          SimulationRun run, ArrayDeque<MarketView.Trade> trades) {}
}
