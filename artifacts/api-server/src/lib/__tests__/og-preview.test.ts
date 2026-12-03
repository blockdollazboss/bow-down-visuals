/* Unit tests for the bot-facing OG preview helpers (og-preview.ts).
   Resolver functions hit the DB and are covered by integration; everything
   here is pure and fast. */
import { describe, it, expect } from "vitest";
import {
  isSocialBot,
  matchShareableRoute,
  escapeHtml,
  truncate,
  absoluteMediaUrl,
  genericCard,
  buildOgHtml,
  buildPostCard,
  postAttachmentImage,
  buildEventCard,
  buildShortCard,
  buildPremiereCard,
  buildSceneCard,
  buildBeatsCard,
  buildStorefrontsCard,
  resolveShareCard,
  firstCardImage,
  type ShareCard,
  type PostCardSource,
  type EventCardSource,
  type ShortCardSource,
  type PremiereCardSource,
  type BeatCardSource,
  type ShopCardSource,
} from "../og-preview";

const ORIGIN = "https://bowdownvisuals.com";

describe("isSocialBot", () => {
  it.each([
    "Twitterbot/1.0",
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "Facebot",
    "Discordbot/2.0; +https://discordapp.com",
    "TelegramBot (like TwitterBot)",
    "LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Slack-ImgProxy (+https://api.slack.com/robots)",
    "WhatsApp/2.19.81 A",
    "Pinterestbot/1.0",
    "redditbot/1.0",
    "Googlebot/2.1 (+http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "SkypeUriPreview Preview/0.5",
  ])("detects scraper UA: %s", (ua) => {
    expect(isSocialBot(ua)).toBe(true);
  });

  it.each([
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "",
  ])("ignores real browsers/empty: %s", (ua) => {
    expect(isSocialBot(ua)).toBe(false);
  });

  it("handles undefined", () => {
    expect(isSocialBot(undefined)).toBe(false);
  });
});

describe("matchShareableRoute", () => {
  it.each([
    ["/track/abc123", { kind: "track", param: "abc123" }],
    ["/watch/xyz-789", { kind: "video", param: "xyz-789" }],
    ["/playlist/pl_01abcd", { kind: "playlist", param: "pl_01abcd" }],
    ["/post/550e8400-e29b-41d4-a716-446655440003", { kind: "post", param: "550e8400-e29b-41d4-a716-446655440003" }],
    ["/events/550e8400-e29b-41d4-a716-446655440004", { kind: "event", param: "550e8400-e29b-41d4-a716-446655440004" }],
    ["/shorts", { kind: "shorts", param: "" }],
    ["/charts", { kind: "charts", param: "" }],
    ["/storefronts", { kind: "storefronts", param: "" }],
    ["/artist/shark-king", { kind: "artist", param: "shark-king" }],
    ["/showcase/neon-nights", { kind: "showcase", param: "neon-nights" }],
    ["/challenge/summer-banger", { kind: "challenge", param: "summer-banger" }],
    ["/albums/midnight-tape", { kind: "album", param: "midnight-tape" }],
    ["/bio/djshark", { kind: "bio", param: "djshark" }],
    ["/plan/q4-push", { kind: "plan", param: "q4-push" }],
    ["/review/AbC123_-xYz8901234567890", { kind: "review", param: "AbC123_-xYz8901234567890" }],
    /* S1000-R5-C02: the live guest invite token link (base64url mint). */
    ["/live/guest/AbC123_-xYz8901234567890abcDEF123", { kind: "live-guest", param: "AbC123_-xYz8901234567890abcDEF123" }],
    ["/sound/original-sound-1", { kind: "sound", param: "original-sound-1" }],
    ["/shop/shark-merch", { kind: "shop", param: "shark-merch" }],
    ["/templates", { kind: "templates", param: "" }],
    ["/templates/", { kind: "templates", param: "" }],
    ["/templates/thumbnails", { kind: "templates-thumbnails", param: "" }],
    ["/templates/hooks", { kind: "templates-hooks", param: "" }],
    ["/templates/captions", { kind: "templates-captions", param: "" }],
    ["/templates/videos", { kind: "templates-videos", param: "" }],
    ["/hashtag/fyp", { kind: "hashtag", param: "fyp" }],
    ["/genre/hip-hop", { kind: "genre", param: "hip-hop" }],
    ["/vertical/gaming", { kind: "vertical", param: "gaming" }],
    ["/presave/midnight-tape", { kind: "presave", param: "midnight-tape" }],
    ["/tips/djshark", { kind: "tips", param: "djshark" }],
    ["/join/djshark", { kind: "join", param: "djshark" }],
    ["/c/shark-card", { kind: "card", param: "shark-card" }],
    ["/press/djshark", { kind: "press", param: "djshark" }],
    /* W3 lane 16 (D-6): public landings that previously had no card. */
    ["/premiere/550e8400-e29b-41d4-a716-446655440000", { kind: "premiere", param: "550e8400-e29b-41d4-a716-446655440000" }],
    ["/live/550e8400-e29b-41d4-a716-446655440001", { kind: "live", param: "550e8400-e29b-41d4-a716-446655440001" }],
    ["/storefront/product/550e8400-e29b-41d4-a716-446655440002", { kind: "product", param: "550e8400-e29b-41d4-a716-446655440002" }],
    ["/photo-preset/golden-hour", { kind: "photo-preset", param: "golden-hour" }],
    ["/collection/djshark", { kind: "collection", param: "djshark" }],
    ["/splits/0123abcdef", { kind: "splits", param: "0123abcdef" }],
    ["/unlock/vip-drop", { kind: "unlock", param: "vip-drop" }],
    ["/challenge/summer-banger/winners", { kind: "challenge-winners", param: "summer-banger" }],
    /* Stack-300 SEO #83: the public surfaces that fell through to the
       homepage card. */
    ["/world", { kind: "world", param: "" }],
    ["/beats", { kind: "beats", param: "" }],
    ["/scenes", { kind: "scenes", param: "" }],
    ["/scenes/atlanta", { kind: "scene", param: "atlanta" }],
    /* Stack 1000 C02: /free-tools is a shareable public page. */
    ["/free-tools", { kind: "free-tools", param: "" }],
    /* Stack 1000 Round 2 C01–C04: the legal pages are shareable public pages. */
    ["/terms", { kind: "terms", param: "" }],
    ["/privacy", { kind: "privacy", param: "" }],
    ["/refund-policy", { kind: "refund-policy", param: "" }],
    ["/moderation", { kind: "moderation", param: "" }],
    ["/shoutouts", { kind: "shoutouts", param: "" }],
    ["/memberships", { kind: "memberships", param: "" }],
    ["/contests", { kind: "contests", param: "" }],
    ["/winners", { kind: "winners", param: "" }],
    ["/app", { kind: "app", param: "" }],
    ["/group/royal-crew", { kind: "group", param: "royal-crew" }],
  ])("matches %s", (path, expected) => {
    expect(matchShareableRoute(path)).toEqual(expected);
  });

  it.each(["/", "/dashboard", "/api/media/track/abc", "/track", "/artist/", "/track/a", "/login", "/songs", "/groups", "/events", "/post/550e8400-e29b-41d4-a716-446655440003/extra"])(
    "ignores non-shareable %s",
    (path) => {
      expect(matchShareableRoute(path)).toBeNull();
    },
  );
});

