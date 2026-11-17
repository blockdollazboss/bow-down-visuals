import { pgTable, uuid, text, boolean, timestamp, integer, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema, createSelectSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const artistVaultsTable = pgTable("artist_vaults", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id").notNull(),
  artist_name: text("artist_name").notNull(),
  artist_type: text("artist_type"),
  genre: text("genre"),
  voice_style: text("voice_style"),
  visual_style: text("visual_style"),
  hair: text("hair"),
  tattoos: text("tattoos"),
  jewelry: text("jewelry"),
  clothing_style: text("clothing_style"),
  brand_colors: text("brand_colors"),
  /* Visual identity theme — preset id from src/lib/character-themes.ts.
     Drives the artist's color scheme across selection, vault, and branding. */
  theme_id: text("theme_id").notNull().default("gold-royalty"),
  personality: text("personality"),
  do_not_change_rules: text("do_not_change_rules"),
  /* Short public-facing bio shown in the vault detail modal. */
  description: text("description"),
  /* Extra style directives applied on top of do_not_change_rules when
     generating for this character (e.g. "always add film grain"). */
  special_style_rules: text("special_style_rules"),
  reference_image_url: text("reference_image_url"),
  reference_image_path: text("reference_image_path"),
  /* The character's 3D body (migration 0352): a creator-uploaded GLB
     the World figure loader stands in the hall INSTEAD of the flat
     portrait whenever it is set and loads; the portrait/loop remains
     the honest fallback when it is unset or the body cannot load.
     model_path is the storage key behind model_url (same pairing as
     reference_image_url / reference_image_path). Assigning a model
     is plumbing only — installing any specific body stays Gate-1. */
  model_url: text("model_url"),
  model_path: text("model_path"),
  reference_video_url: text("reference_video_url"),
  reference_video_path: text("reference_video_path"),
  consistency_prompt: text("consistency_prompt"),
  /* Locked-in ElevenLabs voice for this artist. When set, every song
     generated for the artist is vocal-swapped to this voice. */
  voice_id: text("voice_id"),
  voice_name: text("voice_name"),
  voice_preview_url: text("voice_preview_url"),
  /* World voice-shaping profile (migration 0142, G4): the numbers the
     hall's send-side shaper applies when the owner talks AS this
     character — { pitchSemitones, formantRatio, formantGainDb,
     eq: [{ type, freqHz, gainDb, q }] }, the character-voice.ts shape.
     Null = no set voice: the character sounds like its speaker. */
  voice_profile: jsonb("voice_profile").$type<{
    pitchSemitones: number;
    formantRatio: number;
    formantGainDb: number;
    eq: Array<{ type: string; freqHz: number; gainDb: number; q: number }>;
  } | null>(),
  is_active: boolean("is_active").notNull().default(false),
  /* Spotlight slot order (choose-artist page). Lower = earlier slot.
     The user drag-and-drops which artist/character holds each spotlight. */
  spotlight_order: integer("spotlight_order").notNull().default(0),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /* Soft delete: when set, the vault is hidden but the data is preserved.
     Never hard-delete vaults — user data must never be permanently lost. */
  deleted_at: timestamp("deleted_at", { withTimezone: true }),
  /* Team sharing: when set, every active member of the team can view and
     use this vault. Null = personal vault, visible only to the owner. */
  team_id: uuid("team_id"),
});

const insertArtistVaultSchema = createInsertSchema(artistVaultsTable).omit({
  id: true,
  created_at: true,
  updated_at: true,
  deleted_at: true,
});


