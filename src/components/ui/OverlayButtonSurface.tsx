/**
 * The surface of a round button that floats over moving content: the photo viewer's controls and the
 * profile QR screen's buttons. Drawn behind the icon, filling a round, clipped container.
 *
 * ── WHY THESE ARE NOT OUR GLASS ON iOS (Nov 2026) ─────────────────────────────────────────────────
 *
 * Reported on iPhone: tapping a photo to hide its buttons, and tapping again to bring them back, is
 * "not smooth, laggy, as if it is redrawn a million times"; the QR screen's buttons lag as they slide
 * in. Both sets were our frosted glass (modules/san-glass). That glass rebuilds itself from what is
 * beneath it: on iOS every view runs its own display link, renders the layers under it on the main
 * thread and blurs them on the GPU, whenever its signature changes, and its own position is part of
 * the signature. So a glass button that slides re-captures on every frame of the slide. The viewer
 * has four of them, moving together for 240 ms, on the main thread that also runs the slide; the QR
 * screen has four over an emoji field that never stops moving, so they capture all the time. The
 * capture is also presented outside the Core Animation transaction that moves the button, so its
 * content trails the button by a frame: the "redrawn" look.
 *
 * Here, on iOS, the button is the system blur (UIVisualEffectView, composited by the system, smooth
 * under transforms and free while still) with glisse's lit rim on top (the prerendered image the tab
 * bar uses without native glass, `GlassRim`). That keeps the frost and the light of the edge, which is
 * what reads as glass at this size; what it gives up is the bend at the very edge. Never under an
 * animated opacity: the callers slide these on transforms only, which a blur view tolerates.
 *
 * The rim is the one drawn for the button's own size (`rimFor`). It used to be the tab bar dial's
 * (49 pt) on every size, which iOS stretched with trilinear filtering: reported as uneven outlines on
 * the photo viewer's 42 pt buttons, where its band came out about a quarter fainter and softer, by
 * different amounts round the circle. These rims also carry glisse's faint edge line all the way
 * round, because these buttons have no hairline border: the outline was only where the rim is lit.
 *
 * Android keeps our glass, whose frosted control there is a flat body with the lit rim and records
 * nothing from beneath (SanGlassSurface.tsx), so it costs nothing when it moves. That rim is stroked by
 * the native view at its own size (SanGlassView.kt, `drawRim`), so no image is stretched there. Apple's
 * own glass on an older iOS 26 binary is composited by the system and stays. With the glass switched
 * off it is the app's blur, as before.
 */
import React, { memo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { BlurView as ExpoBlurView } from 'expo-blur';
import { GlassBg, useLiquidGlassActive } from './LiquidGlass';
import { useGlassSurfacesActive } from './SanGlassSurface';
import { AppBlurView } from './AppBlurView';
import { GlassRim, type GlassRimShape } from './GlassRim';

/** The rims drawn for this surface, by diameter (scripts/gen-glass-maps.mjs). */
const RIMS_BY_DIAMETER: readonly (readonly [number, GlassRimShape])[] = [
  [42, 'round42'],
  [46, 'round46'],
  [54, 'round54'],
];

/** The rim drawn for this size; a size without one of its own takes the nearest. */
function rimFor(radius: number): GlassRimShape {
  const diameter = radius * 2;
  let best = RIMS_BY_DIAMETER[0];
  for (const entry of RIMS_BY_DIAMETER) {
    if (Math.abs(entry[0] - diameter) < Math.abs(best[0] - diameter)) best = entry;
  }
  return best[1];
}

export const OverlayButtonSurface = memo(function OverlayButtonSurface({
  radius,
  tintColor,
  interactive = true,
}: {
  /** Half the button's size: the container is round and clips. */
  radius: number;
  /** Laid over the surface, e.g. a red wash on a destructive action. */
  tintColor?: string;
  /** Apple's glass reacts to touch where it is used (older iOS 26 binaries). */
  interactive?: boolean;
}) {
  const glassActive = useLiquidGlassActive();
  const ours = useGlassSurfacesActive();
  const tint = tintColor ? <View style={[StyleSheet.absoluteFill, { backgroundColor: tintColor }]} /> : null;

  if (ours && Platform.OS === 'ios') {
    // No clip of its own: the button's (see `radius`) is the one the blur needs. A second clip on the
    // same circle multiplied the anti-aliased edge pixels again, which thinned the rim by different
    // amounts round the circle.
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <ExpoBlurView intensity={42} tint="dark" style={StyleSheet.absoluteFill} />
        <View style={[StyleSheet.absoluteFill, styles.darken]} />
        {tint}
        <GlassRim shape={rimFor(radius)} />
      </View>
    );
  }
  if (glassActive) {
    return (
      <GlassBg
        borderRadius={radius}
        glassStyle="regular"
        control
        interactive={interactive}
        colorScheme="dark"
        tintColor={tintColor}
      />
    );
  }
  return (
    <AppBlurView intensity={36} role="scrim" tint="dark" style={StyleSheet.absoluteFill}>
      {tint}
    </AppBlurView>
  );
});

const styles = StyleSheet.create({
  // The frosted glass's own dark tint (`glassLook('frosted', dark)`), lighter: the blur is already a
  // dark material.
  darken: { backgroundColor: 'rgba(20,20,26,0.18)' },
});
