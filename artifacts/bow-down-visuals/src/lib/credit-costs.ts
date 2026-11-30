/**
 * Central registry of credit costs for API endpoints.
 * Used by the credit confirmation system to show the cost before spending.
 *
 * Costs are in credits. For dynamic costs (e.g. per-second, per-minute),
 * the caller should compute the cost and pass overrideCost/overrideFeature
 * to confirmedFetch. The `cost` here is a fallback/default.
 *
 * Matching: exact endpoint, or prefix (endpoint + "/" or endpoint + "?").
 * Callers must only route actual SPENDING calls through confirmedFetch —
 * status/health/list/download endpoints stay on plain fetch.
 */
export const CREDIT_COSTS: Record<string, { cost: number; feature: string }> = {
  // ── Songs & audio ──────────────────────────────────────────────
  "/api/generate-song": { cost: 400, feature: "Generate Song" },
  "/api/song-inspo/generate": { cost: 200, feature: "Inspo Mode Song" },
  "/api/song-inspo/analyze": { cost: 0, feature: "Inspo Vibe Analysis (free)" },
  "/api/generate-song-video": { cost: 400, feature: "Generate Song + Video" },
  "/api/generate-music-audio": { cost: 400, feature: "Generate Music Audio" },
  // Extend charges creditCostForLength(extendMs) on the rail
  // (routes/generate/music-audio.ts); the FE caller (HumToSong) extends
  // by the default 30s, which prices at the first SONG_PRICE_TIERS rung
  // (400) — the same figure its overrideCost already confirms at. This
  // row records that charge so the operator can quote it (Stack-50
  // Wave 2, census Area 1 candidate 9). No charge moved.
  "/api/generate-music-audio/extend": { cost: 400, feature: "Extend Audio" }, // creditCostForLength(30s) == first SONG_PRICE_TIERS rung, routes/generate/music-audio.ts
  "/api/hum-to-song": { cost: 500, feature: "Hum to Song" },
  "/api/song-cover": { cost: 400, feature: "Song Cover" },
  "/api/song-remix": { cost: 400, feature: "Song Remix (new arrangement)" },
  "/api/song-replace-section": { cost: 300, feature: "Replace Song Section" },
  "/api/beat/generate": { cost: 300, feature: "Generate Beat" },
  "/api/producer-tag": { cost: 100, feature: "Producer Tag" },
  // Music export renders are FREE — the handlers in
  // routes/music-export.ts charge nothing for either endpoint
  // (verified handler-by-handler, Stack-25 price-registry audit).
  // The registry records 0 so the confirmation system and the
  // operator quote "free" from a source instead of a stale price.
  "/api/music/export": { cost: 0, feature: "Export Audio (free)" },
  "/api/music/preview-render": { cost: 0, feature: "Preview Render (free)" },
  "/api/voiceover/generate": { cost: 200, feature: "Voiceover" },
  "/api/clone-voice": { cost: 500, feature: "Voice Clone" },
  // Parameterized route — the :id segment is the vault id. getCreditCost
  // matches literally, so this entry records the server charge in the
  // registry; the vault page also states the price in its own copy.
  "/api/artist-vaults/:id/voice/clone": { cost: 200, feature: "Voice Clone (from recording)" },
  // Stack-50 Wave 3 (A-19): the vault's other three charging rails
  // always charged but had no registry rows, and every paid call on
  // the Artist Vault page was plain fetch — so no spend confirmation
  // ever fired. The rows now record the charges at exactly the
  // rails' figures, pinned in credit-costs-rail-truth.test.ts; the
  // page routes the paid calls through confirmedFetch with the
  // registry price as overrideCost (the :id-route pattern — the
  // registry key cannot match a real vault URL literally). Adding a
  // row never changes a charge.
  "/api/artist-vaults/:id/voice/from-song": { cost: 200, feature: "Voice From Song" }, // FROM_SONG_CREDIT_COST, routes/artist-voices.ts
  "/api/artist-vaults/:id/reference-video": { cost: 1500, feature: "Character Reference Video" }, // REF_VIDEO_CREDITS (5s × SEEDANCE_720P_CREDITS_PER_SEC_DEFAULT 300), routes/artist-vaults.ts
  "/api/artist-vaults/:id/reference-video/loop": { cost: 200, feature: "Reference Video Loop" }, // LOOP_VIDEO_CREDITS, routes/artist-vaults.ts
  "/api/album-publish": { cost: 300, feature: "Publish Album" },
  "/api/podcast/generate": { cost: 300, feature: "Generate Podcast" },
  "/api/podcast/dialogue": { cost: 300, feature: "Podcast Dialogue" },
  "/api/guest-questions": { cost: 75, feature: "Podcast Guest Questions" },
  "/api/mastering": { cost: 400, feature: "Mastering" },
  "/api/mix-master/master": { cost: 800, feature: "Master (Mix & Master)" },
  "/api/mix-master/mix": { cost: 1500, feature: "Mix — Stems (Mix & Master)" },
  "/api/stems": { cost: 400, feature: "Stem Separation" },
  "/api/stems?mode=instrumental": { cost: 300, feature: "Stem Separation — Instrumental" },
  "/api/vocal-polish": { cost: 200, feature: "Vocal Polish" },
  "/api/vocal-tune": { cost: 200, feature: "Vocal Tuning" }, // RATIFIED — owner ruling 2026-11-07
  "/api/lufs/normalize": { cost: 100, feature: "LUFS Loudness Normalize" }, // RATIFIED — owner ruling 2026-11-07
  "/api/deverb": { cost: 1000, feature: "De-Reverb" }, // RATIFIED — owner ruling 2026-11-07
  "/api/vocal-removal": { cost: 300, feature: "Vocal Removal" },
  "/api/mashup": { cost: 400, feature: "Song Mashup" },
  "/api/generate-harmony": { cost: 300, feature: "Harmony Generator (Classic doubles)" },

  // ── Video ──────────────────────────────────────────────────────

  "/api/generate-runway-clip": { cost: 400, feature: "Generate Video Clip" },
  "/api/generate-promo-clips": { cost: 100, feature: "Generate Promo Clips" },
  "/api/canvas/generate": { cost: 150, feature: "Spotify Canvas Generator" },
  "/api/streamer-clips/analyze": { cost: 300, feature: "Analyze Stream for Clips" },
  "/api/streamer-clips/cut": { cost: 200, feature: "Cut Stream Clip" },
  /* Auto-Clipper scan (stack1600 step 4, the price-registry step
     step 2 deferred here): the registry records the BASE price —
     300 VB for the first hour. The scan is length-priced server-side
     (autoClipperScanPriceVb in lib/clipper-scan.ts): +150 VB per
     additional STARTED hour, so a 3-hour stream scans for 600.
     Callers that know the source's duration pass
     autoClipperScanPriceVb(durationSec) (lib/auto-clipper.ts) as
     overrideCost so the confirmation quotes the exact tiered price
     the server will charge — the transcription / lip-sync pattern. */
  "/api/auto-clipper/scans": { cost: 300, feature: "Auto-Clipper Scan (300 Bucs first hour, +150 per extra hour)" },
  "/api/generate-video-plan": { cost: 200, feature: "Video Plan" },
  "/api/generate/ai-edit-plan": { cost: 100, feature: "Edit Plan" },
  "/api/auto-video-plan": { cost: 200, feature: "Auto Video Plan" },
  /* Lip Sync is duration-tiered server-side (owner ruled 2026-11-02,
     stack1400): the registry records the BASE price — 300 VB for a
     clip of ≤50s. A 50–60s clip costs 600 VB; callers that know the
     clip's real duration pass lipSyncCostForDurationSec(duration) as
     overrideCost so the confirmation quotes the tiered price the
     server will actually charge. Clips over 60s keep the base price
     (the server fails them over the provider limit and refunds). */
  "/api/lip-sync": { cost: 300, feature: "Lip Sync" },
  "/api/lip-sync/run-all": { cost: 300, feature: "Lip Sync — Run All (per scene)" },
  "/api/export-final-video": { cost: 400, feature: "Export Final Video" },
  "/api/export-quality/estimate": { cost: 0, feature: "Export Size Estimate (free)" },
  "/api/export-quality": { cost: 400, feature: "Quality-Controlled Export" },
  "/api/carousel/export": { cost: 100, feature: "Carousel Export" },
  "/api/books/ai/assist": { cost: 100, feature: "Thy Books AI Writing Assist" },
  /* The cover rail serves at /api/books/:id/cover/generate (the id sits
     mid-path) — recorded in the rail's true shape, like the vault and
     live-streams entries. The old "/api/books/cover/generate" key could
     never match the served rail in any lookup, which also kept the
     operator KB from attaching this price to the Books entry. */
  "/api/books/:id/cover/generate": { cost: 200, feature: "Thy Books AI Cover Generation" },
  // ── Video processing (editor tools) ──────────────────────────
  "/api/stabilize": { cost: 300, feature: "Video Stabilization" },
  "/api/apply-speed": { cost: 150, feature: "Speed Preset" },
  "/api/color-grade": { cost: 150, feature: "Color Grade" },
  // AI background plate generation (gated, no key yet); price RATIFIED — owner ruling 2026-11-07
  "/api/bg-generate": { cost: 200, feature: "Background Plate" },
  "/api/video-template/apply": { cost: 250, feature: "Apply Video Template" },
  "/api/split-screen/apply": { cost: 200, feature: "Split-Screen Grid" },
  "/api/export-multi-ratio": { cost: 100, feature: "Multi-Ratio Export (per ratio)" },
  // Subject-tracking reframe — mirrors REFRAME_COST in the server route
  // (routes/generate/auto-reframe.ts, env REFRAME_CREDITS, default 200).
  // This registry entry is the client's single copy of the price: the
  // editor card reads it via getCreditCost and confirmedFetch shows it
  // in the spend confirmation before anything charges.
  "/api/auto-reframe": { cost: 200, feature: "Smart Reframe — Subject Tracking" },
  "/api/extract-audio": { cost: 50, feature: "Extract Audio" },
  // Mirrors PRO_TOOLS_AI_CREDITS in the server route
  // (routes/generate/pro-tools-ai.ts, env PRO_TOOLS_AI_CREDITS,
  // default 100) — the rail charges 100 Visual Bucs.
  "/api/pro-tools/auto-grade": { cost: 100, feature: "Auto Grade" },
  "/api/apply-lut": { cost: 150, feature: "LUT Apply" },
  "/api/slow-motion": { cost: 300, feature: "AI Slow Motion" },
  "/api/cinematic-fx": { cost: 150, feature: "Cinematic FX Render" },
  "/api/freeze-frame": { cost: 150, feature: "Freeze Frame" },
  "/api/apply-mask": { cost: 200, feature: "Mask Effect" },
  "/api/motion-track/track": { cost: 350, feature: "Motion Tracking" },
  "/api/motion-track/apply": { cost: 350, feature: "Motion Track Burn-in" },
  "/api/upscale": { cost: 300, feature: "Upscale" },
  "/api/upscale/image": { cost: 300, feature: "Upscale Image" },
  // Official price — AI Upscale is 1,500 VB (owner ruling A-05,
  // 2026-10-24); mirrors GENERATIVE_UPSCALE_CREDIT_COST in the server
  // route (routes/generate/upscale-generative.ts). NOT a placeholder.
  "/api/ai-upscale": { cost: 1500, feature: "Generative AI Upscale" },
  /* Avatar Presenter is PER-MINUTE priced (owner ruling Nov 13 2026,
     replacing the Oct 24 2026 flat 1,200 VB): 1,500 VB per minute of
     output, rounded up, 5-minute maximum — the server estimates the
     minutes from the script BEFORE charging (150 words/min, in
     routes/generate/avatar-presenter.ts) and refuses a script
     estimating over 5 minutes pre-charge. The registry records the
     PER-MINUTE RATE (the video translator's convention); callers
     that know the script pass avatarPresenterCostForScript(script)
     as overrideCost so the confirmation quotes the exact price the
     server will charge, never the bare rate for a long script. */
  "/api/avatar-presenter": { cost: 1500, feature: "Avatar Presenter (1,500 VB per minute of video)" },
  "/api/singing-voice": { cost: 800, feature: "Singing-Voice Conversion" }, // RATIFIED — owner ruling 2026-11-07
  // Price RESOLVED (stack50 money-rails): the rail is live and has
  // always charged 200 (WATERMARK_REMOVAL_CREDIT_COST in
  // routes/generate/watermark-removal.ts); the registry records that
  // standing charged price — no amount changed. Display is pinned to
  // the rail by credit-costs-rail-truth.test.ts.
  "/api/watermark-removal": { cost: 200, feature: "Remove Watermark" },
  "/api/video-translator/translate": { cost: 500, feature: "Video Translator (500 VB per minute per language)" },
  "/api/analyze-sections": { cost: 100, feature: "Analyze Song Sections" },
  /* Transcription is LENGTH-PRICED (owner ruling 2026-11-02, stack1400):
     100 VB covers the first 5 minutes, then +20 VB per additional
     minute, rounded up — the server measures the real bytes with
     ffprobe before charging (lib/transcription-pricing.ts on the
     server). The registry records the BASE price; callers that know
     the file's real duration pass transcribeCostForDurationSec(duration)
     as overrideCost so the confirmation quotes the exact tiered price
     the server will charge, never the flat base for a long file. */
  "/api/transcribe": { cost: 100, feature: "Transcribe Audio" },
  "/api/transcribe-url": { cost: 100, feature: "Transcribe" },
  "/api/remove-fillers/analyze": { cost: 200, feature: "Filler-Word Remover" },
  "/api/auto-chapters": { cost: 150, feature: "Auto Chapters" },
  "/api/mix-plan": { cost: 200, feature: "Mix Plan" },

  // ── Images & design ────────────────────────────────────────────
  "/api/generate-artist-image": { cost: 200, feature: "Generate Artist Image (Pro)" },
  // Wallpapers: branded renders are FREE (branding is on by default and
  // every piece is promotional). Clean (unbranded) renders pass
  // overrideCost 400 at the call site, mirroring CLEAN_RENDER_COST in
  // api-server routes/wallpapers.ts (mapped from the export-final-video
  // clean-export rail, pending owner confirmation). The screensaver loop
  // mirrors SCREENSAVER_RENDER_COST in the same route — the living
  // wallpaper, priced 300 by the owner's Oct 27, 2026 ruling (ruled by
  // delegation: "do the prices as you recommend").
  // pack-download charges nothing, so it stays off this registry.
  "/api/wallpapers/render": { cost: 0, feature: "Wallpaper Render (branded — free)" },
  "/api/wallpapers/screensaver-render": { cost: 300, feature: "Screensaver Loop Render" },
  // Pack of 10 clean wallpapers: mirrors PACK_OF_10_COST in api-server
  // routes/wallpapers.ts — the owner's ruled bundle price (Oct 27, 2026,
  // ruled by delegation; built for price-accuracy audit #6, Nov 2, 2026).
  // One flat charge for exactly ten clean renders, never per-render.
  "/api/wallpapers/pack-of-10": { cost: 500, feature: "Wallpaper Pack of 10 (clean)" },
  // Single-shot thumbnail: the rail (routes/generate/thumbnail.ts)
  // charges TEXT_CREDIT_COST 100 + IMAGE_CREDIT_COST 200 = 300 when the
  // image lands, and its 402 pre-check requires the full 300 up front.
  // The registry records the delivered 300 (Stack-28 item 5, A2-08) —
  // the old 100 was the failure-path price only.
  "/api/generate-thumbnail": { cost: 300, feature: "Generate Thumbnail" },
  "/api/thumbnail-generator": { cost: 200, feature: "Generate Thumbnail" },
  "/api/thumbnail-test": { cost: 200, feature: "Thumbnail A/B Test" },
  "/api/thumbnail-test/improve": { cost: 200, feature: "Thumbnail A/B Apply Suggestions" },
  "/api/generate-logo": { cost: 100, feature: "Logo Generator" },
  "/api/generate-intro-outro": { cost: 750, feature: "Intro/Outro Generator" },
  // W9-A04: the ffmpeg intro/outro rail (routes/generate/intro-outro-ffmpeg.ts,
  // INTRO_OUTRO_COST 350) — distinct from the Seedance /generate-intro-outro
  // rail above. No FE caller yet; the row is the price record meanwhile.
  "/api/intro-outro": { cost: 350, feature: "Intro/Outro Generator" },
  "/api/cover-art": { cost: 200, feature: "Cover Art" },
  "/api/merch/design": { cost: 300, feature: "Merch Design" },
  "/api/stream-pack/generate": { cost: 100, feature: "Stream Pack Generator" },
  // Photo tool prices RATIFIED as-is — owner ruling 2026-11-07 (headshot, product photo packshot + lifestyle, photo enhance, photo backdrop).
  "/api/generate-headshot": { cost: 100, feature: "Headshot" },
  "/api/generate-product-photo": { cost: 100, feature: "Product Photo (Packshot)" },
  // Lifestyle variant of the same rail: when shotType is "lifestyle"
  // the rail charges 150 (its own LIFESTYLE_CREDITS, RATIFIED as-is —
  // owner ruling 2026-11-07). Recorded as its own explicit row
  // (A-07 — owner ruling 2026-11-11: keep 150 and lock it into the
  // central list) so the ratified lifestyle price can never be
  // silently pulled down to the 100 packshot base by a reader of
  // this registry. Callers that know the shot type read this row via
  // getCreditCost("/api/generate-product-photo?shotType=lifestyle"),
  // the stems?mode=instrumental variant-key precedent.
  "/api/generate-product-photo?shotType=lifestyle": { cost: 150, feature: "Product Photo (Lifestyle)" },
  "/api/photo-enhance": { cost: 100, feature: "Photo Enhance" },
  // Price RESOLVED (stack50 money-rails): the rail is live and has
  // always charged 200 (BG_REMOVAL_COST in
  // routes/generate/background-removal.ts); the registry records that
  // standing charged price — no amount changed. Display is pinned to
  // the rail by credit-costs-rail-truth.test.ts. (Distinct from the
  // ratified "Background generate 200" on /api/bg-generate.)
  "/api/remove-background": { cost: 200, feature: "Background Removal" },
  "/api/photo-backdrop": { cost: 100, feature: "Photo Backdrop" },
  // Priced by pack size on the rail (routes/generate/
  // sample-pack-pricing.ts): SAMPLE_PACK_10_CREDITS = 500 is the
  // base figure this registry records; the 25-pack is 1,200 and the
  // 50-pack 2,000, passed by the caller as the computed cost.
  "/api/sample-pack/generate": { cost: 500, feature: "Sample Pack Generator" },
  "/api/jewelry/design": { cost: 200, feature: "Jewelry Design" },
  // Mirrors JEWELRY_STL_CREDIT_COST in the server pricing module
  // (routes/generate/jewelry-pricing.ts) — the rail charges 400.
  "/api/jewelry/export-stl": { cost: 400, feature: "Export Jewelry STL" },
  "/api/jewelry/consult": { cost: 100, feature: "Jewelry Consult" },
  // The estimate handler (routes/generate/jewelry.ts) is a pure
  // calculator and charges nothing — the registry records it free.
  "/api/jewelry/estimate": { cost: 0, feature: "Jewelry Estimate (free)" },

  // ── Audio AI ───────────────────────────────────────────────────
  "/api/generate-sfx": { cost: 100, feature: "Generate SFX" },
  "/api/audio-cleanup": { cost: 300, feature: "Audio Cleanup" },

  // ── AI text / copilots (1 credit) ──────────────────────────────
  // /api/chat (the direct chat rail): getChatCreditCost() in
  // api-server/src/lib/ai-chat-assistant.ts defaults CHAT_CREDIT_COST
  // to 0 — the registry records that actual default. DECIDED (owner
  // ruling, Oct 27): /api/chat carries NO separate charge; charged
  // tools carry their own prices. An explicit env setting > 0 still
  // wins on the rail. The live chat widget does NOT use this rail:
  // it posts to the free /api/free-chat.
  "/api/chat": { cost: 0, feature: "Chat Message (free)" },
  // Spoken replies: mirrors CHAT_SPEAK_CREDITS in api-server
  // routes/chat-speak.ts — the rail charges 100 per spoken reply
  // (owner ruling, Oct 20, 2026: spoken replies cost a small Visual
  // Bucs price each), charged before synthesis under an idempotency
  // key; any provider or storage failure refunds in full and voids
  // the key, so a failed speak nets zero. The drawer never reads its
  // price from this row — it reads GET /api/chat/speak/status live —
  // the row exists so the operator's knowledge base can quote the
  // price (QC-200 fix #14: without it the operator denied the
  // feature exists).
  "/api/chat/speak": { cost: 100, feature: "Spoken Reply" },
  "/api/hook-studio": { cost: 100, feature: "Hook Studio" },
  "/api/virality-check": { cost: 200, feature: "Virality Pre-Flight Check" },
  "/api/analytics-hub/insights": { cost: 200, feature: "Growth Plan" },
  "/api/analytics/insights": { cost: 100, feature: "Analytics Insights" },
  "/api/analytics/suggestions": { cost: 100, feature: "Analytics Content Suggestions" },
  "/api/monetization-coach": { cost: 100, feature: "Monetization Coach" },
  "/api/ai-coach": { cost: 100, feature: "AI Performance Coach" },
  "/api/analyze-niche": { cost: 150, feature: "Niche Analyzer" },
  "/api/validate-idea": { cost: 75, feature: "Idea Validator" },
  "/api/analyze-hook": { cost: 75, feature: "Hook Analyzer" },
  "/api/retention-doctor": { cost: 150, feature: "AI Retention Doctor" },
  "/api/competitor-analysis": { cost: 200, feature: "Competitor Tracker" },
  "/api/script-writer": { cost: 200, feature: "Script Writer" },
  "/api/title-studio": { cost: 100, feature: "Title Studio" },
  "/api/seo-score": { cost: 75, feature: "Video SEO Score" },
  "/api/caption-styler": { cost: 300, feature: "Caption Styler" },
  "/api/auto-captions": { cost: 300, feature: "Auto-Captions" },
  "/api/translate-captions": { cost: 50, feature: "Translate Captions (per language)" },
  "/api/generate-cta": { cost: 50, feature: "Generate CTA" },
  "/api/karaoke-video": { cost: 300, feature: "Karaoke Video" },
  "/api/lyric-video/align": { cost: 200, feature: "AI Lyric Alignment (synced lyrics)" },
  // Stack-50 Wave 3 (A-18): the render rail always charged 500
  // (LYRIC_RENDER_CREDIT_COST, routes/generate/lyric-video.ts) but
  // had no registry row, and the Lyric Video page called plain fetch
  // — so no spend confirmation ever fired on the page. The row now
  // records the charge; pinned in credit-costs-rail-truth.test.ts.
  // Adding a row never changes a charge.
  "/api/lyric-video/render": { cost: 500, feature: "Lyric Video Render" }, // LYRIC_RENDER_CREDIT_COST, routes/generate/lyric-video.ts
  // Stack-50 Wave 3 (A-22): the Smart Clips render rail always
  // charged SMART_CLIPS_PER_CLIP × approved clips
  // (routes/generate/video-to-shorts.ts) but had no registry row —
  // the World RepurposeDesk confirms via an explicit overrideCost,
  // but the operator could not quote the price and any caller
  // without an override would charge silently. The row records the
  // per-clip charge; pinned in credit-costs-rail-truth.test.ts.
  // Adding a row never changes a charge. (The /smart-clips/propose
  // rail charges nothing and stays unregistered.)
  "/api/smart-clips": { cost: 200, feature: "Smart Clips (per clip)" }, // SMART_CLIPS_PER_CLIP, routes/generate/video-to-shorts.ts
  "/api/audiogram": { cost: 250, feature: "Audiogram Visualizer" },
  "/api/loop-video": { cost: 150, feature: "Loop Video" },
  "/api/meme": { cost: 100, feature: "Meme Generator" },
  // Stack-28 item 3 (A2-04): the pre-x100 stale family — these eight
  // actions displayed 1–2 VB in their section copy while their rails
  // charge 100–200 VB, and none had a registry entry, so the stale copy
  // was the only price shown. Every figure below is the rail constant's
  // own default, re-derived in credit-costs-rail-truth.test.ts:
  // meme-machine CAPTIONS_CREDITS 100, style-stealer ANALYZE_CREDITS
  // 200, three-second-lab OPENINGS_CREDITS 200, stream-copilot
  // PREP_CREDITS / CLIP_PLAN_CREDITS 100 each, trend-jacker
  // DRAFT_CREDITS 200, lyric-stories CREDITS_PER_CARD 200 (per card —
  // the rail multiplies by the card count), community
  // MODERATE/SENTIMENT/SUPERFAN credits 100 each (moderation is per
  // 50-comment batch; /api/comment-replies above is the fourth
  // community tool at 100).
  "/api/meme-machine/captions": { cost: 100, feature: "Meme Machine Captions" },
  "/api/style-stealer/analyze": { cost: 200, feature: "Style Stealer Analysis" },
  "/api/three-second-lab/openings": { cost: 200, feature: "3-Second Lab Openings" },
  "/api/stream-copilot/prep": { cost: 100, feature: "Stream Copilot Prep" },
  "/api/stream-copilot/clip-plan": { cost: 100, feature: "Stream Copilot Clip Plan" },
  "/api/trend-jacker/draft": { cost: 200, feature: "Trend Jacker Draft" },
  "/api/lyric-stories/generate": { cost: 200, feature: "Lyric Stories (per card)" },
  "/api/community/moderate": { cost: 100, feature: "Community Moderation (per 50 comments)" },
  "/api/community/sentiment": { cost: 100, feature: "Community Sentiment Report" },
  "/api/community/superfans": { cost: 100, feature: "Community Superfan Scan" },
  "/api/social-kit": { cost: 400, feature: "Social Media Kit" },
  "/api/promo-cards": { cost: 100, feature: "Release Promo Cards" },
  "/api/clip-description": { cost: 50, feature: "Clip Description" },
  "/api/thumbnail-ab": { cost: 300, feature: "Thumbnail A/B Test" },
  "/api/style-subtitles": { cost: 200, feature: "Subtitle Burn-In" },
  "/api/comment-replies": { cost: 100, feature: "Comment Replies" },
  "/api/trend-predictor": { cost: 100, feature: "Trend Predictor" },
  "/api/trend-predictor/forecast": { cost: 200, feature: "Trend Forecast" },
  "/api/channel-audit": { cost: 300, feature: "Channel Audit" },
  "/api/sponsors/pitch": { cost: 100, feature: "Sponsor Pitch" },
  "/api/sponsors/match": { cost: 100, feature: "Sponsor Match" },
  "/api/sponsors/deals": { cost: 500, feature: "Sponsor Deals" },
  "/api/outreach": { cost: 200, feature: "Outreach" },
  "/api/sync-pitch/one-sheet": { cost: 150, feature: "Sync One-Sheet" },
  "/api/sponsor-read": { cost: 100, feature: "Sponsor Read" },
  "/api/generate-invoice": { cost: 50, feature: "Generate Invoice" },
  "/api/catalog-vault/vault": { cost: 200, feature: "Catalog Vault — permanent release hosting" },
  "/api/shoutouts/ai-message": { cost: 100, feature: "Shoutout Message" },
  // Stack-50 Wave 3 (A-20): the Priority DM send rail always charged
  // the ruled platform price (PRIORITY_DM_PRICE_VB, lib/priority-dms.ts)
  // but had no registry row, and the composer sent through the plain
  // injected api.post — so the standard spend confirmation never
  // fired (the panel's inline purchase statement stays as the
  // pre-send copy). The row now records the charge; pinned in
  // credit-costs-rail-truth.test.ts. Adding a row never changes a
  // charge.
  "/api/priority-dms/send": { cost: 100, feature: "Priority DM" }, // PRIORITY_DM_PRICE_VB, lib/priority-dms.ts (rail: routes/priority-dms.ts)
  // Stack-50 Wave 3 (A-21): the Theme Pack purchase rail always
  // charged THEME_PACK_PRICE_VB (routes/theme-packs.ts) but had no
  // registry row, and the desk bought with plain fetch — so the
  // standard spend confirmation never fired. The row now records
  // the charge; pinned in credit-costs-rail-truth.test.ts. Adding a
  // row never changes a charge.
  "/api/theme-packs/purchase": { cost: 1000, feature: "Theme Pack" }, // THEME_PACK_PRICE_VB, routes/theme-packs.ts
  "/api/press-kit/generate": { cost: 300, feature: "Press Kit Generator" },
  // Parameterized route — the :id segment is the kit id. getCreditCost
  // matches literally, so this entry records the server charge in the
  // registry; the press-kit page states the price in its own copy.
  "/api/press-kit/:id/regenerate-bio": { cost: 100, feature: "Press Kit Bio Refresh" },
  "/api/press-release": { cost: 100, feature: "Press Release Generator" },
  "/api/gamers/ideas": { cost: 100, feature: "Gamer Content Ideas" },
  "/api/show-finder/pitch": { cost: 100, feature: "Show Pitch Draft" },
  "/api/show-finder": { cost: 200, feature: "Show Finder" },
  "/api/brand-deals/outreach": { cost: 100, feature: "Brand Outreach Draft" },
  "/api/brand-deals": { cost: 200, feature: "Brand Deal Finder" },
  "/api/live-shopping/ai-description": { cost: 100, feature: "Product Description" },
  "/api/randomizer": { cost: 100, feature: "Content Randomizer" },
  "/api/sound-finder/match": { cost: 100, feature: "Sound Finder" },
  // Mirrors COLLAB_MATCH_CREDITS in the server route
  // (routes/generate/collabs.ts, env COLLAB_MATCH_CREDIT_COST,
  // default 100) — the rail charges 100 Visual Bucs per report.
  "/api/collabs/match": { cost: 100, feature: "Collab Match Report" },
  "/api/content-calendar": { cost: 150, feature: "Content Calendar" },
  "/api/release-checklist": { cost: 200, feature: "Release Checklist" },

  // ── Storefronts ────────────────────────────────────────────────
  "/api/shops/ai/shop-description": { cost: 100, feature: "Shop Description" },
  "/api/shops/ai/product-description": { cost: 100, feature: "Product Description" },
  "/api/shops/ai/product-image": { cost: 100, feature: "Product Image" },

  // ── Creator profiles: AI Page Designer ─────────────────────────
  "/api/ai-page-designer/theme": { cost: 400, feature: "AI Page Designer — Full Page Design" },
  "/api/ai-page-designer/bio": { cost: 100, feature: "AI Page Designer — Bio Writer" },
  "/api/ai-page-designer/banner": { cost: 200, feature: "AI Page Designer — Banner Art" },
  "/api/ai-page-designer/upload": { cost: 0, feature: "Profile Image Upload (free)" },

  // ── Social publishing ──────────────────────────────────────────
  "/api/social/instagram/publish": { cost: 100, feature: "Publish to Instagram" },
  "/api/social/facebook/publish": { cost: 100, feature: "Publish to Facebook" },
  "/api/social/tiktok/publish": { cost: 100, feature: "Publish to TikTok" },
  "/api/social/x/publish": { cost: 100, feature: "Publish to X" },
  "/api/generate-community-post": { cost: 50, feature: "Generate Community Post" },
  "/api/posts/assist": { cost: 100, feature: "Post Assist — Write It For Me" },
  "/api/best-time": { cost: 75, feature: "Best Time to Post" },

  // ── Link-in-Bio ────────────────────────────────────────────────
  "/api/bio-publish": { cost: 100, feature: "Publish Link-in-Bio Page" },

  // ── Stock media (editor Media rail) ────────────────────────────
  "/api/stock/search": { cost: 0, feature: "Stock Media Search (free)" },
  "/api/stock/import": { cost: 50, feature: "Stock Media Import" },

  // ── Wave 8 ─────────────────────────────────────────────────────
  "/api/wave8/thumbnail-ab/variants": { cost: 75, feature: "Thumbnail A/B Variants" },
  "/api/wave8/caption-styler/burn": { cost: 100, feature: "Styled Caption Burn-in" },
  "/api/wave8/calendar/autofill": { cost: 150, feature: "Content Calendar Auto-Fill" },
  "/api/wave8/hook-rewriter/rewrite": { cost: 50, feature: "Hook Rewriter" },
  "/api/wave8/adlib/generate": { cost: 150, feature: "Ad-Lib Generator" },
  "/api/wave8/highlights/cut": { cost: 300, feature: "Stream Highlight Auto-Editor" },
  "/api/wave8/merch-drop/plan": { cost: 100, feature: "Merch Drop Planner" },
  "/api/wave8/media-kit/generate": { cost: 100, feature: "Media Kit Builder" },
  "/api/wave8/splits/pdf": { cost: 50, feature: "Royalty Split Sheet PDF" },
  "/api/sponsors/pipeline/followup": { cost: 50, feature: "Sponsor Follow-up Draft" },
  // Wave 9 — Suno + CapCut + directing layer (export-everywhere skipped: multi-ratio export already exists)
  "/api/wave9a/structure/generate": { cost: 200, feature: "Song Structure Builder" },
  "/api/wave9a/lyrics/timing": { cost: 50, feature: "Lyrics-to-Timeline" },
  "/api/wave9b/beats/detect": { cost: 150, feature: "Beat-Sync Cuts" },
  "/api/wave9b/templates/apply": { cost: 100, feature: "Timeline Edit Recipes" },
  "/api/wave9b/bg/charge": { cost: 200, feature: "Background Replace" },
  "/api/wave9c/direct/edit": { cost: 150, feature: "Voice-Directed Edits" },
  "/api/wave9d/director/plan": { cost: 150, feature: "Character Director" },
  "/api/wave9d/camera/prompt": { cost: 100, feature: "Camera Move Planner" },

  // ── Waves 3/4 + stack surfaces ──────────────────────────────────
  // Server charges that landed without a registry row (the operator
  // knowledge base prices from this registry, so an unregistered
  // charge is a price the operator cannot quote). Every figure below
  // is the server constant's own default, cross-checked at knowledge
  // generation time (SERVER_PRICE_LINKS in the generator):
  // WEBSITE_BUILD_CREDITS / WEBSITE_EDIT_CREDITS (routes/generate/
  // website-builder.ts) and PLAYLIST_PITCH_CREDIT_COST (routes/
  // generate/playlist-pitch.ts). Saving a builder project, its
  // versions, and restores charge nothing — only generate/edit do.
  "/api/website-builder/generate": { cost: 3000, feature: "Website Build" },
  "/api/website-builder/edit": { cost: 200, feature: "Website Edit" },
  "/api/website-builder/projects": { cost: 0, feature: "Save Website Project (free)" },
  "/api/playlist-pitch/kit": { cost: 200, feature: "Playlist Pitch Kit" },
  // Stack1400 parity-wave registry completion: the in-World desks for
  // these four families charged through explicit per-desk overrides
  // because the registry had no rows for their rails. Every figure is
  // the server constant's own default (env-overridable on the rail,
  // default rules — same convention as the rows above), pinned by
  // credit-costs-rail-truth.test.ts:
  // LABEL_PITCH_CREDIT_COST (routes/generate/label-pitch.ts).
  "/api/label-pitch/kit": { cost: 300, feature: "Label Pitch Demo Kit" },
  // EMAIL_NEWSLETTER_CREDIT_COST (routes/generate/email-list-helpers.ts).
  "/api/email-list/newsletter": { cost: 100, feature: "AI Newsletter Draft" },
  // ACADEMY_CREDIT_COST (routes/generate/academy.ts) — one constant
  // charges all three academy actions.
  "/api/academy/learning-path": { cost: 100, feature: "Academy Learning Path" },
  "/api/academy/lesson": { cost: 100, feature: "Academy Lesson" },
  "/api/academy/ask": { cost: 100, feature: "Academy Ask the Coach" },
  // CONCEPT_CREDITS / CLIP_DETECT_CREDITS (routes/generate/movies.ts,
  // env MOVIE_CONCEPT_CREDIT_COST / CLIP_DETECT_CREDIT_COST).
  "/api/movies/concept": { cost: 400, feature: "Movie/Series Concept" },
  // DETECTION_CREDITS (routes/generate/media-detector.ts, env
  // MEDIA_DETECTION_CREDIT_COST) — the /detector page's CREDIT_COST
  // badge agrees at 200. Added stack1500 parity wave #3 so the
  // in-World Detector Desk reads its price from the registry.
  "/api/detect/media": { cost: 200, feature: "AI Media Detection" },
  "/api/movies/clip-detect": { cost: 300, feature: "Stream Clip Detection" },
  // INTERVIEW_PREP_CREDIT_COST / INTERVIEW_FEEDBACK_CREDIT_COST
  // (routes/generate/interview-prep.ts) — the /interview-prep page's
  // header figures agree (200 per session, 100 per practice answer).
  "/api/interview-prep/session": { cost: 200, feature: "Interview Prep Session" },
  "/api/interview-prep/feedback": { cost: 100, feature: "Interview Practice Feedback" },
  // SETLIST_FLOW_CREDIT_COST (routes/generate/setlist.ts) — the
  // builder itself is free; only the AI flow suggestion charges.
  "/api/setlist/flow": { cost: 100, feature: "Setlist Flow Suggestion" },
  // TOUR_PLANNER_CREDIT_COST (routes/generate/tour-planner.ts) —
  // tour-date CRUD is free; only the AI routing + budget optimizer
  // charges, under the ledger action "Tour Planner — AI routing +
  // budget" (the registry feature carries the same words). Added
  // stack1600 wave 4 so the in-World Tour desk reads its price
  // from the registry — the /tour page hardcodes its badge today;
  // the rail constant is the truth.
  "/api/tour/optimize": { cost: 300, feature: "Tour Planner — AI routing + budget" },
  // LLC_GUIDE_CREDIT_COST (routes/generate/llc-guide.ts) — one
  // constant charges both the Q&A and the filing plan.
  "/api/llc-guide/ask": { cost: 100, feature: "LLC Guide Answer" },
  "/api/llc-guide/plan": { cost: 100, feature: "LLC Guide Plan" },
  // COPYRIGHT_DRAFT_CREDITS / COPYRIGHT_ASK_CREDITS
  // (routes/generate/copyright.ts) — the /copyright page's header
  // figures agree (100 each).
  "/api/copyright/draft": { cost: 100, feature: "Copyright Filing Draft" },
  "/api/copyright/ask": { cost: 100, feature: "Copyright Answer" },
  // BRAND_CALC_CREDIT_COST (routes/generate/brand-calculator.ts) —
  // the /brand-calculator page's CREDIT_COST badge agrees at 200.
  "/api/brand-calculator/calculate": { cost: 200, feature: "Brand Deal Calculator" },
  // Free actions (cost 0, same pattern as Inspo Vibe Analysis and
  // Stock Media Search above): the surface's route handlers charge
  // nothing, and the registry records that so the operator can say
  // "free" from a source instead of guessing.
  "/api/playlist-pitch/tracker": { cost: 0, feature: "Pitch Tracker & Deadlines (free)" },
  "/api/tutorials": { cost: 0, feature: "How-To Tutorials (free)" },
  "/api/dj/analyze": { cost: 0, feature: "DJ Set Prep (free)" },
  "/api/live-streams/:id/guest-invites": { cost: 0, feature: "Live Guest Invites (free)" },
  "/api/live-streams/ingest-key": { cost: 0, feature: "Stream Key (free)" },
  "/api/catalog-import/scan": { cost: 0, feature: "Catalog Import (free)" },
  "/api/move-home/draft": { cost: 0, feature: "Move Home (free)" },
  "/api/social-proof/refresh": { cost: 0, feature: "Social Proof (free)" },
  "/api/storefront/claim": { cost: 0, feature: "Lead Magnet Claim (free)" },
  "/api/artist-vaults/:id/identity-photos": { cost: 0, feature: "Identity Set Photos (free)" },

  // ── Price-coherence backfill (2026-11-03 census): these rails always
  // charged; their pages/desks quoted server constants directly, so the
  // registry (and therefore the operator KB) had no row to quote from.
  // Each value mirrors the named server constant; the rail-truth suite
  // pins every one. Adding a row never changes a charge — it only makes
  // the price quotable. (Join #2 note: six of the census rows duplicated
  // rows the parity wave-3 desks had already registered at identical
  // costs — llc-guide ×2, detect/media, brand-calculator, interview-prep
  // ×2. The wave-3 rows stand as the single registrations; the costs
  // never differed.)
  "/api/songs/:id/remix": { cost: 300, feature: "Song Remix (Library)" }, // REMIX_CREDIT_COST, routes/songs.ts
  "/api/remove-video-background": { cost: 500, feature: "Remove Video Background" }, // VIDEO_BG_REMOVAL_COST
  "/api/ai-interview/questions": { cost: 100, feature: "AI Interview — Questions" },
  "/api/ai-interview/package": { cost: 200, feature: "AI Interview — Package" },
  "/api/promo-generator": { cost: 100, feature: "Promo Generator" }, // PROMO_GENERATOR_CREDITS
  "/api/brand-kit": { cost: 200, feature: "Brand Kit" }, // BRAND_KIT_COST (POST generate; GET is free)
  "/api/contracts/analyze": { cost: 300, feature: "Contract Analyzer" }, // CONTRACT_ANALYSIS_CREDITS
  "/api/contracts/generate": { cost: 300, feature: "Contract Generation" }, // CONTRACT_GENERATION_CREDITS (default; surfaces display the rail's /generate/status value live)
  "/api/cover-in-motion/animate": { cost: 400, feature: "Cover in Motion" }, // MOTION_CREDIT_COST
  "/api/finish-my-song/complete": { cost: 400, feature: "Finish My Song" }, // FINISH_CREDIT_COST
  "/api/rate-my-mix/analyze": { cost: 100, feature: "Rate My Mix" }, // MIX_CREDIT_COST
  "/api/scheduler/posts": { cost: 100, feature: "Schedule Post (reservation)" }, // SCHEDULER_POST_CREDITS — reserved at booking, refunded on cancel
  "/api/scheduler/best-time": { cost: 100, feature: "Scheduler Best Time" }, // SCHEDULER_BEST_TIME_CREDITS — distinct endpoint from /api/best-time (75)
  "/api/ugc-ads/persona": { cost: 100, feature: "UGC Persona" }, // UGC_PERSONA_CREDIT_COST
  "/api/ugc-ads/:id/generate": { cost: 400, feature: "UGC Video" }, // UGC_VIDEO_CREDIT_COST (= GEN45_CREDIT_COST)
  "/api/memberships/ai-perks": { cost: 100, feature: "Membership AI Perks" }, // MEMBERSHIPS_AI_CREDITS
  "/api/royalties/insights": { cost: 100, feature: "Royalty Insights" }, // ROYALTY_INSIGHTS_CREDITS
  "/api/beats/:id/ai-tags": { cost: 100, feature: "AI Beat Tags" }, // BEAT_AI_TAGS_CREDIT_COST
  "/api/contests/:id/announce": { cost: 100, feature: "Contest Winner Announcement" }, // CONTEST_ANNOUNCE_CREDIT_COST
  "/api/distribution/metadata": { cost: 100, feature: "Distribution Metadata AI" }, // AI_CREDIT_COST, routes/generate/distribution.ts
  "/api/distribution/strategy": { cost: 100, feature: "Distribution Strategy AI" }, // AI_CREDIT_COST, routes/generate/distribution.ts
  "/api/distribution/releases/:id/submit": { cost: 1000, feature: "Distribution Release Submission (base tier)" }, // DISTRIBUTION_RELEASE_CREDITS base; Growth 2000 / Scale 3000 tiers via override

  // ── Stack-50 money-rails registration: these rails always charged;
  // they had no registry row at all, so the operator could not quote
  // them and (for Podcast Multiply) the spend confirmation never
  // fired — confirmedFetch only confirms when the registry or an
  // override names a cost. Every figure below is the server
  // constant's own default, pinned by credit-costs-rail-truth.test.ts.
  // Adding a row never changes a charge — it only makes the price
  // quotable and confirmable.
  "/api/podcast/multiply": { cost: 300, feature: "Podcast Multiply" }, // PODCAST_MULTIPLIER_CREDITS, routes/generate/podcast-multiplier.ts
  "/api/comment-to-video/scripts": { cost: 200, feature: "Comment to Video — Scripts" }, // SCRIPTS_CREDITS, routes/generate/comment-to-video.ts
  "/api/dream-collab/concept": { cost: 200, feature: "Dream Collab — Concept" }, // CONCEPT_CREDITS, routes/generate/dream-collab.ts
  "/api/link-to-hit/analyze": { cost: 300, feature: "Link to Hit — Analyze" }, // ANALYZE_CREDITS, routes/generate/link-to-hit.ts
  "/api/podcast-intro": { cost: 300, feature: "Podcast Intro" }, // PODCAST_INTRO_COST, routes/generate/podcast-intro.ts
  "/api/show-notes": { cost: 100, feature: "Show Notes" }, // SHOW_NOTES_COST, routes/generate/show-notes.ts
  "/api/fan-decoder/decode": { cost: 100, feature: "Fan Decoder" }, // DECODE_CREDITS, routes/generate/fan-decoder.ts
  "/api/ai-copilot/analyze": { cost: 50, feature: "AI Copilot Analysis" }, // COPILOT_COST, routes/generate/ai-copilot.ts

  // ── Stack-50 Wave 2 money-rails registration: same defect class as
  // the Stack-50 block above — these rails always charged, but with
  // no registry row the spend confirmation never fired (the Repurpose
  // pack section and Pre-Production called plain fetch) and the
  // operator could not quote the prices. Every figure is the server
  // constant's own default, pinned in credit-costs-rail-truth.test.ts.
  // Adding a row never changes a charge — it only makes the price
  // quotable and confirmable.
  // Stack-50 Wave 5 (A5-10): the bare POST /api/repurpose text-pack
  // rail always charged 200 VB (balance pre-check, idempotency key
  // and refunds verified on the rail) but had no registry row — its
  // /analyze, /reroll and /reroll-thumbnail siblings were registered
  // in Wave 2 and it was not. The row records the charge at exactly
  // the rail's figure, pinned in credit-costs-rail-truth.test.ts.
  // Registration is completeness only — no charge moved, and
  // getCreditCost's longest-match keeps the sibling rows' prices.
  "/api/repurpose": { cost: 200, feature: "Repurpose — Text Pack" }, // REPURPOSE_TEXT_CREDITS, routes/generate/repurpose.ts
  "/api/repurpose/analyze": { cost: 500, feature: "Repurpose — Content Pack" }, // REPURPOSE_PACK_CREDITS, routes/generate/repurpose.ts
  "/api/repurpose/reroll": { cost: 100, feature: "Repurpose — Re-roll" }, // REPURPOSE_REROLL_CREDITS, routes/generate/repurpose.ts
  "/api/repurpose/reroll-thumbnail": { cost: 100, feature: "Repurpose — Thumbnail Re-roll" }, // REPURPOSE_REROLL_CREDITS, routes/generate/repurpose.ts
  "/api/pre-production/bible": { cost: 100, feature: "Pre-Production — Bible" }, // TEXT_CREDIT_COST, routes/generate/pre-production.ts
  "/api/pre-production/storyboard": { cost: 100, feature: "Pre-Production — Storyboard" }, // TEXT_CREDIT_COST, routes/generate/pre-production.ts
  "/api/pre-production/image": { cost: 200, feature: "Pre-Production — Image" }, // IMAGE_CREDIT_COST, routes/generate/pre-production.ts

  // ── Stack-50 Wave 3 registry backfill (A-23): 44 standalone rails
  // that always charged but had no registry row and have no FE
  // screen caller — they still charge any caller, and until now no
  // price record existed for them anywhere. Every figure below is
  // the server constant's own default, verified handler-by-handler
  // against the census table and pinned in
  // credit-costs-rail-truth.test.ts. Registry-completeness only:
  // adding a row never changes a charge and no behavior changes.
  "/api/add-watermark": { cost: 100, feature: "Add Watermark" }, // WATERMARK_COST, routes/generate/watermark.ts
  "/api/animate-logo": { cost: 200, feature: "Animated Logo" }, // LOGO_ANIMATOR_COST, routes/generate/logo-animator.ts
  "/api/animated-text": { cost: 200, feature: "Animated Text" }, // TEXT_ANIMATOR_COST, routes/generate/text-animator.ts
  "/api/apply-transition": { cost: 200, feature: "Video Transition" }, // TRANSITION_COST, routes/generate/transitions.ts
  "/api/beat-sync": { cost: 350, feature: "Beat Sync" }, // BEAT_SYNC_COST, routes/generate/beat-sync.ts
  "/api/bg-music": { cost: 400, feature: "Background Music" }, // BG_MUSIC_COST, routes/generate/bg-music.ts
  "/api/broll-suggest": { cost: 75, feature: "B-Roll Suggestions" }, // BROLL_COST, routes/generate/broll-suggester.ts
  "/api/chapter-art": { cost: 150, feature: "Chapter Art" }, // CHAPTER_ART_COST, routes/generate/chapter-art.ts
  "/api/chapters": { cost: 150, feature: "Chapters" }, // CHAPTERS_COST, routes/generate/chapters.ts (distinct from /api/auto-chapters)
  "/api/collage": { cost: 300, feature: "Video Collage" }, // COLLAGE_COST, routes/generate/collage.ts
  "/api/convert-aspect": { cost: 150, feature: "Convert Aspect Ratio" }, // CONVERT_COST, routes/generate/aspect-convert.ts
  "/api/dub-video": { cost: 500, feature: "Video Dubbing" }, // DUB_COST, routes/generate/video-dub.ts
  "/api/duck-audio": { cost: 150, feature: "Audio Ducking" }, // DUCK_COST, routes/generate/audio-ducking.ts
  "/api/end-screen": { cost: 250, feature: "End Screen" }, // END_SCREEN_COST, routes/generate/end-screen.ts
  "/api/extract-thumbnails": { cost: 100, feature: "Extract Thumbnails" }, // THUMB_EXTRACT_COST, routes/generate/thumb-extract.ts
  "/api/find-quotes": { cost: 150, feature: "Quote Finder" }, // QUOTE_FINDER_COST, routes/generate/quote-finder.ts
  "/api/generate-bio": { cost: 100, feature: "Bio Generator" }, // BIO_COST, routes/generate/bio-pricing.ts
  "/api/generate-lyrics": { cost: 100, feature: "Lyrics Generator" }, // LYRICS_COST, routes/generate/lyrics-generator.ts
  "/api/hashtags": { cost: 50, feature: "Hashtag Generator" }, // HASHTAG_COST, routes/generate/hashtags.ts
  "/api/media-import": { cost: 200, feature: "Media Import" }, // MEDIA_IMPORT_CREDIT_COST, routes/generate/media-importer.ts
  "/api/merge-videos": { cost: 250, feature: "Merge Videos" }, // MERGE_COST, routes/generate/video-merger.ts
  "/api/normalize-volume": { cost: 100, feature: "Normalize Volume" }, // NORM_COST, routes/generate/volume-norm.ts
  "/api/predict-ctr": { cost: 100, feature: "CTR Predictor" }, // CTR_PREDICTOR_COST, routes/generate/ctr-predictor.ts
  "/api/reaction-video": { cost: 250, feature: "Reaction Video" }, // REACTION_VIDEO_COST, routes/generate/reaction-video.ts
  "/api/remove-silence": { cost: 200, feature: "Remove Silence" }, // SILENCE_COST, routes/generate/silence-removal.ts
  "/api/replace-video-bg": { cost: 400, feature: "Replace Video Background" }, // BG_REPLACER_COST, routes/generate/bg-replacer.ts
  "/api/reverse-video": { cost: 150, feature: "Reverse Video" }, // REVERSE_COST, routes/generate/reverse-video.ts
  "/api/script-to-video": { cost: 2000, feature: "Script to Video" }, // SCRIPT_VIDEO_COST, routes/generate/script-to-video.ts
  "/api/slideshow": { cost: 250, feature: "Slideshow" }, // SLIDESHOW_COST, routes/generate/slideshow.ts
  "/api/storyboard": { cost: 350, feature: "Storyboard" }, // STORYBOARD_COST, routes/generate/storyboard.ts (distinct from /api/pre-production/storyboard)
  "/api/testimonial-video": { cost: 300, feature: "Testimonial Video" }, // TESTIMONIAL_COST, routes/generate/testimonial.ts
  "/api/thumb-background": { cost: 200, feature: "Thumbnail Background" }, // THUMB_BG_COST, routes/generate/thumb-bg.ts
  "/api/thumbnail-text": { cost: 50, feature: "Thumbnail Text" }, // TEXT_COST, routes/generate/thumbnail-text.ts
  "/api/video-style": { cost: 300, feature: "Video Style FX" }, // STYLE_FX_COST, routes/generate/video-styles.ts
  "/api/video-titles": { cost: 50, feature: "Video Titles" }, // TITLES_COST, routes/generate/video-titles.ts
  "/api/video-to-gif": { cost: 150, feature: "Video to GIF" }, // GIF_COST, routes/generate/gif-converter.ts
  "/api/virtual-bg": { cost: 400, feature: "Virtual Background" }, // VIRTUAL_BG_COST, routes/generate/virtual-bg.ts
  "/api/voice-effect": { cost: 100, feature: "Voice Effect" }, // VOICE_FX_COST, routes/generate/voice-effects.ts
  "/api/voiceover-pro": { cost: 150, feature: "Voiceover Pro" }, // VOICEOVER_PRO_COST, routes/generate/voiceover-pro.ts (distinct from /api/voiceover/generate)
  "/api/analyze-post": { cost: 100, feature: "Post Analyzer" }, // ANALYZE_COST, routes/generate/social-analytics.ts
  "/api/test-descriptions": { cost: 75, feature: "Description A/B Test" }, // DESC_AB_TEST_COST, routes/generate/desc-ab-test.ts
  "/api/trim-video": { cost: 100, feature: "Trim Video" }, // TRIM_COST, routes/generate/video-trim.ts
  "/api/speak-as": { cost: 150, feature: "Speak As (Voice Clone)" }, // SPEAK_COST, routes/generate/voice-clone.ts
  "/api/showcase-items/:itemId/auto-chapters/generate": { cost: 150, feature: "Showcase Auto Chapters" }, // AUTO_CHAPTERS_COST, routes/player-upgrades.ts

  // ── Stack-50 Wave 4 registry registration (A4-16): the Branding
  // Shop AI design rail always charged 200 VB (refund +
  // idempotency on the rail), but it had no registry row and
  // BrandingShop called it by plain fetch — so no spend
  // confirmation ever fired. The row records the charge at exactly
  // the rail's figure, pinned in credit-costs-rail-truth.test.ts,
  // and the shop now routes the call through confirmedFetch.
  // Adding a row never changes a charge — it only makes the price
  // quotable and confirmable.
  "/api/branding-shop/design": { cost: 200, feature: "Branding Shop — AI Brand Kit" }, // DESIGN_CREDIT_COST, routes/generate/branding-shop.ts

  // ── Stack-50 Wave 4 registry registration (A4-17): three more
  // charged flat rails that always charged but had no registry row.
  // Every figure is the server constant's own default, pinned in
  // credit-costs-rail-truth.test.ts. Registration is completeness
  // only — no charge moved.
  //
  // DECISION RECONCILED (pre-production/pack): the Wave-2 record in
  // credit-costs-rail-truth.test.ts held this rail "deliberately NOT
  // registered" because it has no FE caller. That rationale was
  // superseded by Wave 3's A-23, which registered 44 no-caller rails
  // for completeness on the principle that the registry is the
  // single source of truth for what a rail charges — a rail with no
  // screen caller still charges any caller, so its price belongs in
  // the registry. The Wave-2 comment/test is updated in the same
  // commit to record this new decision; the pack row now stands
  // registered at the already-charged 300 VB like the other two.
  "/api/community/reply-draft": { cost: 100, feature: "Community Reply Draft" }, // COMMUNITY_REPLY_CREDITS, routes/generate/community.ts
  "/api/discord/ai-announcement": { cost: 100, feature: "Discord AI Announcement" }, // AI_ANNOUNCEMENT_CREDITS, routes/discord.ts
  "/api/pre-production/pack": { cost: 300, feature: "Pre-Production — Pack" }, // PACK_TEXT_CREDIT_COST, routes/generate/pre-production.ts
};

