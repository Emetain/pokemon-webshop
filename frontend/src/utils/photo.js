/**
 * Whether "Foto maken" opens the live camera view (`CameraCapture.vue`) in the page. Since 2026-12-06 also on phones:
 * a file input with `capture` sent them to their own camera app, and the browser was often closed in the background
 * meanwhile, so the page loaded again and the photo was lost. Needs https or localhost; without it (or without
 * getUserMedia) the file input with `capture` is the fallback.
 */
export function canUseLiveCamera() {
  return Boolean(navigator.mediaDevices?.getUserMedia) && window.isSecureContext
}

/** Longest side a scanned photo is sent at: enough for a collector number, about a thousand tokens at the model. */
export const SCAN_MAX_SIDE = 1280
const SCAN_QUALITY = 0.85

/**
 * Shrinks a phone photo to a JPEG of at most [maxSide] pixels before it's uploaded (phase 11), so a scan is quick on a
 * phone network and cheap at the model. The photo turns upright the way the camera held it.
 */
export async function shrinkPhoto(file, maxSide = SCAN_MAX_SIDE) {
  const image = await decode(file)
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height))
  const width = Math.round(image.width * scale)
  const height = Math.round(image.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  // The browser's best scaling: the default blurs small print such as a collector number when a photo shrinks a lot.
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, width, height)
  image.close?.()
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('photo'))), 'image/jpeg', SCAN_QUALITY),
  )
}

/** A photo's pixels, to measure in the page (the pre-grade check's card edges, `cardEdges.js`). */
export async function readPixels(file) {
  const image = await decode(file)
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(image, 0, 0)
  image.close?.()
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
  return { data, width, height }
}

/** Pixels back into a picture the page can show, as an object URL to revoke when it's no longer shown. */
export function pixelsUrl({ data, width, height }) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.getContext('2d').putImageData(new ImageData(data, width, height), 0, 0)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error('photo'))), 'image/jpeg', 0.92),
  )
}

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
      // Some browsers can't decode every format this way; the image element below can.
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}
