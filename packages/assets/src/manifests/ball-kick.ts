export const BALL_KICK_CDN_BASE = 'https://cdn.sunshade.icu/assets/ball-kick' as const;

export type BallKickAssetCategory = 'props' | 'balls' | 'hazards' | 'audio' | 'cosmetics';

export interface BallKickAssetDescriptor {
  key: string;
  category: BallKickAssetCategory;
  relativePath: string;
  mimeType: string;
  contentHash?: string;
}

export interface BallKickAssetManifest {
  appScope: 'ball-kick';
  version: string;
  cdnBase: string;
  props: readonly BallKickAssetDescriptor[];
  balls: readonly BallKickAssetDescriptor[];
  hazards: readonly BallKickAssetDescriptor[];
  audio: readonly BallKickAssetDescriptor[];
  cosmetics: readonly BallKickAssetDescriptor[];
}

export const ballKickAssetManifest: BallKickAssetManifest = {
  appScope: 'ball-kick',
  version: '0.1.0',
  cdnBase: BALL_KICK_CDN_BASE,
  balls: [
    { key: 'ball_standard', category: 'balls', relativePath: 'balls/ball_standard.webp', mimeType: 'image/webp' },
    { key: 'ball_ballistic', category: 'balls', relativePath: 'balls/ball_ballistic.webp', mimeType: 'image/webp' },
    { key: 'ball_armored', category: 'balls', relativePath: 'balls/ball_armored.webp', mimeType: 'image/webp' },
    { key: 'ball_explosive', category: 'balls', relativePath: 'balls/ball_explosive.webp', mimeType: 'image/webp' },
    { key: 'ball_magic_eight', category: 'balls', relativePath: 'balls/ball_magic_eight.webp', mimeType: 'image/webp' },
  ],
  props: [
    { key: 'lr_coffee_table_glass', category: 'props', relativePath: 'props/lr_coffee_table_glass.webp', mimeType: 'image/webp' },
    { key: 'lr_lamp_ceramic', category: 'props', relativePath: 'props/lr_lamp_ceramic.webp', mimeType: 'image/webp' },
    { key: 'lr_vase_heirloom', category: 'props', relativePath: 'props/lr_vase_heirloom.webp', mimeType: 'image/webp' },
    { key: 'lr_tv_flatscreen', category: 'props', relativePath: 'props/lr_tv_flatscreen.webp', mimeType: 'image/webp' },
  ],
  hazards: [
    { key: 'hazard_fence_bird', category: 'hazards', relativePath: 'hazards/hazard_fence_bird.webp', mimeType: 'image/webp' },
    { key: 'hazard_angry_dog', category: 'hazards', relativePath: 'hazards/hazard_angry_dog.webp', mimeType: 'image/webp' },
    { key: 'hazard_zombie', category: 'hazards', relativePath: 'hazards/hazard_zombie.webp', mimeType: 'image/webp' },
    { key: 'hazard_authority_coach', category: 'hazards', relativePath: 'hazards/hazard_authority_coach.webp', mimeType: 'image/webp' },
  ],
  audio: [
    { key: 'sfx_kick_thump', category: 'audio', relativePath: 'audio/sfx_kick_thump.ogg', mimeType: 'audio/ogg' },
    { key: 'sfx_glass_shatter', category: 'audio', relativePath: 'audio/sfx_glass_shatter.ogg', mimeType: 'audio/ogg' },
    { key: 'sfx_mount_dragon_flap', category: 'audio', relativePath: 'audio/sfx_mount_dragon_flap.ogg', mimeType: 'audio/ogg' },
    { key: 'sfx_wheelie_squeak', category: 'audio', relativePath: 'audio/sfx_wheelie_squeak.ogg', mimeType: 'audio/ogg' },
  ],
  cosmetics: [
    { key: 'mount_kick_scooter', category: 'cosmetics', relativePath: 'cosmetics/mount_kick_scooter.webp', mimeType: 'image/webp' },
    { key: 'mount_purple_dragon', category: 'cosmetics', relativePath: 'cosmetics/mount_purple_dragon.webp', mimeType: 'image/webp' },
    { key: 'wheelie_classic_red', category: 'cosmetics', relativePath: 'cosmetics/wheelie_classic_red.webp', mimeType: 'image/webp' },
    { key: 'badge_founder_kicker', category: 'cosmetics', relativePath: 'cosmetics/badge_founder_kicker.webp', mimeType: 'image/webp' },
  ],
};

function trimSlashes(input: string): string {
  let start = 0;
  let end = input.length;
  while (start < end && input.charCodeAt(start) === 47) start++;
  while (end > start && input.charCodeAt(end - 1) === 47) end--;
  return input.slice(start, end);
}

/**
 * Resolves a canonical Ball-Kick asset category and relative file/key to its Cloudflare R2 CDN URL.
 */
export function getBallKickAssetUrl(
  category: BallKickAssetCategory,
  keyOrPath: string,
  ext?: string
): string {
  const cleanCat = trimSlashes(category);
  let cleanKey = trimSlashes(keyOrPath);
  if (cleanKey.toLowerCase().startsWith(`${cleanCat}/`)) {
    cleanKey = cleanKey.slice(cleanCat.length + 1);
  }
  if (ext) {
    const cleanExt = ext.startsWith('.') ? ext.slice(1) : ext;
    if (!cleanKey.toLowerCase().endsWith(`.${cleanExt.toLowerCase()}`)) {
      cleanKey = `${cleanKey.replace(/\.[a-zA-Z0-9]+$/, '')}.${cleanExt}`;
    }
  }
  return `${BALL_KICK_CDN_BASE}/${cleanCat}/${cleanKey}`;
}

/**
 * JSON Schema (Draft 2020-12) describing the Ball-Kick asset manifest for C#/game-client codegen.
 */
export const ballKickAssetManifestSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'BallKickAssetManifest',
  type: 'object',
  required: ['appScope', 'version', 'cdnBase', 'props', 'balls', 'hazards', 'audio', 'cosmetics'],
  properties: {
    appScope: { const: 'ball-kick' },
    version: { type: 'string' },
    cdnBase: { type: 'string', format: 'uri' },
    props: { $ref: '#/$defs/descriptorArray' },
    balls: { $ref: '#/$defs/descriptorArray' },
    hazards: { $ref: '#/$defs/descriptorArray' },
    audio: { $ref: '#/$defs/descriptorArray' },
    cosmetics: { $ref: '#/$defs/descriptorArray' },
  },
  $defs: {
    descriptorArray: {
      type: 'array',
      items: {
        type: 'object',
        required: ['key', 'category', 'relativePath', 'mimeType'],
        properties: {
          key: { type: 'string' },
          category: { enum: ['props', 'balls', 'hazards', 'audio', 'cosmetics'] },
          relativePath: { type: 'string' },
          mimeType: { type: 'string' },
          contentHash: { type: 'string' },
        },
      },
    },
  },
} as const;
