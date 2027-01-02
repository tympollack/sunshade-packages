import { describe, it, expect } from 'vitest';
import {
  BALL_KICK_CDN_BASE,
  ballKickAssetManifest,
  ballKickAssetManifestSchema,
  getBallKickAssetUrl,
} from '../manifests/ball-kick';

describe('@digitalcanopy/assets Ball-Kick manifest & CDN resolver', () => {
  it('defines canonical descriptors across all 5 categories with zero empty keys', () => {
    expect(ballKickAssetManifest.appScope).toBe('ball-kick');
    expect(ballKickAssetManifest.cdnBase).toBe('https://cdn.sunshade.icu/assets/ball-kick');

    for (const cat of ['props', 'balls', 'hazards', 'audio', 'cosmetics'] as const) {
      const list = ballKickAssetManifest[cat];
      expect(list.length).toBeGreaterThan(0);
      for (const item of list) {
        expect(item.category).toBe(cat);
        expect(item.key.length).toBeGreaterThan(0);
        expect(item.relativePath.startsWith(`${cat}/`)).toBe(true);
      }
    }
  });

  it('resolves canonical R2 CDN URLs cleanly', () => {
    expect(getBallKickAssetUrl('balls', 'ball_magic_eight', 'webp')).toBe(
      `${BALL_KICK_CDN_BASE}/balls/ball_magic_eight.webp`
    );
    expect(getBallKickAssetUrl('audio', 'audio/sfx_glass_shatter.ogg')).toBe(
      `${BALL_KICK_CDN_BASE}/audio/sfx_glass_shatter.ogg`
    );
    expect(ballKickAssetManifestSchema.required).toContain('cosmetics');
  });
});
