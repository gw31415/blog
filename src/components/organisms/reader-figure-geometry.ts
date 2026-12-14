export function figureDisplayWidths(
  image: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  if (image.width <= 0 || image.height <= 0 || viewport.width <= 0 || viewport.height <= 0)
    return { fit: 0, enlarged: 0 };
  const fit = Math.min(image.width, viewport.width, (viewport.height * image.width) / image.height);
  return { fit, enlarged: Math.min(image.width, 2 * fit) };
}
