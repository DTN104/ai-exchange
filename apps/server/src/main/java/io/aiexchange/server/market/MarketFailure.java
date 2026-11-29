package io.aiexchange.server.market;

import java.util.Map;

final class MarketFailure extends RuntimeException {
    record Body(String code, String message, Map<String, ?> details) {}
    final int status;
    final Body body;

    MarketFailure(int status, String code, String message) {
        this(status, code, message, Map.of());
    }

    MarketFailure(int status, String code, String message, Map<String, ?> details) {
        super(message);
        this.status = status;
        this.body = new Body(code, message, details);
    }
}