/** Flat transcription price covering the first TRANSCRIBE_INCLUDED_MINUTES. */
export const TRANSCRIBE_BASE_CREDIT_COST = 100;
/** Minutes of audio included in the flat transcription base price. */
export const TRANSCRIBE_INCLUDED_MINUTES = 5;
/** Transcription price per additional minute (rounded up) beyond the included ones. */
export const TRANSCRIBE_EXTRA_MINUTE_CREDIT_COST = 20;

/**
 * The transcription charge for audio of `durationSec` seconds — the
 * client mirror of the server price (transcribeCreditCost in
 * artifacts/api-server/src/lib/transcription-pricing.ts; keep the two
 * in sync): 100 VB for up to 5 minutes, then +20 VB per additional
 * minute, rounded up (5 min → 100, 6 min → 120, 11 min → 220). An
 * unknown/invalid duration returns the base price — the same fallback
 * the server uses when IT cannot measure the bytes. Used as
 * overrideCost wherever the caller knows the real duration, so the
 * spend confirmation quotes the exact amount the server charges.
 */
export function transcribeCostForDurationSec(durationSec: unknown): number {
  const d = typeof durationSec === "number" ? durationSec : Number(durationSec);
  if (!Number.isFinite(d) || d <= 0) return TRANSCRIBE_BASE_CREDIT_COST;
  const minutes = Math.ceil(d / 60);
  if (minutes <= TRANSCRIBE_INCLUDED_MINUTES) return TRANSCRIBE_BASE_CREDIT_COST;
  return (
    TRANSCRIBE_BASE_CREDIT_COST +
    (minutes - TRANSCRIBE_INCLUDED_MINUTES) * TRANSCRIBE_EXTRA_MINUTE_CREDIT_COST
  );
}

