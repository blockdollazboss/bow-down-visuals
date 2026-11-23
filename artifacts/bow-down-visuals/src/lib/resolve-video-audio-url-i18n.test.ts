/**
 * W7-C05 — VIDEO_AUDIO_SOURCE_LABELS display-only keying.
 * Labels now also resolve through `videoAudioSource.*` keys (en source;
 * non-en byte-identical English-verbatim UNREVIEWED), keyed by the stored
 * source id. The English LABELS map stays as data/fallback; storage and
 * the resolver are untouched.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VIDEO_AUDIO_SOURCE_LABELS, VIDEO_AUDIO_SOURCE_LABEL_KEYS } from "./resolve-video-audio-url";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;

describe("W7-C05 videoAudioSource display keys", () => {
  it("every source id has a key whose en value equals the stored English label", () => {
    const en = JSON.parse(read(`../locales/en.json`)) as { videoAudioSource: Record<string, string> };
    expect(Object.keys(en.videoAudioSource).sort()).toEqual(["acapella", "fullMix", "instrumental", "none", "uploaded"]);
    for (const [id, key] of Object.entries(VIDEO_AUDIO_SOURCE_LABEL_KEYS)) {
      const leaf = key.split(".")[1]!;
      expect(en.videoAudioSource[leaf], key).toBe(VIDEO_AUDIO_SOURCE_LABELS[id as keyof typeof VIDEO_AUDIO_SOURCE_LABELS]);
    }
  });

  it("all 10 catalogs carry the same 5 keys, non-en verbatim UNREVIEWED", () => {
    const en = JSON.parse(read(`../locales/en.json`)) as { videoAudioSource: Record<string, string> };
    for (const loc of LOCALES) {
      const cat = JSON.parse(read(`../locales/${loc}.json`)) as { videoAudioSource: Record<string, string> };
      expect(cat.videoAudioSource, loc).toEqual(en.videoAudioSource);
    }
  });

  it("both render sites map through the keys", () => {
    expect(read("../components/editor/sections/ExportSection.tsx")).toContain("t(VIDEO_AUDIO_SOURCE_LABEL_KEYS[va.source])");
    expect(read("../pages/video-editor.tsx")).toContain("t(VIDEO_AUDIO_SOURCE_LABEL_KEYS[settings.musicStudio.videoAudio.source])");
  });
});
