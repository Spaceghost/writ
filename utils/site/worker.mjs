// This Worker serves public project documents only. It does not execute Writ.
const BASE = "/writ/";
const HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export function createWorker(assets) {
  return {
    fetch(request) {
      const url = new URL(request.url);
      const isHead = request.method === "HEAD";
      const respond = (body, status, headers = {}) =>
        new Response(isHead ? null : body, {
          status,
          headers: {
            ...HEADERS,
            "content-type": "text/plain; charset=utf-8",
            ...headers,
          },
        });
      if (request.method !== "GET" && !isHead) {
        return respond("Method not allowed\n", 405, { allow: "GET, HEAD" });
      }
      const redirect = (path) => respond(null, 308, { location: path + url.search });
      if (url.pathname === "/writ") return redirect(BASE);
      if (!url.pathname.startsWith(BASE)) return respond("Not found\n", 404);
      let name = url.pathname.slice(BASE.length);
      if (Object.hasOwn(assets, name) && (name === "index.html" || name.endsWith("/index.html"))) {
        return redirect(url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1));
      }
      if (name && Object.hasOwn(assets, name + "/index.html")) return redirect(url.pathname + "/");
      if (!name || name.endsWith("/")) name += "index.html";
      if (!Object.hasOwn(assets, name)) return respond("Not found\n", 404);
      const asset = assets[name];
      const headers = {
        "content-type": asset.type,
        // The HTML carries signed samples. Keep its bytes consistent with the
        // published hash and the scripts allowed by the same-origin CSP.
        "cache-control": asset.type.startsWith("text/html") || name.startsWith("samples/")
          ? "public, max-age=0, must-revalidate, no-transform"
          : "public, max-age=0, must-revalidate",
        etag: asset.etag,
      };
      if (name.startsWith("samples/")) {
        headers["content-disposition"] = 'attachment; filename="' + name.slice(8) + '"';
      }
      if (request.headers.get("if-none-match") === asset.etag) return respond(null, 304, headers);
      if (isHead) return respond(null, 200, headers);
      const body = asset.base64
        ? Uint8Array.from(atob(asset.body), (c) => c.charCodeAt(0))
        : asset.body;
      return respond(body, 200, headers);
    },
  };
}
