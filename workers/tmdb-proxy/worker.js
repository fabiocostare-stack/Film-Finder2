const TMDB_API_BASE = "https://api.themoviedb.org/3";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== "GET") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    if (!env.TMDB_API_KEY) {
      return new Response(
        JSON.stringify({ error: "TMDB_API_KEY secret non configurata sul Worker" }),
        {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        },
      );
    }

    const incomingUrl = new URL(request.url);
    const tmdbPath = incomingUrl.pathname;

    // Consente solo gli endpoint TMDB v3 usati dall'app (niente richieste arbitrarie)
    const allowedPrefixes = [
      "/movie/",
      "/search/",
      "/discover/",
      "/watch/",
      "/person/",
    ];
    if (!allowedPrefixes.some((prefix) => tmdbPath.startsWith(prefix))) {
      return new Response(JSON.stringify({ error: "Endpoint non consentito" }), {
        status: 403,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    const targetUrl = new URL(`${TMDB_API_BASE}${tmdbPath}`);
    incomingUrl.searchParams.forEach((value, key) => {
      if (key.toLowerCase() !== "api_key") {
        targetUrl.searchParams.set(key, value);
      }
    });
    targetUrl.searchParams.set("api_key", env.TMDB_API_KEY);

    // Cache edge Cloudflare per velocizzare le risposte e risparmiare chiamate a TMDB
    const cache = caches.default;
    const cacheKey = new Request(incomingUrl.toString(), { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }

    const upstream = await fetch(targetUrl.toString(), {
      headers: { Accept: "application/json" },
    });

    const body = await upstream.text();
    const headers = {
      ...CORS_HEADERS,
      "Content-Type": upstream.headers.get("Content-Type") || "application/json",
      "Cache-Control": upstream.ok ? "public, max-age=1800" : "no-store",
    };

    const response = new Response(body, {
      status: upstream.status,
      headers,
    });

    if (upstream.ok) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    return response;
  },
};
