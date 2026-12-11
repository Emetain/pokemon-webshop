import { findCardEdges, fromThousandths, toThousandths } from './cardEdges'
import { DEFAULT_OUTER, guessInner } from './centering'
import { pixelsUrl, readPixels } from './photo'

const SIDES = ['left', 'right', 'top', 'bottom']
const across = (side) => (side === 'left' || side === 'right' ? 'width' : 'height')
const inward = (side) => (side === 'left' || side === 'top' ? 1 : -1)

/**
 * The starting lines for one side of the card in the pre-grade check (2026-12-08). The card is found in the photo and
 * warped straight, and its outer edge and inner frame are measured from the pixels (`cardEdges.js`). The model's boxes
 * only say where to look, and stand in for a side of the frame the photo doesn't show clearly. When no card edge turns
 * up, the photo as it is with the model's boxes, as before.
 *
 * @returns {Promise<{ src: string, straight: boolean, outer: object, inner: object, frame: boolean }>} the boxes in
 *   thousandths of the picture at `src`. `straight` says `src` is a new object URL of the straight card, to revoke
 *   when it's no longer shown; `frame` is false when neither the photo nor the model shows an inner frame.
 */
export async function startingLines(photo, preview, found) {
  const modelOuter = found?.outer ?? DEFAULT_OUTER
  const plain = {
    src: preview,
    straight: false,
    outer: modelOuter,
    inner: found?.inner && SIDES.every((side) => fits(side, found.inner[side], modelOuter)) ? found.inner : guessInner(modelOuter),
    frame: Boolean(found?.inner),
  }
  try {
    const pixels = await readPixels(photo)
    const edges = findCardEdges(pixels, fromThousandths(modelOuter, pixels))
    if (!edges) return plain
    const outer = toThousandths(edges.outer, edges.image)
    const model = found?.inner ? modelFrame(fromThousandths(found.inner, pixels), edges) : {}
    const guess = guessInner(outer)
    const inner = {}
    for (const side of SIDES) {
      const measured = edges.inner[side] == null ? null : (edges.inner[side] / edges.image[across(side)]) * 1000
      inner[side] = [measured, model[side]].find((value) => fits(side, value, outer)) ?? guess[side]
    }
    const frame = SIDES.some((side) => edges.inner[side] != null) || Boolean(found?.inner)
    return { src: await pixelsUrl(edges.image), straight: true, outer, inner, frame }
  } catch {
    return plain
  }
}

/** Where the model put each side of the frame, on the straight card, in thousandths. */
function modelFrame(box, edges) {
  const middleX = (box.left + box.right) / 2
  const middleY = (box.top + box.bottom) / 2
  const points = { left: [box.left, middleY], right: [box.right, middleY], top: [middleX, box.top], bottom: [middleX, box.bottom] }
  return Object.fromEntries(
    SIDES.map((side) => {
      const [x, y] = edges.toStraight(points[side])
      return [side, across(side) === 'width' ? (x / edges.image.width) * 1000 : (y / edges.image.height) * 1000]
    }),
  )
}

/** A frame line that lies inside the outer edge, no further in than a border ever is. */
function fits(side, value, outer) {
  if (value == null || !Number.isFinite(value)) return false
  const span = across(side) === 'width' ? outer.right - outer.left : outer.bottom - outer.top
  const depth = inward(side) * (value - outer[side])
  return depth >= 0.005 * span && depth <= 0.3 * span
}