describe("escapeHtml / truncate", () => {
  it("escapes hostile titles", () => {
    expect(escapeHtml(`<script>alert("x")</script>`)).toBe(
      `&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;`,
    );
  });

  it("truncates with ellipsis", () => {
    expect(truncate("hello world", 5)).toBe("hell…");
    expect(truncate("hi", 5)).toBe("hi");
  });
});

describe("absoluteMediaUrl", () => {
  it("passes absolute URLs through", () => {
    expect(absoluteMediaUrl("https://cdn.example.com/a.png", ORIGIN)).toBe(
      "https://cdn.example.com/a.png",
    );
  });
  it("resolves site-relative paths against the origin", () => {
    expect(absoluteMediaUrl("/uploads/a.png", ORIGIN)).toBe(
      `${ORIGIN}/uploads/a.png`,
    );
  });
  it("resolves bare storage keys against the origin", () => {
    expect(absoluteMediaUrl("uploads/a.png", ORIGIN)).toBe(
      `${ORIGIN}/uploads/a.png`,
    );
  });
  it("returns null for empty input", () => {
    expect(absoluteMediaUrl(null, ORIGIN)).toBeNull();
    expect(absoluteMediaUrl("  ", ORIGIN)).toBeNull();
  });
});

describe("genericCard", () => {
  it("post fallback names the post surface and its real URL", () => {
    const card = genericCard({ kind: "post", param: "p12345" }, ORIGIN);
    expect(card.title).toBe("Post on Bow Down Visuals");
    expect(card.url).toBe(`${ORIGIN}/post/p12345`);
    expect(card.image).toBe(`${ORIGIN}/og-fallback.png`);
  });

  it("uses the branded fallback image, never the homepage card", () => {
    const card = genericCard({ kind: "track", param: "abc123" }, ORIGIN);
    expect(card.image).toBe(`${ORIGIN}/og-fallback.png`);
    expect(card.image).not.toContain("opengraph.jpg");
    expect(card.url).toBe(`${ORIGIN}/track/abc123`);
    expect(card.twitterCard).toBe("summary_large_image");
    expect(card.robots).toBe("index, follow");
  });

  it("noindexes review links", () => {
    const card = genericCard({ kind: "review", param: "tok12345678901234567890" }, ORIGIN);
    expect(card.robots).toBe("noindex, nofollow");
  });

  it("noindexes splits agreements (unguessable share slugs, D-6)", () => {
    const card = genericCard({ kind: "splits", param: "0123abcdef" }, ORIGIN);
    expect(card.robots).toBe("noindex, nofollow");
    expect(card.url).toBe(`${ORIGIN}/splits/0123abcdef`);
  });

  it("noindexes live guest invites (unguessable share tokens, S1000-R5-C02)", () => {
    const card = genericCard({ kind: "live-guest", param: "AbC123_-xYz8901234567890abcDEF123" }, ORIGIN);
    expect(card.robots).toBe("noindex, nofollow");
    expect(card.url).toBe(`${ORIGIN}/live/guest/AbC123_-xYz8901234567890abcDEF123`);
    expect(card.title).toBe("Private live guest invite");
  });

  it("builds canonical-shaped URLs for the W3 lane 16 kinds", () => {
    expect(genericCard({ kind: "product", param: "p12345" }, ORIGIN).url).toBe(
      `${ORIGIN}/storefront/product/p12345`,
    );
    expect(genericCard({ kind: "challenge-winners", param: "summer" }, ORIGIN).url).toBe(
      `${ORIGIN}/challenge/summer/winners`,
    );
    expect(genericCard({ kind: "premiere", param: "p12345" }, ORIGIN).url).toBe(
      `${ORIGIN}/premiere/p12345`,
    );
  });
});

