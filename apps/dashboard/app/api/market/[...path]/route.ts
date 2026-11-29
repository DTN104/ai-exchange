import { backendUrl } from "../../../../lib/market";

const readPath = /^(?:current|[a-f0-9-]{36}(?:\/(?:market|book|trades|agents|events))?)$/;
const writePath = /^(?:create|[a-f0-9-]{36}\/(?:advance|stop|replay-verifications))$/;
type Context = { params: Promise<{ path: string[] }> };

function error(status: number, code: string, message: string) {
  return Response.json({ code, message, details: {} }, { status, headers: { "cache-control": "no-store" } });
}

async function forward(request: Request, { params }: Context) {
  const path = (await params).path.join("/");
  const write = request.method === "POST";
  if (!(write ? writePath : readPath).test(path)) return error(404, "NOT_FOUND", "Unknown market endpoint.");
  const host = request.headers.get("host");
  if (!host || !/^(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?$/i.test(host) ||
      (write && request.headers.get("origin") !== "http://" + host)) {
    return error(403, "LOCAL_ONLY", "Open the dashboard at its local address.");
  }

  let body: Buffer | undefined;
  if (write) {
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return error(415, "JSON_REQUIRED", "Send an application/json request body.");
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4096) {
          void reader.cancel().catch(() => {});
          return error(413, "BODY_TOO_LARGE", "Request body exceeds 4096 bytes.");
        }
        chunks.push(value);
      }
    }
    body = Buffer.concat(chunks, bytes);
  }

  const streaming = path.endsWith("/events");
  const query = new URL(request.url).search;
  const endpoint = path === "create" ? "/runs" : "/runs/" + path;
  try {
    const upstream = await fetch(backendUrl + endpoint + query, {
      method: request.method,
      headers: write ? { "content-type": "application/json" } : undefined,
      body: body ? new Uint8Array(body) : undefined,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(write ? 120_000 : streaming ? 35_000 : 5_000)]),
      redirect: "error",
      cache: "no-store",
    });
    const headers = new Headers({
      "content-type": upstream.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store, no-transform",
    });
    const location = upstream.headers.get("location");
    if (location?.startsWith("/api/v1/runs/")) headers.set("location", location.replace("/api/v1/runs/", "/api/market/"));
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return error(503, "BACKEND_UNAVAILABLE", write
      ? "The server did not confirm the action. Check the current run before trying again."
      : "The Java server is unavailable.");
  }
}

export { forward as GET, forward as POST };
