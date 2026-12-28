import type { Locator } from "@playwright/test";

/** How tall a control is, in pixels. A browser lays out in steps of 1/64 px, but gives the place of a box as the difference of two short numbers: 44 px far
 * down a page comes back as 43.99988. So the height is read to the nearest step, and nothing smaller than the asked size passes. */
export async function heightOf(control: Locator) {
  const box = await control.boundingBox();
  if (!box) throw new Error(`Not on the screen: ${control}`);
  return toStep(box.height);
}
export const toStep = (pixels: number) => Math.round(pixels * 64) / 64;
