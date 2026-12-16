const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
const MAIN_URL = "https://lamovie.org";
const API_URL = `${MAIN_URL}/wp-api/v1`;

const SITE_HEADERS = {
  "User-Agent": UA,
  "Referer": `${MAIN_URL}/`,
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "es-MX,es;q=0.9,en-US;q=0.8,en;q=0.7"
};

function norm(str) {
  return String(str || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Desempaquetador universal para scripts Dean Edwards (p,a,c,k,e,d / r)
function unpackAllPackers(html) {
  const regex = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/g;
  let unpackedOutput = "";
  let match;

  const baseN = (num, base) => {
    const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let res = "";
    if (num === 0) return "0";
    while (num > 0) {
      res = chars[num % base] + res;
      num = Math.floor(num / base);
    }
    return res;
  };

  while ((match = regex.exec(html)) !== null) {
    let payload = match[1];
    const radix = parseInt(match[2], 10);
    const symtab = match[4].split("|");

    payload = payload.replace(/\b\w+\b/g, (word) => {
      const idx = parseInt(word, radix);
      if (isNaN(idx) || idx >= symtab.length) return word;
      return symtab[idx] || baseN(idx, radix) || word;
    });
    unpackedOutput += "\n" + payload;
  }

  return unpackedOutput;
}

// Infiera la máxima resolución desde la URL .urlset de vimeos / vidhide
function inferQuality(url) {
  if (!url) return "HD";
  const tierMatch = url.match(/_,([a-z,]+),\.urlset/i);
  if (tierMatch) {
    const tiers = tierMatch[1].split(",");
    if (tiers.includes("x") || tiers.includes("o")) return "1080p";
    if (tiers.includes("h")) return "720p";
    if (tiers.includes("n")) return "480p";
    if (tiers.includes("l")) return "360p";
  }
  const resMatch = url.match(/[_\-\/](\d{3,4})p/i);
  return resMatch ? `${resMatch[1]}p` : "1080p";
}

function getServerName(url) {
  if (url.includes("vimeos")) return "Vimeos";
  if (url.includes("videoapp") || url.includes("vidhide") || url.includes("minochinos")) return "VidHide";
  if (url.includes("streamwish") || url.includes("hlswish")) return "StreamWish";
  if (url.includes("voe")) return "VOE";
  if (url.includes("filemoon")) return "Filemoon";
  return "Web";
}

// Resuelve el iframe de vimeos.net / videoapp.zip directamente con la IP local del dispositivo
async function resolveEmbed(embedUrl) {
  const cleanEmbed = embedUrl.split("#")[0].trim();
  const serverName = getServerName(cleanEmbed);

  try {
    const res = await fetch(cleanEmbed, {
      headers: {
        "User-Agent": UA,
        "Referer": `${MAIN_URL}/`,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9"
      },
      redirect: "follow"
    });

    if (!res.ok) return null;
    const finalEmbedUrl = res.url || cleanEmbed;
    const embedOrigin = new URL(finalEmbedUrl).origin;
    const html = await res.text();

    const unpacked = unpackAllPackers(html);
    const searchSpace = html + "\n" + unpacked;

    // Buscar objeto sources / hls2 / hls4 / file: "..."
    const m3u8Match =
      searchSpace.match(/["']hls[234]["']\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i) ||
      searchSpace.match(/file\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i) ||
      searchSpace.match(/["'](https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*)["']/i);

    if (m3u8Match && m3u8Match[1]) {
      let videoUrl = m3u8Match[1].replace(/\\\//g, "/");
      if (videoUrl.startsWith("/")) videoUrl = embedOrigin + videoUrl;

      return {
        url: videoUrl,
        quality: inferQuality(videoUrl),
        server: serverName,
        headers: {
          "User-Agent": UA,
          "Referer": finalEmbedUrl
        }
      };
    }

    // Fallback a MP4 directo si existiera
    const mp4Match = searchSpace.match(/file\s*:\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i);
    if (mp4Match && mp4Match[1]) {
      const videoUrl = mp4Match[1].replace(/\\\//g, "/");
      return {
        url: videoUrl,
        quality: inferQuality(videoUrl),
        server: serverName,
        headers: {
          "User-Agent": UA,
          "Referer": finalEmbedUrl
        }
      };
    }

    return null;
  } catch (e) {
    return null;
  }
}

async function getTmdbMeta(tmdbId, mediaType) {
  const langs = ["es-MX", "es-ES", "en-US"];
  const [mx, es, en] = await Promise.all(
    langs.map((lang) =>
      fetch(`https://api.themoviedb.org/3/${mediaType}/${tmdbId}?api_key=${TMDB_API_KEY}&language=${lang}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    )
  );

  const base = mx || es || en;
  if (!base) return null;

  const titles = new Set();
  for (const d of [mx, es, en]) {
    if (!d) continue;
    const t = mediaType === "movie" ? d.title : d.name;
    const orig = mediaType === "movie" ? d.original_title : d.original_name;
    if (t) titles.add(t);
    if (orig) titles.add(orig);
  }

  const year = (base.release_date || base.first_air_date || "").slice(0, 4);
  return { titles: [...titles], year };
}

function formatAndSortStreams(rawStreams, providerName) {
  const resScore = (res, isRemux) => {
    const t = String(res || "").toLowerCase();
    if (isRemux && (t.includes("4k") || t.includes("2160"))) return 1000;
    if (isRemux && t.includes("1080")) return 900;
    if (isRemux) return 850;
    if (t.includes("4k") || t.includes("2160")) return 400;
    if (t.includes("1080")) return 300;
    if (t.includes("720")) return 200;
    if (t.includes("480")) return 100;
    return 150;
  };

  const langScore = (lang) => {
    if (lang === "LAT") return 40;
    if (lang === "MULTI+ES") return 35;
    if (lang === "ESP") return 25;
    if (lang === "SUB") return 10;
    return 20;
  };

  const seenUrls = new Set();

  return rawStreams
    .filter((s) => {
      if (!s || !s.url) return false;
      const base = s.url.split("?")[0];
      if (seenUrls.has(base)) return false;
      seenUrls.add(base);
      return true;
    })
    .map((s) => {
      const lower = `${s.quality || ""} ${s.lang || ""}`.toLowerCase();
      const resLabel = s.quality || "HD";

      let langLabel = "LAT";
      if (/esp|cast/i.test(lower)) langLabel = "ESP";
      else if (/sub/i.test(lower)) langLabel = "SUB";
      else if (/multi|dual/i.test(lower)) langLabel = "MULTI+ES";

      const isRemux = /\bremux\b/i.test(lower);
      const rightParts = [];
      if (isRemux) rightParts.push("REMUX");
      rightParts.push(s.server || "Web");
      rightParts.push(providerName);

      return {
        name: `${resLabel} • ${langLabel}`,
        title: rightParts.join(" • "),
        url: s.url,
        quality: resLabel,
        headers: s.headers || {},
        _score: resScore(resLabel, isRemux) + langScore(langLabel)
      };
    })
    .sort((a, b) => b._score - a._score)
    .map(({ _score, ...cleanStream }) => cleanStream);
}

async function getStreams(tmdbId, mediaType, season, episode) {
  if (!tmdbId || !mediaType) return [];

  try {
    const meta = await getTmdbMeta(tmdbId, mediaType);
    if (!meta || meta.titles.length === 0) return [];

    const postType = mediaType === "movie" ? "movies" : "tvshows";
    let matchedPost = null;

    for (const queryTitle of meta.titles) {
      const searchUrl = `${API_URL}/search?postType=${postType}&q=${encodeURIComponent(queryTitle)}&postsPerPage=15`;
      const searchRes = await fetch(searchUrl, { headers: SITE_HEADERS }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const posts = searchRes?.data?.posts || [];
      if (!posts.length) continue;

      const normTargets = meta.titles.map(norm);

      matchedPost = posts.find((p) => {
        const pTitle = norm(p.title);
        const pOrig = norm(p.original_title);
        const pYear = String(p.release_date || p.year || "").slice(0, 4);
        const yearOk = !meta.year || !pYear || Math.abs(parseInt(meta.year) - parseInt(pYear)) <= 1;
        return yearOk && (normTargets.includes(pTitle) || normTargets.includes(pOrig));
      }) || posts[0];

      if (matchedPost) break;
    }

    if (!matchedPost || !matchedPost._id) return [];

    // Obtener embeds (directo si es película, o buscando el episodio si es serie)
    let embeds = [];

    if (mediaType === "movie") {
      const detailUrl = `${API_URL}/single/movies?_id=${matchedPost._id}`;
      const detailRes = await fetch(detailUrl, { headers: SITE_HEADERS }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      embeds = detailRes?.data?.embeds || [];
    } else {
      const epUrl = `${API_URL}/single/episodes?postId=${matchedPost._id}&season=${season}&episode=${episode}`;
      const epRes = await fetch(epUrl, { headers: SITE_HEADERS }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      embeds = epRes?.data?.embeds || [];
    }

    if (!embeds.length) return [];

    // Filtrar solo embeds válidos en español/latino
    const validEmbeds = embeds.filter((e) => e && e.url && e.url.startsWith("http"));

    const resolved = await Promise.all(
      validEmbeds.map(async (item) => {
        const video = await resolveEmbed(item.url);
        if (!video) return null;
        return {
          ...video,
          lang: item.lang || "LAT"
        };
      })
    );

    return formatAndSortStreams(resolved.filter(Boolean), "LaMovie");
  } catch (e) {
    return [];
  }
}

module.exports = { getStreams };
