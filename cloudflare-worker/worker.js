export default {
  async fetch(request, env) {
    const modalHost = (env.MODAL_HOST || "").trim();
    if (!modalHost || modalHost.includes("REPLACE_WITH_YOUR_MODAL_HOST")) {
      return new Response(
        "MODAL_HOST is not configured. Set it to your deployed *.modal.run hostname.",
        { status: 500 },
      );
    }

    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(request.url);
    targetUrl.protocol = "https:";
    targetUrl.hostname = modalHost;
    targetUrl.port = "";

    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.set("x-forwarded-proto", "https");
    const clientIp = request.headers.get("cf-connecting-ip");
    if (clientIp) {
      headers.set("cf-connecting-ip", clientIp);
      headers.set("x-forwarded-for", clientIp);
    }

    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const upstreamRequest = new Request(targetUrl.toString(), {
      method: request.method,
      headers,
      body: hasBody ? request.body : undefined,
      redirect: "manual",
    });

    try {
      const response = await fetch(upstreamRequest, { cf: { cacheTtl: 0 } });
      const responseHeaders = new Headers(response.headers);

      // Avoid 4-hour browser caching of app HTML/CSS/JS across deploys.
      const ct = responseHeaders.get("content-type") || "";
      if (
        ct.includes("text/html") ||
        (incomingUrl.pathname.startsWith("/static/") &&
          (incomingUrl.pathname.endsWith(".css") || incomingUrl.pathname.endsWith(".js")))
      ) {
        responseHeaders.set("cache-control", "no-cache");
      }

      // Keep redirects pointed at the public custom subdomain.
      const location = responseHeaders.get("location");
      if (location) {
        try {
          const locUrl = new URL(location, targetUrl);
          if (locUrl.hostname === modalHost) {
            locUrl.hostname = incomingUrl.hostname;
            locUrl.protocol = incomingUrl.protocol;
            locUrl.port = incomingUrl.port;
            responseHeaders.set("location", locUrl.toString());
          }
        } catch {
          // Leave malformed or non-URL Location headers untouched.
        }
      }

      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: responseHeaders,
      });
    } catch (err) {
      return new Response(`Upstream Modal error: ${err.message}`, { status: 502 });
    }
  },
};
