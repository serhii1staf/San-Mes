import React, { memo } from 'react';
import { StyleSheet, View } from 'react-native';

/**
 * A dim over the whole screen with one rounded hole in it, where the held item stays lit. Used by the
 * profile's hold menu (ProfilePostMenu.tsx).
 *
 * Plain views, the way ActionMenu's `SpotlightDim` draws its cut-out (that one is private to the chat's
 * menu): four bands around the hole and, along each rounded edge, a strip that shows the dim outside the
 * two corner arcs (`CornerStrip`). Not SVG: on Android react-native-svg rasterises a path in software
 * into a screen-sized bitmap and uploads it as a texture; ActionMenu's note measured 71 ms of drawing and
 * 66 ms of upload for the frame its SVG dim opened in. The GPU draws views as they are. The caller fades
 * the whole thing by one opacity.
 *
 * The bands reach past the screen's edges; the caller clips them (`overflow: 'hidden'`).
 */

/** The hole: a rect with its top corners rounded by `rt` and its bottom ones by `rb` (0 is square). */
export type Cutout = { x: number; w: number; y0: number; y1: number; rt: number; rb: number };

export const CutoutDim = memo(function CutoutDim({ hole, color, W, H }: { hole: Cutout; color: string; W: number; H: number }) {
  const { x, w, y0, y1, rt, rb } = hole;
  const bg = { backgroundColor: color };
  return (
    <>
      <View style={[styles.band, bg, { left: -50, top: -50, width: W + 100, height: Math.max(0, y0 + 50) }]} />
      <View style={[styles.band, bg, { left: -50, top: y1, width: W + 100, height: Math.max(0, H + 400 - y1) }]} />
      <View style={[styles.band, bg, { left: -50, top: y0, width: Math.max(0, x + 50), height: Math.max(0, y1 - y0) }]} />
      <View style={[styles.band, bg, { left: x + w, top: y0, width: Math.max(0, W + 50 - x - w), height: Math.max(0, y1 - y0) }]} />
      {rt > 0 ? <CornerStrip left={x} top={y0} width={w} radius={rt} edge="top" color={color} /> : null}
      {rb > 0 ? <CornerStrip left={x} top={y1 - rb} width={w} radius={rb} edge="bottom" color={color} /> : null}
    </>
  );
});

// A strip as tall as the radius along the hole's top or bottom edge. Inside it, a frame whose border is
// thicker than the radius and whose corner radius is radius + border, so the inner edge of the border is
// the hole's own rounded edge. The strip clips the frame; what is left of the border is the dim outside
// the two arcs. One radius on all four corners of the frame: iOS draws a uniform border with Core
// Animation, anything else as a bitmap.
function CornerStrip({ left, top, width, radius, edge, color }: {
  left: number; top: number; width: number; radius: number; edge: 'top' | 'bottom'; color: string;
}) {
  const b = Math.ceil(radius) + 2;
  return (
    <View style={[styles.strip, { left, top, width, height: radius }]}>
      <View
        style={[
          styles.frame,
          {
            left: -b,
            top: edge === 'top' ? -b : -radius - b,
            width: width + b * 2,
            height: radius * 2 + b * 2,
            borderWidth: b,
            borderRadius: radius + b,
            borderColor: color,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  band: { position: 'absolute' },
  strip: { position: 'absolute', overflow: 'hidden' },
  frame: { position: 'absolute', overflow: 'hidden' },
});
