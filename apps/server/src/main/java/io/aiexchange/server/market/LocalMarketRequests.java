package io.aiexchange.server.market;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.regex.Pattern;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
final class LocalMarketRequests extends OncePerRequestFilter {
    private static final Pattern LOOPBACK = Pattern.compile("(127\\.0\\.0\\.1|localhost)(:[0-9]{1,5})?",
            Pattern.CASE_INSENSITIVE);

    @Override protected boolean shouldNotFilter(HttpServletRequest request) {
        var path = request.getServletPath();
        return !path.equals("/api/v1/runs") && !path.startsWith("/api/v1/runs/");
    }

    @Override protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                              FilterChain chain) throws ServletException, IOException {
        var host = request.getHeader("Host");
        var origin = request.getHeader("Origin");
        response.setHeader("Cache-Control", "no-store");
        if (host == null || !LOOPBACK.matcher(host).matches()
                || (origin != null && !origin.equalsIgnoreCase("http://" + host))) {
            response.setStatus(403);
            response.setContentType("application/json");
            response.getWriter().write("{\"code\":\"LOCAL_ONLY\",\"message\":\"Use the local market address.\",\"details\":{}}");
            return;
        }
        chain.doFilter(request, response);
    }
}
