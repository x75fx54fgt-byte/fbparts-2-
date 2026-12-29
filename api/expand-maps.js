// Serverless endpoint GET /api/expand-maps?url=...
// Expande enlaces acortados de Google Maps (maps.app.goo.gl / goo.gl/maps) sin bloqueo CORS.

function isAllowedMapsHost(hostname = "") {
  const h = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (!h) return false;
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|fc00:|fe80:)/i.test(h)) {
    return false;
  }
  return (
    h === "maps.app.goo.gl" ||
    h === "goo.gl" ||
    h === "g.co" ||
    h === "maps.google.com" ||
    h === "share.google" ||
    /^(?:[a-z0-9-]+\.)?google\.[a-z.]{2,6}$/i.test(h)
  );
}

function isValidLatLng(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001)
  );
}

function decodeSafe(s = "") {
  try {
    return decodeURIComponent(String(s).replace(/\+/g, " ")).trim();
  } catch (_) {
    return String(s).replace(/\+/g, " ").trim();
  }
}

function unwrapConsentUrl(rawUrl = "") {
  try {
    const u = new URL(rawUrl);
    if (/consent\.google\./i.test(u.hostname)) {
      const cont = u.searchParams.get("continue");
      if (cont && /^https?:\/\//i.test(cont)) {
        return cont;
      }
    }
  } catch (_) {}
  return rawUrl;
}

