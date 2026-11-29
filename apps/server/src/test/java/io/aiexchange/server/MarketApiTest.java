package io.aiexchange.server;

import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class MarketApiTest {
    @TempDir static Path directory;
    @LocalServerPort int port;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final JsonMapper json = new JsonMapper();

    @DynamicPropertySource static void config(DynamicPropertyRegistry properties) {
        properties.add("aiexchange.journal-directory", () -> directory.toString());
    }

    @Test void journalsCommittedMarketAndReplaysTheStoppedSnapshot() throws Exception {
        assertTrue(json.readTree(get("/current").body()).get("market").isNull());
        var created = post("", """
                {"scenarioId":"aix-demo","seed":"-9223372036854775808","agentCount":8}
                """);
        assertEquals(201, created.statusCode(), created.body());
        var run = json.readTree(created.body()).get("run");
        assertEquals("-9223372036854775808", run.get("seed").asString());
        assertEquals(8, run.get("agentCount").asInt());
        var location = created.headers().firstValue("location").orElseThrow();
        assertEquals("/api/v1/runs/" + run.get("runId").asString(), location);
        var id = "/" + run.get("runId").asString();

        assertEquals(409, post("", """
                {"scenarioId":"aix-demo","seed":"42"}
                """).statusCode());
        assertEquals(409, post(id + "/replay-verifications", "{}").statusCode());
        assertEquals(422, post(id + "/advance", "{\"events\":2001}").statusCode());
        assertEquals(404, get("/00000000-0000-0000-0000-000000000000").statusCode());

        var advanced = post(id + "/advance", "{\"events\":1000}");
        assertEquals(200, advanced.statusCode(), advanced.body());
        var view = json.readTree(advanced.body());
        assertEquals("1000", view.get("run").get("processedEvents").asString());
        assertTrue(Long.parseLong(view.get("run").get("tradeCount").asString()) > 0);
        var book = json.readTree(get(id + "/book?depth=1").body());
        for (String side : java.util.List.of("bids", "asks")) {
            var levels = view.get("book").get(side);
            assertEquals(Math.min(1, levels.size()), book.get(side).size());
            if (!levels.isEmpty()) assertEquals(levels.get(0), book.get(side).get(0));
        }
        assertEquals(view.get("run").get("revision"), book.get("revision"));

        var page = json.readTree(get(id + "/agents?limit=2&cursor=2").body());
        assertEquals("3", page.get("items").get(0).get("traderId").asString());
        assertEquals("MOMENTUM", page.get("items").get(0).get("strategy").asString());
        assertEquals("4", page.get("nextCursor").asString());
        var trades = json.readTree(get(id + "/trades?afterSequence=0&limit=1").body());
        assertEquals(1, trades.get("items").size());
        assertEquals(trades.get("oldestRetainedSequence"), trades.get("items").get(0).get("sequence"));

        var stopped = post(id + "/stop", "{}");
        assertEquals(200, stopped.statusCode());
        var finalRun = json.readTree(stopped.body()).get("run");
        assertEquals("STOPPED", finalRun.get("status").asString());
        var stream = client.send(request(id + "/events").GET().build(), HttpResponse.BodyHandlers.ofInputStream());
        assertEquals(200, stream.statusCode());
        try (InputStream body = stream.body()) {
            var frame = new String(body.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            assertTrue(frame.startsWith("id: " + finalRun.get("revision").asString() + "\nevent: market\n"));
            assertEquals(finalRun, json.readTree(frame.lines().filter(line -> line.startsWith("data: ")).findFirst()
                    .orElseThrow().substring(6)).get("run"));
        }
        var recorded = post(id + "/replay-verifications", "{}");
        assertEquals(200, recorded.statusCode(), recorded.body());
        var replay = json.readTree(recorded.body());
        assertEquals(finalRun.get("stateHash"), replay.get("stateHash"));
        assertEquals(finalRun.get("commandSequence"), replay.get("journalCommands"));
        assertTrue(replay.get("sealed").asBoolean());
        assertEquals(409, post(id + "/advance", "{\"events\":1}").statusCode());
    }

    @Test void validatesRequestsBeforeChangingTheRun() throws Exception {
        var origin = request("").header("Origin", "http://example.invalid").header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString("{}")).build();
        assertEquals(403, client.send(origin, HttpResponse.BodyHandlers.ofString()).statusCode());
        var text = request("").header("Content-Type", "text/plain").POST(HttpRequest.BodyPublishers.ofString("{}")).build();
        assertEquals(415, client.send(text, HttpResponse.BodyHandlers.ofString()).statusCode());
        assertEquals(413, post("", " ".repeat(4097)).statusCode());
        assertEquals(400, post("", "{\"seed\":\"1\",\"seed\":\"2\"}").statusCode());
        assertEquals(400, post("", "{\"seed\":\"9223372036854775808\",\"scenarioId\":\"aix-demo\"}").statusCode());
        assertEquals(422, post("", "{\"seed\":\"42\",\"scenarioId\":\"missing\"}").statusCode());
    }

    private HttpResponse<String> get(String path) throws Exception {
        return client.send(request(path).GET().build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> post(String path, String body) throws Exception {
        return client.send(request(path).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body)).build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/v1/runs" + path))
                .timeout(Duration.ofSeconds(10));
    }
}