/** Avatar Presenter price per minute of output (owner ruling Nov 13 2026). */
export const AVATAR_PRESENTER_CREDITS_PER_MINUTE = 1500;
/** Longest Avatar Presenter video the rail will price or run, in minutes. */
export const AVATAR_PRESENTER_MAX_MINUTES = 5;
/** Speech-rate basis of the estimate — the server's own 150 words/min. */
export const AVATAR_PRESENTER_WORDS_PER_MINUTE = 150;

/**
 * Estimated output minutes for a presenter script — the client
 * mirror of the server estimate (estimateAvatarPresenterMinutes in
 * artifacts/api-server/src/routes/generate/avatar-presenter.ts;
 * keep the two in sync): words ÷ 150 per minute, rounded up, with
 * a one-minute floor (an empty script is the audio-driven case,
 * which the server also prices at the floor).
 */
export function avatarPresenterMinutesForScript(script: unknown): number {
  const words = typeof script === "string" ? script.trim().split(/\s+/).filter(Boolean).length : 0;
  if (words === 0) return 1;
  return Math.max(1, Math.ceil(words / AVATAR_PRESENTER_WORDS_PER_MINUTE));
}

/**
 * The Avatar Presenter charge for a script — minutes × the
 * per-minute rate. Used as overrideCost wherever the caller knows
 * the script, so the spend confirmation quotes the exact amount
 * the server charges. A result beyond AVATAR_PRESENTER_MAX_MINUTES
 * prices a script the server will refuse pre-charge; callers show
 * the quote but the rail's refusal is the final word.
 */
