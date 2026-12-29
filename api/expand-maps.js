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

function normalizeEscapedMapsText(raw = "") {
  return String(raw || "")
    .replace(/\\\//g, "/")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\u002f/gi, "/")
    .replace(/\\x26/gi, "&")
    .replace(/\\x3d/gi, "=")
    .replace(/\\x2f/gi, "/")
    .replace(/&amp;/gi, "&");
}

function unwrapConsentUrl(rawUrl = "") {
  let clean = normalizeEscapedMapsText(rawUrl).trim();
  if (/^intent:\/\//i.test(clean)) {
    const hashIdx = clean.indexOf("#Intent;");
    clean = "https://" + clean.slice("intent://".length, hashIdx > 0 ? hashIdx : clean.length);
  }
  try {
    const u = new URL(clean);
    if (/consent\.google\./i.test(u.hostname)) {
      const cont = u.searchParams.get("continue");
      if (cont && /^https?:\/\//i.test(cont)) {
        return cont;
      }
    }
    if (/^(?:www\.)?google\.[a-z.]{2,6}$/i.test(u.hostname) && u.pathname === "/url") {
      const qTarget = u.searchParams.get("q") || u.searchParams.get("url") || "";
      if (qTarget && /^https?:\/\//i.test(qTarget)) {
        return qTarget;
      }
    }
  } catch (_) {}
  return clean;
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

function parseDmsPair(txt = "") {
  const m = String(txt || "").match(/(\d{1,2})[°º]\s*(\d{1,2})['′]\s*(\d{1,2}(?:\.\d+)?)["″]?\s*([NS])[,\s+]+(\d{1,3})[°º]\s*(\d{1,2})['′]\s*(\d{1,2}(?:\.\d+)?)["″]?\s*([EW])/i);
  if (!m) return null;
  let lat = Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600;
  let lng = Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600;
  if (m[4].toUpperCase() === "S") lat = -lat;
  if (m[8].toUpperCase() === "W") lng = -lng;
  lat = Math.round(lat * 1000000) / 1000000;
  lng = Math.round(lng * 1000000) / 1000000;
  return isValidLatLng(lat, lng) ? { lat, lng } : null;
}

function extractCoordsFromTextOrUrl(raw = "") {
  const baseTxt = normalizeEscapedMapsText(raw);
  if (!baseTxt) return null;

  const variants = [baseTxt];
  try {
    const partial = baseTxt
      .replace(/%21/gi, "!")
      .replace(/%40/gi, "@")
      .replace(/%2C/gi, ",")
      .replace(/%3A/gi, ":")
      .replace(/%2F/gi, "/")
      .replace(/%3D/gi, "=")
      .replace(/%26/gi, "&")
      .replace(/%C2%B0/gi, "°")
      .replace(/%27/gi, "'")
      .replace(/%22/gi, '"');
    if (partial !== baseTxt) variants.push(partial);
  } catch (_) {}

  const patterns = [
    { re: /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/i, swap: false },
    { re: /[?&](?:q|query|ll|destination|origin|center|sll|daddr|saddr|cp)=(-?\d{1,2}\.\d+)(?:%2C|,|\+|%20|\s|~)+(-?\d{1,3}\.\d+)/i, swap: false },
    { re: /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i, swap: false },
    { re: /\/maps\/(?:search|place|dir)\/[^?#]*?(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/i, swap: false },
    { re: /staticmap\?[^"']*?center=(-?\d{1,2}\.\d+)(?:%2C|,)(-?\d{1,3}\.\d+)/i, swap: false },
    { re: /!2d(-?\d{1,3}\.\d+)!3d(-?\d{1,2}\.\d+)/i, swap: true },
    { re: /\[null,null,(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/, swap: false }
  ];

  for (const txt of variants) {
    for (const { re, swap } of patterns) {
      const m = txt.match(re);
      if (m) {
        const lat = parseFloat(swap ? m[2] : m[1]);
        const lng = parseFloat(swap ? m[1] : m[2]);
        if (isValidLatLng(lat, lng)) {
          return { lat, lng };
        }
      }
    }
    const dms = parseDmsPair(txt);
    if (dms) return dms;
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

function extractNextRedirectFromHtml(html = "", baseUrl = "") {
  const cleanHtml = normalizeEscapedMapsText(html);
  const patterns = [
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*?url=([^"'>\s]+)/i,
    /<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i,
    /window\.location(?:\.href)?\s*=\s*["'](https?:\/\/[^"']+)["']/i,
    /(https:\/\/(?:www\.|maps\.)?google\.[a-z.]{2,6}\/maps[^"'\s<>\\]+)/i,
    /(https:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]+[^"'\s<>\\]*)/i
  ];
  for (const re of patterns) {
    const m = cleanHtml.match(re);
    if (m && m[1]) {
      try {
        const candidate = unwrapConsentUrl(new URL(m[1].trim(), baseUrl).toString());
        const u = new URL(candidate);
        if (isAllowedMapsHost(u.hostname) && candidate !== baseUrl) {
          return candidate;
        }
      } catch (_) {}
    }
  }
  return "";
}

async function resolveShortMapsUrlOnce(startUrl) {
  let currentUrl = unwrapConsentUrl(String(startUrl || "").trim());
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
  const visited = new Set();

  for (let hop = 0; hop < 10; hop++) {
    if (visited.has(currentUrl)) break;
    visited.add(currentUrl);

    let hopUrlObj;
    try {
      hopUrlObj = new URL(currentUrl);
    } catch (_) {
      break;
    }
    if (!isAllowedMapsHost(hopUrlObj.hostname)) {
      break;
    }

    const resp = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-VE,es;q=0.9,en;q=0.8",
        "Cookie": "CONSENT=YES+cb.20210328-17-p0.es+FX+678"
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

    lastHtml = (await resp.text().catch(() => "")).slice(0, 220000);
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

    const nextFromHtml = extractNextRedirectFromHtml(lastHtml, currentUrl);
    if (nextFromHtml) {
      currentUrl = nextFromHtml;
      if (!direccion) direccion = extractPlaceFromUrl(currentUrl);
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

async function resolveShortMapsUrl(inputUrl) {
  const cleanedInput = unwrapConsentUrl(String(inputUrl || "").trim());
  let parsedStart;
  try {
    parsedStart = new URL(cleanedInput);
  } catch (_) {
    return { error: "URL inválida", status: 400 };
  }
  if (!["http:", "https:"].includes(parsedStart.protocol) || !isAllowedMapsHost(parsedStart.hostname)) {
    return { error: "Solo se permiten enlaces de Google Maps", status: 400 };
  }

  const firstAttempt = await resolveShortMapsUrlOnce(parsedStart.toString());
  if (firstAttempt && firstAttempt.coordenadasResueltas) {
    return firstAttempt;
  }

  // Si el enlace venía con parámetro g_st=ic / g_st=iw de WhatsApp iOS y devolvió wrapper HTML sin coords, reintentar enlace corto limpio
  if (parsedStart.searchParams.has("g_st")) {
    const cleanShortUrl = new URL(parsedStart.toString());
    cleanShortUrl.searchParams.delete("g_st");
    const secondAttempt = await resolveShortMapsUrlOnce(cleanShortUrl.toString());
    if (secondAttempt && secondAttempt.coordenadasResueltas) {
      return secondAttempt;
    }
    if (secondAttempt && !firstAttempt.direccion && secondAttempt.direccion) {
      firstAttempt.direccion = secondAttempt.direccion;
    }
    if (secondAttempt && secondAttempt.urlFinal && secondAttempt.urlFinal !== parsedStart.toString()) {
      firstAttempt.urlFinal = secondAttempt.urlFinal;
    }
  }

  return firstAttempt;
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
