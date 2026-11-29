package io.aiexchange.server.market;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.core.json.JsonFactory;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@RestController
@RequestMapping("/api/v1/runs")
final class MarketController {
    private static final int MAX_BODY = 4096;
    private static final int MAX_ADVANCE = 2000;
    private static final JsonMapper JSON = JsonMapper.builder(JsonFactory.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build())
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private final MarketRuns runs;
    private final Semaphore subscribers = new Semaphore(8);

    MarketController(MarketRuns runs) { this.runs = runs; }

    @GetMapping("/current")
    MarketView.Current current() {
        var current = runs.current();
        return new MarketView.Current(current == null ? null : current.overview());
    }

    @PostMapping
    ResponseEntity<MarketView.Overview> create(HttpServletRequest request) throws IOException {
        var json = body(request, "scenarioId", "seed", "agentCount");
        long seed = decimal(text(json, "seed"));
        Integer count = json.has("agentCount") ? integer(json, "agentCount", 500) : null;
        var view = runs.create(text(json, "scenarioId"), seed, count);
        return ResponseEntity.created(URI.create("/api/v1/runs/" + view.run().runId())).body(view.overview());
    }

    @GetMapping("/{runId}")
    MarketView.Run summary(@PathVariable String runId) { return view(runId).run(); }

    @GetMapping("/{runId}/market")
    MarketView.Overview market(@PathVariable String runId) { return view(runId).overview(); }

    @PostMapping("/{runId}/advance")
    MarketView.Overview advance(@PathVariable String runId, HttpServletRequest request) throws IOException {
        return runs.advance(id(runId), integer(body(request, "events"), "events", MAX_ADVANCE)).overview();
    }

    @PostMapping("/{runId}/stop")
    MarketView.Overview stop(@PathVariable String runId, HttpServletRequest request) throws IOException {
        body(request);
        return runs.stop(id(runId)).overview();
    }

    @PostMapping("/{runId}/replay-verifications")
    MarketRuns.Replay replay(@PathVariable String runId, HttpServletRequest request) throws IOException {
        body(request);
        return runs.verify(id(runId));
    }

    @GetMapping("/{runId}/book")
    MarketView.Book book(@PathVariable String runId, @RequestParam(defaultValue = "AIX") String symbol,
                         @RequestParam(defaultValue = "20") String depth) {
        if (!symbol.equals("AIX")) throw range("symbol must be AIX.");
        return view(runId).book(bounded(decimal(depth), "depth", 100));
    }

    @GetMapping("/{runId}/trades")
    MarketView.Trades trades(@PathVariable String runId, @RequestParam(required = false) String afterSequence,
                             @RequestParam(defaultValue = "50") String limit) {
        return view(runId).trades(afterSequence == null ? null : cursor(afterSequence),
                bounded(decimal(limit), "limit", 500));
    }

    @GetMapping("/{runId}/agents")
    MarketView.Agents agents(@PathVariable String runId, @RequestParam(defaultValue = "0") String cursor,
                             @RequestParam(defaultValue = "50") String limit) {
        return view(runId).agents(cursor(cursor), bounded(decimal(limit), "limit", 500));
    }

    @GetMapping("/{runId}/events")
    void events(@PathVariable String runId, HttpServletResponse response) {
        var id = id(runId);
        var first = runs.find(id);
        if (!subscribers.tryAcquire()) throw new MarketFailure(503, "STREAM_LIMIT", "All market streams are in use.");
        try {
            response.setContentType("text/event-stream");
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setHeader("Cache-Control", "no-cache, no-transform");
            response.setHeader("X-Accel-Buffering", "no");
            var output = response.getOutputStream();
            String sent = null;
            for (int tick = 0; tick < 150; tick++) {
                var view = tick == 0 ? first : runs.find(id);
                var revision = view.run().revision();
                if (!revision.equals(sent)) {
                    String data = JSON.writeValueAsString(view.overview());
                    output.write(("id: " + revision + "\nevent: market\ndata: " + data + "\n\n").getBytes(StandardCharsets.UTF_8));
                    output.flush();
                    sent = revision;
                } else if (tick % 10 == 0) {
                    output.write(": keepalive\n\n".getBytes(StandardCharsets.UTF_8));
                    output.flush();
                }
                if (!view.run().status().equals("READY")) break;
                TimeUnit.MILLISECONDS.sleep(200);
            }
        } catch (IOException | MarketFailure disconnected) {
            // A disconnected subscriber or an evicted run ends only this stream.
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
        } finally {
            subscribers.release();
        }
    }

    @ExceptionHandler(MarketFailure.class)
    ResponseEntity<MarketFailure.Body> fail(MarketFailure failure) {
        return ResponseEntity.status(failure.status).body(failure.body);
    }

    private MarketView view(String runId) { return runs.find(id(runId)); }

    private static UUID id(String value) {
        try {
            var id = UUID.fromString(value);
            if (id.toString().equals(value)) return id;
        } catch (IllegalArgumentException ignored) {}
        throw malformed("Invalid run ID.");
    }

    private static JsonNode body(HttpServletRequest request, String... allowed) throws IOException {
        String contentType = request.getContentType();
        if (contentType == null || !contentType.split(";", 2)[0].strip().equalsIgnoreCase("application/json"))
            throw new MarketFailure(415, "JSON_REQUIRED", "Send an application/json request body.");
        if (request.getContentLengthLong() > MAX_BODY) throw bodyLimit();
        byte[] bytes = request.getInputStream().readNBytes(MAX_BODY + 1);
        if (bytes.length > MAX_BODY) throw bodyLimit();
        try {
            var json = JSON.readTree(bytes);
            if (json != null && json.isObject() && java.util.Set.of(allowed).containsAll(json.propertyNames())) return json;
        } catch (tools.jackson.core.JacksonException ignored) {}
        throw malformed("Expected a JSON object with only the documented fields.");
    }

    private static String text(JsonNode json, String field) {
        if (json.path(field).isString()) return json.path(field).asString();
        throw malformed(field + " must be a string.");
    }

    private static int integer(JsonNode json, String field, int maximum) {
        var value = json.path(field);
        if (!value.isIntegralNumber()) throw malformed(field + " must be an integer.");
        if (!value.canConvertToLong()) throw range(field + " is outside the supported range.");
        return bounded(value.asLong(), field, maximum);
    }

    private static int bounded(long value, String field, int maximum) {
        if (value < 1 || value > maximum) throw range(field + " must be between 1 and " + maximum + ".");
        return (int) value;
    }

    private static long cursor(String value) {
        long cursor = decimal(value);
        if (cursor < 0) throw range("Cursor must be nonnegative.");
        return cursor;
    }

    private static long decimal(String value) {
        try {
            long result = Long.parseLong(value);
            if (Long.toString(result).equals(value)) return result;
        } catch (NumberFormatException ignored) {}
        throw malformed("Expected a signed 64-bit decimal string.");
    }

    private static MarketFailure malformed(String message) { return new MarketFailure(400, "INVALID_REQUEST", message); }
    private static MarketFailure range(String message) { return new MarketFailure(422, "OUT_OF_RANGE", message); }
    private static MarketFailure bodyLimit() { return new MarketFailure(413, "BODY_TOO_LARGE", "Request body exceeds 4096 bytes."); }
}
