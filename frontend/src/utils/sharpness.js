/**
 * How sharp a picture is: the variance of the Laplacian of its brightness. Edges that are crisp give large differences
 * between neighbouring pixels, a blurred picture small ones. Only useful to compare frames of the same scene, such as
 * the frames of one shutter press (`CameraCapture.vue`, 2026-12-06).
 *
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} image RGBA pixels, as from getImageData
 */
export function sharpness({ data, width, height }) {
  if (width < 3 || height < 3) return 0
  const gray = new Float32Array(width * height)
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]
  let sum = 0
  let sumSquares = 0
  let count = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const laplacian = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width]
      sum += laplacian
      sumSquares += laplacian * laplacian
      count++
    }
  }
  const mean = sum / count
  return sumSquares / count - mean * mean
}