describe("buildPostCard (Stack1000 P4 share truth)", () => {
  const author = {
    displayName: "Thy Cheat Code",
    slug: "thy-cheat-code",
    avatarUrl: "https://cdn.example.com/avatar.png",
  };
  const basePost: PostCardSource = {
    id: "550e8400-e29b-41d4-a716-446655440003",
    body: "New drop Friday — the crown stays heavy.",
    mediaUrls: [],
    contentWarnings: [],
    createdAt: new Date("2026-10-30T12:00:00.000Z"),
  };

  it("names the actual post: its own words lead the title, author follows", () => {
    const card = buildPostCard(basePost, author, ORIGIN);
    expect(card.title).toBe("New drop Friday — the crown stays heavy. — Thy Cheat Code");
    expect(card.description).toContain("New drop Friday");
    expect(card.url).toBe(`${ORIGIN}/post/${basePost.id}`);
    expect(card.jsonLd?.["@type"]).toBe("SocialMediaPosting");
  });

  it("uses the post's own first attachment image, not the brand fallback", () => {
    const card = buildPostCard(
      {
        ...basePost,
        mediaUrls: [
          { kind: "video", url: "https://cdn.example.com/v.mp4", thumb: "https://cdn.example.com/frame.jpg" },
          { kind: "image", url: "https://cdn.example.com/photo.jpg" },
        ],
      },
      author,
      ORIGIN,
    );
    // First image-bearing attachment wins (the video's cover frame here).
    expect(card.image).toBe("https://cdn.example.com/frame.jpg");
  });

  it("uses a track attachment's artwork and its creator-written alt", () => {
    const card = buildPostCard(
      {
        ...basePost,
        mediaUrls: [
          { kind: "track", id: "t1", artwork: "https://cdn.example.com/art.jpg", alt: "Gold crown cover art" },
        ],
      },
      author,
      ORIGIN,
    );
    expect(card.image).toBe("https://cdn.example.com/art.jpg");
    expect(card.imageAlt).toBe("Gold crown cover art");
  });

  it("content-warned posts never splash their media into the card", () => {
    const card = buildPostCard(
      {
        ...basePost,
        mediaUrls: [{ kind: "image", url: "https://cdn.example.com/covered.jpg" }],
        contentWarnings: ["graphic imagery"],
      },
      author,
      ORIGIN,
    );
    expect(card.image).toBe("https://cdn.example.com/avatar.png");
    expect(card.image).not.toContain("covered.jpg");
  });

  it("media-less posts fall back to the author avatar, then the brand card", () => {
    expect(buildPostCard(basePost, author, ORIGIN).image).toBe(
      "https://cdn.example.com/avatar.png",
    );
    expect(buildPostCard(basePost, { ...author, avatarUrl: null }, ORIGIN).image).toBe(
      `${ORIGIN}/og-fallback.png`,
    );
  });

  it("empty-body posts still name the author, never a generic site line alone", () => {
    const card = buildPostCard({ ...basePost, body: "   " }, author, ORIGIN);
    expect(card.title).toBe("Thy Cheat Code — post on Bow Down Visuals");
    expect(card.description).toBe("A post by Thy Cheat Code on Bow Down Visuals.");
  });

  it("postAttachmentImage skips kinds with no image and resolves relative keys", () => {
    expect(postAttachmentImage([{ kind: "event", id: "e1" }])).toBeNull();
    expect(postAttachmentImage(null)).toBeNull();
    const card = buildPostCard(
      { ...basePost, mediaUrls: [{ kind: "image", url: "/uploads/p.jpg" }] },
      author,
      ORIGIN,
    );
    expect(card.image).toBe(`${ORIGIN}/uploads/p.jpg`);
  });
});