export function avatarPresenterCostForScript(script: unknown): number {
  return avatarPresenterMinutesForScript(script) * AVATAR_PRESENTER_CREDITS_PER_MINUTE;
}

/**
 * Measure a media file's duration in seconds in the browser, from the
 * actual bytes (a Blob) or a URL — the client-side counterpart of the
 * server's ffprobe measurement, used to quote the length-priced
 * transcription before the spend confirmation. Resolves null when the
 * browser cannot read the duration (unknown format, load error,
 * timeout) — never throws, never invents a number; callers price null
 * with transcribeCostForDurationSec(null), the documented base-price
 * fallback.
 */
export function probeMediaDurationSec(source: Blob | string): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const isBlob = typeof Blob !== "undefined" && source instanceof Blob;
    const url = isBlob ? URL.createObjectURL(source as Blob) : (source as string);
    const wantsVideo =
      (isBlob && (source as Blob).type.startsWith("video/")) ||
      (typeof source === "string" && /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(source));
    const el = document.createElement(wantsVideo ? "video" : "audio");
    let settled = false;
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      el.removeAttribute("src");
      if (isBlob) URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 10_000);
    el.preload = "metadata";
    el.onloadedmetadata = () => {
      const d = el.duration;
      finish(Number.isFinite(d) && d > 0 ? d : null);
    };
    el.onerror = () => finish(null);
    el.src = url;
  });
}

