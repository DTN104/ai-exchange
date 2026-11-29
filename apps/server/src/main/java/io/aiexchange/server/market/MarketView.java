package io.aiexchange.server.market;

import io.aiexchange.core.Exchange;
import io.aiexchange.core.ExchangeSnapshot;
import io.aiexchange.journal.JournalReplay;
import io.aiexchange.simulation.SimulationRun;
import java.io.IOException;
import java.math.BigInteger;
import java.util.List;
import java.util.UUID;

record MarketView(Run run, List<Level> bids, List<Level> asks, List<Trade> recent, List<Agent> traders) {
    record Run(UUID runId, String scenarioId, String seed, String status, String revision,
               String commandSequence, String eventSequence, String processedEvents, String maxEvents,
               String simTimeNanos, String referencePrice, String tradeCount, int agentCount, String stateHash) {}
    record Level(String price, String quantity, int orders) {}
    record Trade(String sequence, String simTimeNanos, String price, String quantity,
                 String makerOrderId, String takerOrderId) {}
    record Agent(String traderId, String strategy, String availableCash, String reservedCash,
                 String availableShares, String reservedShares, String equity) {}
    record Book(String symbol, String revision, List<Level> bids, List<Level> asks) {}
    record Trades(String revision, String oldestRetainedSequence, List<Trade> items) {}
    record Agents(String revision, String referencePrice, String nextCursor, List<Agent> items) {}
    record Overview(Run run, Book book, Trades trades, Agents agents) {}
    record Current(Overview market) {}

    static MarketView capture(UUID id, String scenario, long seed, long maxEvents, long revision, String status,
                              SimulationRun.Progress progress, ExchangeSnapshot snapshot, List<Trade> trades)
            throws IOException {
        var summary = new Run(id, scenario, decimal(seed), status, decimal(revision),
                decimal(snapshot.commandSequence()), decimal(snapshot.eventSequence()), decimal(progress.processedEvents()),
                decimal(maxEvents), decimal(progress.simTimeNanos()), decimal(progress.referencePrice()),
                decimal(progress.tradeCount()), snapshot.accounts().size(), JournalReplay.stateHash(snapshot));
        return new MarketView(summary, levels(snapshot.bids()), levels(snapshot.asks()), trades,
                snapshot.accounts().stream().map(account -> agent(account, progress.referencePrice())).toList());
    }

    private static List<Level> levels(List<ExchangeSnapshot.PriceLevel> levels) {
        return levels.stream().limit(100)
                .map(level -> new Level(decimal(level.price()), decimal(level.quantity()), level.orders().size())).toList();
    }

    static Trade trade(SimulationRun.Trade trade) {
        var fill = trade.fill();
        return new Trade(decimal(trade.sequence()), decimal(trade.simTimeNanos()), decimal(fill.price()),
                decimal(fill.quantity()), decimal(fill.makerOrderId()), decimal(fill.takerOrderId()));
    }

    private static Agent agent(ExchangeSnapshot.AccountView account, long reference) {
        long cash = account.availableCash() + account.reservedCash();
        long shares = account.availableShares() + account.reservedShares();
        var equity = BigInteger.valueOf(shares).multiply(BigInteger.valueOf(reference)).add(BigInteger.valueOf(cash));
        return new Agent(decimal(account.traderId()), SimulationRun.strategyFor(account.traderId()),
                decimal(account.availableCash()), decimal(account.reservedCash()), decimal(account.availableShares()),
                decimal(account.reservedShares()), equity.toString());
    }

    Book book(int depth) {
        return new Book(Exchange.SYMBOL, run.revision(), first(bids, depth), first(asks, depth));
    }

    Trades trades(Long after, int limit) {
        var oldest = recent.isEmpty() ? null : recent.getFirst().sequence();
        var page = after == null ? recent.subList(Math.max(0, recent.size() - limit), recent.size())
                : recent.stream().filter(trade -> Long.parseLong(trade.sequence()) > after).limit(limit).toList();
        return new Trades(run.revision(), oldest, page);
    }

    Agents agents(long cursor, int limit) {
        int start = (int) Math.min(cursor, traders.size());
        int end = Math.min(start + limit, traders.size());
        return new Agents(run.revision(), run.referencePrice(), end < traders.size() ? decimal(end) : null,
                traders.subList(start, end));
    }

    Overview overview() {
        return new Overview(run, book(12), trades(null, 20), agents(0, 15));
    }

    private static <T> List<T> first(List<T> items, int limit) {
        return items.subList(0, Math.min(items.size(), limit));
    }

    static String decimal(long value) { return Long.toString(value); }
}