describe("buildEventCard (Stack1000 P4 share truth)", () => {
  const host = {
    displayName: "Thy Cheat Code",
    slug: "thy-cheat-code",
    avatarUrl: "https://cdn.example.com/avatar.png",
  };
  const baseEvent: EventCardSource = {
    id: "550e8400-e29b-41d4-a716-446655440004",
    title: "Crown Listening Party",
    description: "First play of the new tape, live in the World.",
    startsAt: new Date("2026-11-14T20:00:00.000Z"),
    coverUrl: "https://cdn.example.com/event-cover.jpg",
    rsvpCount: 42,
  };

  it("names the actual event, its host, and its own cover image", () => {
    const card = buildEventCard(baseEvent, host, ORIGIN);
    expect(card.title).toBe("Crown Listening Party — hosted by Thy Cheat Code");
    expect(card.description).toContain("First play of the new tape");
    expect(card.description).toContain("2026-11-14");
    expect(card.description).toContain("42 going");
    expect(card.image).toBe("https://cdn.example.com/event-cover.jpg");
    expect(card.url).toBe(`${ORIGIN}/events/${baseEvent.id}`);
    expect(card.jsonLd?.["@type"]).toBe("Event");
    expect(card.jsonLd?.["startDate"]).toBe("2026-11-14T20:00:00.000Z");
  });

  it("cover-less events fall back to the host avatar, then the brand card", () => {
    expect(buildEventCard({ ...baseEvent, coverUrl: null }, host, ORIGIN).image).toBe(
      "https://cdn.example.com/avatar.png",
    );
    expect(
      buildEventCard({ ...baseEvent, coverUrl: null }, { ...host, avatarUrl: null }, ORIGIN).image,
    ).toBe(`${ORIGIN}/og-fallback.png`);
  });

  it("description-less events still carry host + date, never a bare site line", () => {
    const card = buildEventCard({ ...baseEvent, description: "", rsvpCount: 0 }, host, ORIGIN);
    expect(card.description).toBe("Hosted by Thy Cheat Code · 2026-11-14 on Bow Down Visuals.");
  });

  it("generic fallback for a missing event names the events surface", () => {
    const card = genericCard({ kind: "event", param: "e12345" }, ORIGIN);
    expect(card.title).toBe("Event on Bow Down Visuals");
    expect(card.url).toBe(`${ORIGIN}/events/e12345`);
  });
});

