/**
 * Replaces what is below by a picture, as far as `coverage` goes. Laying a picture on top is not enough:
 * where it is transparent, the version it replaces would show through.
 * `picture` is already cut by `coverage`. Without coverage, the whole rectangle is replaced.
 */
export function replaceWith(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  picture: CanvasImageSource,
  coverage: CanvasImageSource | null,
  ...rect: [left: number, top: number, width: number, height: number]
) {
  if (coverage) {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(coverage, ...rect);
  } else {
    ctx.clearRect(...rect);
  }
  ctx.globalCompositeOperation = 'lighter';
  ctx.drawImage(picture, ...rect);
  ctx.globalCompositeOperation = 'source-over';
}