function extractPlaceFromUrl(rawUrl = "") {
  try {
    const mPlace = String(rawUrl).match(/\/maps\/place\/([^/@?#]+)/i);
    if (mPlace && mPlace[1]) {
      const name = decodeSafe(mPlace[1]);
      if (name && !/^-?\d+\.\d+,-?\d+\.\d+$/.test(name)) return name;
    }
    const u = new URL(rawUrl);
    const q = u.searchParams.get("q") || u.searchParams.get("query") || "";
    if (q && !/^-?\d+\.\d+[\s,]+-?\d+\.\d+$/.test(q.trim())) {
      return q.trim();
    }
  } catch (_) {}
  return "";
}

function extractCoordsFromTextOrUrl(raw = "") {
  const txt = String(raw || "");
  if (!txt) return null;

  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/i,
    /[?&](?:q|ll|destination|origin|center|sll)=(-?\d{1,2}\.\d+)(?:%2C|,|\+|%20|\s)+(-?\d{1,3}\.\d+)/i,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i,
    /\/maps\/(?:search|place|dir)\/[^?#]*?(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i,
    /staticmap\?[^"']*?center=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)/i,
    /\[null,null,(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/
  ];

  for (const re of patterns) {
    const m = txt.match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      if (isValidLatLng(lat, lng)) {
        return { lat, lng };
      }
    }
  }
  return null;
}

function extractTitleFromHtml(html = "") {
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
  const titleSrc = ogTitle ? ogTitle[1] : "";
  if (titleSrc) {
    return decodeSafe(titleSrc)
      .replace(/&amp;/g, "&")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s*[·\-–|]\s*Google Maps\s*$/i, "")
      .trim();
  }
  return "";
}

async function resolveShortMapsUrl(inputUrl) {
  let currentUrl = unwrapConsentUrl(String(inputUrl || "").trim());
  let parsedStart;
  try {
    parsedStart = new URL(currentUrl);
  } catch (_) {
    return { error: "URL inválida", status: 400 };
  }
  if (!["http:", "https:"].includes(parsedStart.protocol) || !isAllowedMapsHost(parsedStart.hostname)) {
    return { error: "Solo se permiten enlaces de Google Maps", status: 400 };
  }

  const directFirst = extractCoordsFromTextOrUrl(currentUrl);
  if (directFirst) {
    return {
      ok: true,
      lat: directFirst.lat,
      lng: directFirst.lng,
      urlFinal: currentUrl,
      direccion: extractPlaceFromUrl(currentUrl),
      coordenadasResueltas: true
    };
  }

  let direccion = extractPlaceFromUrl(currentUrl);
  let lastHtml = "";

  for (let hop = 0; hop < 8; hop++) {
    const hopUrlObj = new URL(currentUrl);
    if (!isAllowedMapsHost(hopUrlObj.hostname)) {
      break;
    }

    const resp = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-VE,es;q=0.9,en;q=0.8"
      },
      signal: AbortSignal.timeout(7000)
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      if (resp.body && typeof resp.body.cancel === "function") {
        resp.body.cancel().catch(() => {});
      }
      if (!loc) break;
      let nextUrl;
      try {
        nextUrl = unwrapConsentUrl(new URL(loc, currentUrl).toString());
      } catch (_) {
        break;
      }
      currentUrl = nextUrl;
      if (!direccion) direccion = extractPlaceFromUrl(currentUrl);
      const hitCoords = extractCoordsFromTextOrUrl(currentUrl);
      if (hitCoords) {
        return {
          ok: true,
          lat: hitCoords.lat,
          lng: hitCoords.lng,
          urlFinal: currentUrl,
          direccion: direccion || extractPlaceFromUrl(currentUrl),
          coordenadasResueltas: true
        };
      }
      continue;
    }

    if (resp.url) {
      currentUrl = unwrapConsentUrl(resp.url);
    }
    const urlCoords = extractCoordsFromTextOrUrl(currentUrl);
    if (urlCoords) {
      if (resp.body && typeof resp.body.cancel === "function") {
        resp.body.cancel().catch(() => {});
      }
      return {
        ok: true,
        lat: urlCoords.lat,
        lng: urlCoords.lng,
        urlFinal: currentUrl,
        direccion: direccion || extractPlaceFromUrl(currentUrl),
        coordenadasResueltas: true
      };
    }

    lastHtml = (await resp.text().catch(() => "")).slice(0, 180000);
    if (!direccion) {
      direccion = extractPlaceFromUrl(currentUrl) || extractTitleFromHtml(lastHtml);
    }
    const htmlCoords = extractCoordsFromTextOrUrl(lastHtml);
    if (htmlCoords) {
      return {
        ok: true,
        lat: htmlCoords.lat,
        lng: htmlCoords.lng,
        urlFinal: currentUrl,
        direccion,
        coordenadasResueltas: true
      };
    }

    // Buscar si Google devolvió enlace continue/refresh en HTML
    const mRefresh = lastHtml.match(/https:\/\/(?:www\.)?google\.com\/maps[^"'\s<>]+/i);
    if (mRefresh && mRefresh[0] && mRefresh[0] !== currentUrl) {
      currentUrl = mRefresh[0].replace(/&amp;/g, "&");
      const refCoords = extractCoordsFromTextOrUrl(currentUrl);
      if (refCoords) {
        return {
          ok: true,
          lat: refCoords.lat,
          lng: refCoords.lng,
          urlFinal: currentUrl,
          direccion: direccion || extractPlaceFromUrl(currentUrl),
          coordenadasResueltas: true
        };
      }
      continue;
    }
    break;
  }

  return {
    ok: true,
    lat: null,
    lng: null,
    urlFinal: currentUrl,
    direccion: direccion || "",
    coordenadasResueltas: false
  };
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    let rawUrl = "";
    if (req.query && typeof req.query.url === "string") {
      rawUrl = req.query.url;
    } else if (req.url) {
      const parsedReq = new URL(req.url, "https://localhost");
      rawUrl = parsedReq.searchParams.get("url") || "";
    }

    if (!rawUrl.trim()) {
      return res.status(400).json({ ok: false, error: "Falta parámetro url" });
    }

    const result = await resolveShortMapsUrl(rawUrl.trim());
    if (result.error) {
      return res.status(result.status || 400).json({ ok: false, error: result.error });
    }

    res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=3600");
    return res.status(200).json(result);
  } catch (err) {
    console.warn("expand-maps error:", err?.message || err);
    return res.status(200).json({
      ok: false,
      lat: null,
      lng: null,
      urlFinal: "",
      direccion: "",
      coordenadasResueltas: false,
      error: err?.message || "Error expandiendo enlace"
    });
  }
};

module.exports._internals = {
  isAllowedMapsHost,
  isValidLatLng,
  extractCoordsFromTextOrUrl,
  extractPlaceFromUrl,
  resolveShortMapsUrl
};