describe("buildShortCard + static surfaces (Stack1000 P4 share truth)", () => {
  const author = {
    displayName: "Thy Cheat Code",
    slug: "thy-cheat-code",
    avatarUrl: "https://cdn.example.com/avatar.png",
  };
  const short: ShortCardSource = {
    id: "550e8400-e29b-41d4-a716-446655440005",
    title: "15-second hook that stopped the scroll",
    description: "",
    thumbnailUrl: "https://cdn.example.com/short-thumb.jpg",
    videoUrl: "https://cdn.example.com/short.mp4",
    viewCount: 1200,
    durationSec: 15,
    createdAt: new Date("2026-10-29T09:00:00.000Z"),
  };

  it("names the actual short and creator, with the short's own thumbnail", () => {
    const card = buildShortCard(short, author, ORIGIN);
    expect(card.title).toBe("15-second hook that stopped the scroll — Thy Cheat Code");
    expect(card.image).toBe("https://cdn.example.com/short-thumb.jpg");
    expect(card.description).toContain("1.2K views");
    expect(card.videoUrl).toBe("https://cdn.example.com/short.mp4");
  });

  it("keeps the canonical URL inside the Shorts surface the link was shared from", () => {
    const card = buildShortCard(short, author, ORIGIN);
    expect(card.url).toBe(`${ORIGIN}/shorts?start=${short.id}`);
    expect(card.jsonLd?.["@type"]).toBe("VideoObject");
    expect(card.jsonLd?.["thumbnailUrl"]).toBe("https://cdn.example.com/short-thumb.jpg");
  });

  it("thumbnail-less shorts fall back to the author avatar, then the brand card", () => {
    expect(buildShortCard({ ...short, thumbnailUrl: null }, author, ORIGIN).image).toBe(
      "https://cdn.example.com/avatar.png",
    );
    expect(
      buildShortCard({ ...short, thumbnailUrl: null }, { ...author, avatarUrl: null }, ORIGIN).image,
    ).toBe(`${ORIGIN}/og-fallback.png`);
  });

  it("the /shorts feed itself resolves to its own card, in the page's own words", async () => {
    const card = await resolveShareCard({ kind: "shorts", param: "" }, ORIGIN);
    expect(card?.title).toBe("Shorts — Bow Down Visuals");
    expect(card?.description).toBe("Watch creator shorts on Bow Down Visuals.");
    expect(card?.url).toBe(`${ORIGIN}/shorts`);
  });

  it("/charts resolves to the Charts card in the page's own words", async () => {
    const card = await resolveShareCard({ kind: "charts", param: "" }, ORIGIN);
    expect(card?.title).toBe("Charts — Bow Down Visuals");
    expect(card?.description).toBe(
      "The hottest tracks, videos, and creators on Bow Down Visuals right now.",
    );
    expect(card?.url).toBe(`${ORIGIN}/charts`);
    expect(card?.image).toBe(`${ORIGIN}/og-fallback.png`);
  });

  it("/storefronts resolves to the Creator Storefronts card in the page's own words", async () => {
    const card = await resolveShareCard({ kind: "storefronts", param: "" }, ORIGIN);
    expect(card?.title).toBe("Creator Storefronts — Bow Down Visuals");
    expect(card?.description).toContain("Every creator gets their own shop on Bow Down Visuals");
    expect(card?.url).toBe(`${ORIGIN}/storefronts`);
  });
});

describe("Stack-300 SEO #83 — the public surfaces that had no card", () => {
  it("/world resolves to the World card, with the flagship lockup image — not the fallback", async () => {
    const card = await resolveShareCard({ kind: "world", param: "" }, ORIGIN);
    expect(card?.title).toBe("The World — The King's Plaza | Bow Down Visuals");
    expect(card?.description).toContain("King's Plaza");
    expect(card?.url).toBe(`${ORIGIN}/world`);
    expect(card?.image).toBe(`${ORIGIN}/opengraph.jpg`);
    /* The per-page image promise: the World's share image differs from
       the generic fallback every other static card starts from. */
    expect(card?.image).not.toBe(`${ORIGIN}/og-fallback.png`);
  });

  it.each([
    ["beats", "Beat Marketplace | Bow Down Visuals", "/beats"],
    ["scenes", "Local Scenes | Bow Down Visuals", "/scenes"],
    ["shoutouts", "Shoutouts | Bow Down Visuals", "/shoutouts"],
    ["memberships", "Memberships | Bow Down Visuals", "/memberships"],
    ["contests", "Contests | Bow Down Visuals", "/contests"],
    ["winners", "Winners' Circle — Hall of Fame | Bow Down Visuals", "/winners"],
    ["app", "Get the App — Bow Down Visuals | Bow Down Visuals", "/app"],
  ])("/%s resolves to its own card in the page's own words", async (kind, title, path) => {
    const card = await resolveShareCard({ kind: kind as never, param: "" }, ORIGIN);
    expect(card?.title).toBe(title);
    expect(card?.url).toBe(`${ORIGIN}${path}`);
    expect(card?.robots).toBe("index, follow");
  });

  it("a scene page resolves to the scene card on its own URL (DB-unreachable fallback: the static title — the city-specific title is pinned on the pure buildSceneCard below)", async () => {
    const card = await resolveShareCard({ kind: "scene", param: "atlanta" }, ORIGIN);
    expect(card?.title).toBe("Local Scenes | Bow Down Visuals");
    expect(card?.url).toBe(`${ORIGIN}/scenes/atlanta`);
  });

  it("genericCard covers the new kinds with their own URLs", () => {
    expect(genericCard({ kind: "world", param: "" }, ORIGIN).url).toBe(`${ORIGIN}/world`);
    expect(genericCard({ kind: "group", param: "royal-crew" }, ORIGIN).url).toBe(
      `${ORIGIN}/group/royal-crew`,
    );
    expect(genericCard({ kind: "scene", param: "atlanta" }, ORIGIN).url).toBe(
      `${ORIGIN}/scenes/atlanta`,
    );
    expect(genericCard({ kind: "app", param: "" }, ORIGIN).url).toBe(`${ORIGIN}/app`);
  });
});