/**
 * Get the credit cost for an API endpoint.
 * Returns null if the endpoint doesn't cost credits (or isn't registered).
 *
 * Matching: exact endpoint, or the LONGEST registered prefix (endpoint + "/"
 * or endpoint + "?"). Longest-prefix wins so a specific sub-route entry
 * (e.g. /api/trend-predictor/forecast) is never shadowed by its parent
 * (e.g. /api/trend-predictor) regardless of insertion order.
 */
/**
 * The lip-sync charge for a clip of `durationSec` seconds — the client
 * mirror of the server tier (lipSyncChargeForDurationSec in
 * artifacts/api-server/src/lib/lip-sync-jobs.ts; keep the two in sync):
 * ≤50s → 300 VB, 50–60s → 600 VB, over 60s / invalid → 300 VB
 * (existing behaviour). Used as overrideCost wherever the caller
 * knows the real clip duration, so the spend confirmation quotes the
 * exact amount the server charges.
 */
export function lipSyncCostForDurationSec(durationSec: unknown): number {
  const d = typeof durationSec === "number" ? durationSec : Number(durationSec);
  if (!Number.isFinite(d)) return 300;
  return d > 50 && d <= 60 ? 600 : 300;
}

export function getCreditCost(endpoint: string): { cost: number; feature: string } | null {
  let best: { cost: number; feature: string } | null = null;
  let bestLen = -1;
  for (const [key, value] of Object.entries(CREDIT_COSTS)) {
    if (endpoint === key || endpoint.startsWith(key + "/") || endpoint.startsWith(key + "?")) {
      if (key.length > bestLen) {
        best = value;
        bestLen = key.length;
      }
    }
  }
  return best;
}