describe("firstCardImage (Stack1000 P4: premiere/live content art)", () => {
  it("prefers the content's own art over the creator's avatar", () => {
    expect(
      firstCardImage(ORIGIN, "https://cdn.example.com/clip-thumb.jpg", "https://cdn.example.com/avatar.png"),
    ).toBe("https://cdn.example.com/clip-thumb.jpg");
  });

  it("falls to the avatar when the content has no art, then the brand card", () => {
    expect(firstCardImage(ORIGIN, null, "https://cdn.example.com/avatar.png")).toBe(
      "https://cdn.example.com/avatar.png",
    );
    expect(firstCardImage(ORIGIN, null, undefined)).toBe(`${ORIGIN}/og-fallback.png`);
    expect(firstCardImage(ORIGIN, "  ", "")).toBe(`${ORIGIN}/og-fallback.png`);
  });

  it("absolutizes site-relative content art", () => {
    expect(firstCardImage(ORIGIN, "/uploads/thumb.jpg", null)).toBe(`${ORIGIN}/uploads/thumb.jpg`);
  });
});

describe("buildOgHtml", () => {
  const card: ShareCard = {
    title: `Test "Track" <b>`,
    description: "A description & more",
    image: `${ORIGIN}/og-fallback.png`,
    imageAlt: "alt",
    url: `${ORIGIN}/track/abc`,
    ogType: "music.song",
    twitterCard: "summary_large_image",
    robots: "index, follow",
    jsonLd: { "@context": "https://schema.org", "@type": "MusicRecording", name: "Test" },
  };

  it("emits escaped og/twitter tags and JSON-LD", () => {
    const html = buildOgHtml(card);
    expect(html).toContain(`<meta property="og:title" content="Test &quot;Track&quot; &lt;b&gt;" />`);
    expect(html).toContain(`<meta name="twitter:card" content="summary_large_image" />`);
    expect(html).toContain(`<meta property="og:image" content="${ORIGIN}/og-fallback.png" />`);
    expect(html).toContain(`"@type":"MusicRecording"`);
    expect(html).not.toContain("<script>alert");
  });

  it("neutralizes </script> inside JSON-LD", () => {
    const evil: ShareCard = {
      ...card,
      jsonLd: { "@context": "https://schema.org", name: `x</script><script>alert(1)` },
    };
    const html = buildOgHtml(evil);
    expect(html).not.toContain("x</script><script>");
    expect(html).toContain("x<\\/script>");
  });

  it("emits og:video tags for videos", () => {
    const html = buildOgHtml({ ...card, videoUrl: "https://cdn.example.com/v.mp4", videoType: "video/mp4" });
    expect(html).toContain(`<meta property="og:video" content="https://cdn.example.com/v.mp4" />`);
    expect(html).toContain(`<meta property="og:video:type" content="video/mp4" />`);
  });

  it("emits image dimensions only for the known 1200x630 brand cards (D-4)", () => {
    const brand = buildOgHtml(card); // card.image is og-fallback.png
    expect(brand).toContain(`<meta property="og:image:width" content="1200" />`);
    expect(brand).toContain(`<meta property="og:image:height" content="630" />`);
    const entity = buildOgHtml({ ...card, image: "https://cdn.example.com/art-800x800.png" });
    expect(entity).not.toContain("og:image:width");
    expect(entity).not.toContain("og:image:height");
  });

  it("canonical strips the ?ref= suffix while og:url keeps it (D-5)", () => {
    const html = buildOgHtml({
      ...card,
      url: `${ORIGIN}/albums/midnight-tape?ref=SHARK1`,
      canonicalUrl: `${ORIGIN}/albums/midnight-tape`,
    });
    expect(html).toContain(
      `<link rel="canonical" href="${ORIGIN}/albums/midnight-tape" />`,
    );
    expect(html).toContain(
      `<meta property="og:url" content="${ORIGIN}/albums/midnight-tape?ref=SHARK1" />`,
    );
  });

  it("includes a meta-refresh + link back into the SPA", () => {
    const html = buildOgHtml(card);
    expect(html).toContain(
      `<meta http-equiv="refresh" content="0;url=${ORIGIN}/track/abc" />`,
    );
    expect(html).toContain(`<a href="${ORIGIN}/track/abc">`);
  });
});

describe("Stack 1000 lane C — SEO & structured data (bot rail)", () => {
  const host = { displayName: "Shark King", slug: "shark-king", avatarUrl: "https://cdn.example.com/avatar.png" };

  it("C02: /free-tools resolves to its own card in the page's own words, with the fallback image", async () => {
    const card = await resolveShareCard({ kind: "free-tools", param: "" }, ORIGIN);
    expect(card?.title).toBe(
      "Free Hook & Title Check — Score Your Video Opening Instantly | Bow Down Visuals",
    );
    expect(card?.description).toContain("3 instant checks a day, no account needed");
    expect(card?.url).toBe(`${ORIGIN}/free-tools`);
    expect(card?.image).toBe(`${ORIGIN}/og-fallback.png`);
    expect(card?.robots).toBe("index, follow");
  });

  it("C02+C07: the free-tools card carries a @graph with the SoftwareApplication and the BreadcrumbList", async () => {
    const card = await resolveShareCard({ kind: "free-tools", param: "" }, ORIGIN);
    const graph = (card?.jsonLd as Record<string, unknown> | undefined)?.["@graph"] as
      | Array<Record<string, unknown>>
      | undefined;
    expect(graph).toBeDefined();
    const app = graph?.find((g) => g["@type"] === "SoftwareApplication");
    expect(app?.["name"]).toBe("Free Hook & Title Check — Score Your Video Opening Instantly");
    expect(app?.["applicationCategory"]).toBe("MultimediaApplication");
    expect((app?.["offers"] as Record<string, unknown> | undefined)?.["price"]).toBe("0");
    const crumbs = graph?.find((g) => g["@type"] === "BreadcrumbList");
    const items = crumbs?.["itemListElement"] as Array<Record<string, unknown>> | undefined;
    expect(items?.map((i) => i["name"])).toEqual(["Home", "AI Tools", "Free Hook & Title Check"]);
    expect(items?.map((i) => i["item"])).toEqual([
      `${ORIGIN}/`,
      `${ORIGIN}/tools`,
      `${ORIGIN}/free-tools`,
    ]);
  });

  /* Stack 1000 Round 2 C01–C04: the four legal pages resolve to their own
     cards in each page's own words (its usePageTitle call, en.json
     verbatim), on their own URLs, indexable — not the homepage card. */
  it.each([
    ["C01", "terms", "/terms", "Terms of Service | Bow Down Visuals", "The terms governing your use of Bow Down Visuals."],
    ["C02", "privacy", "/privacy", "Privacy Policy | Bow Down Visuals", "How Bow Down Visuals handles your data."],
    ["C03", "refund-policy", "/refund-policy", "Refund Policy | Bow Down Visuals", "Our refund policy for Visual Bucs and purchases."],
    ["C04", "moderation", "/moderation", "Moderation and Takedown Rules | Bow Down Visuals", "What is not allowed on Bow Down Visuals, how reporting and review work, the repeat-offender ladder, copyright takedowns, and appeals."],
  ])("R2-%s: %s resolves to its own card in the page's own words", async (id, kind, path, title, description) => {
    const card = await resolveShareCard({ kind: kind as "terms" | "privacy" | "refund-policy" | "moderation", param: "" }, ORIGIN);
    expect(card?.title).toBe(title);
    expect(card?.description).toBe(description);
    expect(card?.url).toBe(`${ORIGIN}${path}`);
    expect(card?.image).toBe(`${ORIGIN}/og-fallback.png`);
    expect(card?.robots).toBe("index, follow");
  });

  it("C01: buildSceneCard names the city in the title; null city keeps the directory title", () => {
    const city = buildSceneCard("Atlanta", "atlanta", ORIGIN);
    expect(city.title).toBe("Atlanta — Local Scenes | Bow Down Visuals");
    expect(city.description).toContain("Atlanta");
    expect(city.url).toBe(`${ORIGIN}/scenes/atlanta`);
    const fallback = buildSceneCard(null, "atlanta", ORIGIN);
    expect(fallback.title).toBe("Local Scenes | Bow Down Visuals");
    expect(fallback.url).toBe(`${ORIGIN}/scenes/atlanta`);
  });

  it("C04: buildPremiereCard carries BroadcastEvent JSON-LD with the real start/end and the video as workPerformed", () => {
    const source: PremiereCardSource = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      title: "Midnight Tape First Listen",
      status: "scheduled",
      scheduledAt: new Date("2026-12-08T20:00:00.000Z"),
      durationSeconds: 180,
      videoUrl: "https://cdn.example.com/premiere.mp4",
      clipThumb: "https://cdn.example.com/clip-thumb.jpg",
    };
    const card = buildPremiereCard(source, host, ORIGIN);
    expect(card.title).toBe("Midnight Tape First Listen — premiere by Shark King");
    expect(card.videoUrl).toBe("https://cdn.example.com/premiere.mp4");
    const ld = card.jsonLd as Record<string, unknown>;
    expect(ld["@type"]).toBe("BroadcastEvent");
    expect(ld["startDate"]).toBe("2026-12-08T20:00:00.000Z");
    expect(ld["endDate"]).toBe("2026-12-08T20:03:00.000Z");
    expect(ld["url"]).toBe(`${ORIGIN}/premiere/550e8400-e29b-41d4-a716-446655440000`);
    expect(ld["isLiveBroadcast"]).toBeUndefined();
    expect(ld["organizer"]).toEqual({
      "@type": "Person",
      name: "Shark King",
      url: `${ORIGIN}/artist/shark-king`,
    });
    expect(ld["workPerformed"]).toEqual({
      "@type": "VideoObject",
      name: "Midnight Tape First Listen",
      contentUrl: "https://cdn.example.com/premiere.mp4",
      thumbnailUrl: "https://cdn.example.com/clip-thumb.jpg",
    });
  });

  it("C04: a live premiere marks isLiveBroadcast, and no video URL means no workPerformed", () => {
    const card = buildPremiereCard(
      {
        id: "550e8400-e29b-41d4-a716-446655440001",
        title: "Live First Listen",
        status: "live",
        scheduledAt: "2026-12-08T20:00:00.000Z",
        durationSeconds: 0,
        videoUrl: null,
        clipThumb: null,
      },
      host,
      ORIGIN,
    );
    const ld = card.jsonLd as Record<string, unknown>;
    expect(ld["isLiveBroadcast"]).toBe(true);
    expect(ld["endDate"]).toBeUndefined();
    expect(ld["workPerformed"]).toBeUndefined();
    expect(card.videoUrl).toBeUndefined();
  });

  it("C05: buildBeatsCard carries an ItemList of Products with from-price Offers", () => {
    const beats: BeatCardSource[] = [
      { title: "Midnight Bounce", description: "Dark trap bounce.", basicPriceCents: 2999 },
      { title: "Golden Hour", description: null, basicPriceCents: 4999 },
    ];
    const card = buildBeatsCard(beats, ORIGIN);
    expect(card.title).toBe("Beat Marketplace | Bow Down Visuals");
    expect(card.url).toBe(`${ORIGIN}/beats`);
    const ld = card.jsonLd as Record<string, unknown>;
    expect(ld["@type"]).toBe("ItemList");
    expect(ld["numberOfItems"]).toBe(2);
    const items = ld["itemListElement"] as Array<Record<string, unknown>>;
    expect(items).toHaveLength(2);
    expect(items[0]?.["position"]).toBe(1);
    const product = items[0]?.["item"] as Record<string, unknown>;
    expect(product["@type"]).toBe("Product");
    expect(product["name"]).toBe("Midnight Bounce");
    expect(product["description"]).toBe("Dark trap bounce.");
    expect(product["offers"]).toEqual({
      "@type": "Offer",
      price: "29.99",
      priceCurrency: "USD",
      availability: "https://schema.org/InStock",
    });
    const product2 = items[1]?.["item"] as Record<string, unknown>;
    expect(product2["description"]).toBeUndefined();
    expect((product2["offers"] as Record<string, unknown>)["price"]).toBe("49.99");
  });

  it("C05: buildBeatsCard caps the block at 10 but reports the honest total", () => {
    const beats: BeatCardSource[] = Array.from({ length: 12 }, (_, i) => ({
      title: `Beat ${i + 1}`,
      description: null,
      basicPriceCents: 1000,
    }));
    const card = buildBeatsCard(beats, ORIGIN);
    const ld = card.jsonLd as Record<string, unknown>;
    expect(ld["numberOfItems"]).toBe(12);
    expect((ld["itemListElement"] as unknown[])).toHaveLength(10);
  });

  it("C06: buildStorefrontsCard carries a CollectionPage whose ItemList names the shops with their URLs", () => {
    const shops: ShopCardSource[] = [
      { name: "Shark Merch", handle: "shark-merch", tagline: "Gold-standard merch.", description: null },
      { name: "Neon Tapes", handle: "neon-tapes", tagline: null, description: "Limited tapes." },
    ];
    const card = buildStorefrontsCard(shops, ORIGIN);
    expect(card.title).toBe("Creator Storefronts — Bow Down Visuals");
    expect(card.url).toBe(`${ORIGIN}/storefronts`);
    const ld = card.jsonLd as Record<string, unknown>;
    expect(ld["@type"]).toBe("CollectionPage");
    expect(ld["url"]).toBe(`${ORIGIN}/storefronts`);
    const list = ld["mainEntity"] as Record<string, unknown>;
    expect(list["@type"]).toBe("ItemList");
    expect(list["numberOfItems"]).toBe(2);
    const items = list["itemListElement"] as Array<Record<string, unknown>>;
    expect(items[0]).toEqual({
      "@type": "ListItem",
      position: 1,
      name: "Shark Merch",
      url: `${ORIGIN}/shop/shark-merch`,
      description: "Gold-standard merch.",
    });
    expect(items[1]?.["url"]).toBe(`${ORIGIN}/shop/neon-tapes`);
    expect(items[1]?.["description"]).toBe("Limited tapes.");
  });
});
