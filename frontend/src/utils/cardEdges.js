/**
 * Finds a card's edges in a photo to the pixel, for the centering of the pre-grade check (2026-12-08). The model's
 * boxes only say roughly where the card is. They were often a little off, and with a border only a few dozen pixels
 * wide that made the measured centering wrong. This file works on the photo's own pixels instead:
 *
 * 1. Near each side of the model's outer box it looks for the card's outer edge as a straight line. The line may be
 *    tilted when the photo wasn't taken quite straight from above.
 * 2. The four lines meet at the card's corners. The photo is warped so the card stands straight in a rectangle, with a
 *    little room around it, and a second look on that straight card makes it exact.
 * 3. On the straight card it finds the outer edges again, and the inner frame: the first sharp line inward from each
 *    edge that runs along most of that side.
 *
 * Straightening keeps the centering as it is: the warp stretches each axis evenly, and each split compares two borders
 * on the same axis. Pure functions on RGBA pixels (`{ data, width, height }`, as from getImageData), so they run in the
 * page and in a test script alike.
 */

const SIDES = ['left', 'right', 'top', 'bottom']

/**
 * Room around the straight card, as a share of its width: the outer lines stay visible and can be dragged, and the
 * second look can still find an edge the first one put too far in.
 */
const MARGIN = 0.08
/** The longest side of the straight picture, in pixels. */
const MAX_SIDE = 1500
/** Smallest colour step that counts as an edge: the sum of the red, green and blue differences, out of 765. */
const MIN_STEP = 18
/** Share of the lines across a side that must show an edge before it counts as the card's straight edge. */
const MIN_SUPPORT = 0.45
/** A border is at least and at most this share of the card's size: the inner frame is looked for in between. */
const MIN_BORDER = 0.006
const MAX_BORDER = 0.13
/** Left plus right and top plus bottom differ more than this (as a share) only in a design with uneven borders. */
const UNEVEN_DESIGN = 0.52
/** Lines across a side; the parts near the rounded corners are skipped. */
const SCANLINES = 48

/**
 * Finds the card in a photo and its frame.
 *
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} image the photo, in RGBA pixels
 * @param {{ left: number, top: number, right: number, bottom: number }} hint where the card roughly is, in pixels
 * @returns {null | { image, outer, inner, toStraight }} null when no card edge was found. `image` is the straight card
 *   with room around it; `outer` its edges and `inner` the frame on it, in pixels of that image, with null for a side of
 *   the frame that wasn't found; `toStraight` turns a point on the photo into a point on the straight picture.
 */
export function findCardEdges(image, hint) {
  // Far inward too: the model's box goes round a tilted card's corners, so the middle of each edge lies further in.
  const lines = findOuterLines(image, hint, { outReach: 0.07, inReach: 0.2, maxAngle: 12 })
  if (!lines) return null
  let corners = cornersOf(lines)
  if (!plausible(corners, image)) return null
  let layout = straightLayout(corners)
  let straight = warp(image, layout)

  // A second look on the straight card, where every line across a side crosses the edge at the same place. Twice: the
  // first may still move an edge a long way (from a border's inner edge to the faint outer one), the second takes out
  // what's left of the tilt.
  for (let round = 0; round < 2; round++) {
    const lines = refineOuterLines(straight, layout.card)
    const refined = cornersOf(lines).map((point) => project(layout.toPhoto, point))
    if (!plausible(refined, image)) break
    const moved = Math.max(...cornersOf(lines).map((point, i) => distance(point, layout.corners[i])))
    corners = refined
    layout = straightLayout(corners)
    straight = warp(image, layout)
    if (moved < 1) break
  }

  const outer = findOuterBox(straight, layout.card)
  const inner = findInnerBox(straight, outer)
  const toStraight = invert(layout.toPhoto)
  return { image: straight, outer, inner, toStraight: (point) => project(toStraight, point) }
}

/** A box in pixels of an image as thousandths of its width and height, the unit the page's lines use. */
export function toThousandths(box, image) {
  return {
    left: (box.left / image.width) * 1000,
    top: (box.top / image.height) * 1000,
    right: (box.right / image.width) * 1000,
    bottom: (box.bottom / image.height) * 1000,
  }
}

export function fromThousandths(box, image) {
  return {
    left: (box.left / 1000) * image.width,
    top: (box.top / 1000) * image.height,
    right: (box.right / 1000) * image.width,
    bottom: (box.bottom / 1000) * image.height,
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. The outer edge of each side as a straight line

const vertical = (side) => side === 'left' || side === 'right'
const inwardOf = (side) => (side === 'left' || side === 'top' ? 1 : -1)

/**
 * How many pixels on each side of a boundary are compared: wide enough to ignore noise, narrow enough for a thin
 * border. The same on every side of one card.
 */
const stepWidth = (box) => Math.max(2, Math.round(Math.min(box.right - box.left, box.bottom - box.top) * 0.0035))

function findOuterLines(image, hint, options) {
  const lines = {}
  for (const side of SIDES) {
    const line = findEdgeLine(image, hint, side, options)
    if (!line) return null
    lines[side] = line
  }
  return lines
}

/**
 * The card's outer edge on one side, as `across = b + m * (along - center)`: x along y for left and right, y along x for
 * top and bottom. Every line across the side gives its sharp colour steps; a vote over positions and slopes finds the
 * straight lines among them, and the outermost one that runs along most of the side is the card's edge. Lines further
 * in are the inner frame and the artwork.
 */
function findEdgeLine(image, hint, side, { outReach, inReach, maxAngle }) {
  const upright = vertical(side)
  const across = upright ? hint.right - hint.left : hint.bottom - hint.top
  const alongStart = upright ? hint.top : hint.left
  const alongLength = upright ? hint.bottom - hint.top : hint.right - hint.left
  if (across < 20 || alongLength < 20) return null
  const limit = upright ? image.width : image.height
  const alongLimit = upright ? image.height : image.width
  const inward = inwardOf(side)
  const k = stepWidth(hint)
  const ends = [hint[side] - inward * outReach * across, hint[side] + inward * inReach * across]
  const low = Math.max(k, Math.floor(Math.min(...ends)))
  const high = Math.min(limit - k, Math.ceil(Math.max(...ends)))
  if (high - low < 4) return null

  const center = alongStart + alongLength / 2
  const scanlines = []
  for (let j = 0; j < SCANLINES; j++) {
    const along = Math.round(alongStart + alongLength * (0.2 + (0.6 * (j + 0.5)) / SCANLINES))
    if (along < 1 || along >= alongLimit - 1) continue
    const profile = readProfile(image, upright, along, low - k, high + k)
    const edges = stepEdges(stepStrengths(profile, k), k).map((edge) => ({ at: low - k + edge.at, strength: edge.strength }))
    scanlines.push({ v: along - center, edges, profile, start: low - k })
  }
  if (scanlines.length < SCANLINES / 2) return null

  const candidates = houghLines(scanlines, low, high, maxAngle, Math.max(3, across * 0.006))
  const tolerance = Math.max(1.5, across * 0.003)
  const lines = candidates
    .map((candidate) => fitLine(scanlines, candidate, tolerance))
    .filter((line) => line && line.support >= MIN_SUPPORT)
  if (!lines.length) return null
  // Only clear lines here: a faint outer edge (a silver border on a light table) is found by the second look, which
  // searches outward from the border's inner edge chosen here. Lines in a patterned background (a grid, a playmat,
  // wood) have that pattern on both sides; the card's edge has its border on the inside.
  const strongest = Math.max(...lines.map((line) => line.strength))
  const relevant = lines.filter((line) => line.strength >= strongest * 0.25 && !inBackground(line, scanlines, inward, k))
  if (!relevant.length) return null
  const outermost = relevant.reduce((best, line) => (inward * line.b < inward * best.b ? line : best))
  return { side, b: outermost.b, m: outermost.m, center }
}

/**
 * Whether a line looks like part of a patterned background rather than the card's edge: the colour just inside it
 * changes from one line across to the next, and the colour just outside it about as much. A narrow strip, so even a
 * fine pattern shows. Artwork that runs into the
 * border makes the inside of a card's edge uneven too, but then the outside is the plain table.
 */
function inBackground(line, scanlines, inward, k) {
  const roughness = (offset) => {
    let total = 0
    let count = 0
    let previous = null
    for (const { v, profile, start } of scanlines) {
      const at = Math.round(line.b + line.m * v - start + offset)
      const color = at >= 0 && at < profile.length / 3 ? profile.subarray(at * 3, at * 3 + 3) : null
      if (color && previous) {
        total += Math.abs(color[0] - previous[0]) + Math.abs(color[1] - previous[1]) + Math.abs(color[2] - previous[2])
        count++
      }
      previous = color
    }
    return count ? total / count : 0
  }
  // Two single pixels on each side, so a pattern can't hide between them.
  const inside = Math.max(roughness(inward * (k + 1)), roughness(inward * (2 * k + 1)))
  const outside = Math.max(roughness(-inward * (k + 1)), roughness(-inward * (2 * k + 1)))
  return inside > Math.max(16, line.strength * 0.25) && outside > 0.5 * inside
}

/**
 * The colours along one line across a side, averaged over that line and its two neighbours against noise: three
 * numbers (red, green, blue) per pixel from `start` to `end`.
 */
function readProfile({ data, width, height }, upright, along, start, end) {
  const length = end - start
  const profile = new Float32Array(length * 3)
  for (let offset = -1; offset <= 1; offset++) {
    const line = Math.min(Math.max(along + offset, 0), (upright ? height : width) - 1)
    for (let i = 0; i < length; i++) {
      const position = Math.min(Math.max(start + i, 0), (upright ? width : height) - 1)
      const p = upright ? (line * width + position) * 4 : (position * width + line) * 4
      profile[i * 3] += data[p] / 3
      profile[i * 3 + 1] += data[p + 1] / 3
      profile[i * 3 + 2] += data[p + 2] / 3
    }
  }
  return profile
}

/**
 * The colour step at every boundary of a profile: the mean colour of the k pixels after it minus that of the k before
 * it, per channel. Boundary b lies between pixel b - 1 and pixel b. Returns the three differences per boundary.
 */
function stepVectors(profile, k) {
  const n = profile.length / 3
  const sums = new Float64Array((n + 1) * 3)
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) sums[(i + 1) * 3 + c] = sums[i * 3 + c] + profile[i * 3 + c]
  }
  const steps = new Float32Array((n + 1) * 3)
  for (let b = k; b <= n - k; b++) {
    for (let c = 0; c < 3; c++) {
      const after = sums[(b + k) * 3 + c] - sums[b * 3 + c]
      const before = sums[b * 3 + c] - sums[(b - k) * 3 + c]
      steps[b * 3 + c] = (after - before) / k
    }
  }
  return steps
}

function stepStrengths(profile, k) {
  const steps = stepVectors(profile, k)
  const strengths = new Float32Array(steps.length / 3)
  for (let b = 0; b < strengths.length; b++) {
    strengths[b] = Math.abs(steps[b * 3]) + Math.abs(steps[b * 3 + 1]) + Math.abs(steps[b * 3 + 2])
  }
  return strengths
}

/** The sharpest steps: the highest within k on both sides and at least [MIN_STEP], placed between pixels. */
function stepEdges(strengths, k, minimum = MIN_STEP) {
  const edges = []
  for (let b = 1; b < strengths.length - 1; b++) {
    const value = strengths[b]
    if (value < minimum) continue
    let peak = true
    for (let d = 1; d <= k && peak; d++) {
      if ((b - d >= 0 && strengths[b - d] > value) || (b + d < strengths.length && strengths[b + d] >= value)) peak = false
    }
    if (peak) edges.push({ at: b + subPixel(strengths[b - 1], value, strengths[b + 1]), strength: value })
  }
  return edges
}

/** Where the top of a parabola through three neighbouring values lies, from -0.5 to 0.5 around the middle one. */
function subPixel(before, middle, after) {
  const curve = before - 2 * middle + after
  if (curve >= 0) return 0
  return Math.min(0.5, Math.max(-0.5, (0.5 * (before - after)) / curve))
}

/**
 * A vote over straight lines through the steps: every step votes for each slope it could lie on. Returns the best
 * position and slope per peak, at least `separation` pixels apart, so the outer edge and a border's inner edge stay
 * apart even on a card that's far off centre.
 */
function houghLines(scanlines, low, high, maxAngle, separation) {
  const slopes = []
  for (let angle = -maxAngle; angle <= maxAngle + 1e-9; angle += 0.25) slopes.push(Math.tan((angle * Math.PI) / 180))
  const bins = high - low + 1
  const votes = new Float32Array(slopes.length * bins)
  for (const { v, edges } of scanlines) {
    for (const { at } of edges) {
      for (let s = 0; s < slopes.length; s++) {
        const b = at - v * slopes[s] - low
        const bin = Math.floor(b)
        const share = b - bin
        if (bin >= 0 && bin < bins) votes[s * bins + bin] += 1 - share
        if (bin + 1 >= 0 && bin + 1 < bins) votes[s * bins + bin + 1] += share
      }
    }
  }
  const best = new Float32Array(bins)
  const bestSlope = new Float32Array(bins)
  for (let s = 0; s < slopes.length; s++) {
    for (let bin = 0; bin < bins; bin++) {
      const row = s * bins
      const value = votes[row + bin] + 0.5 * ((bin > 0 ? votes[row + bin - 1] : 0) + (bin < bins - 1 ? votes[row + bin + 1] : 0))
      if (value > best[bin]) {
        best[bin] = value
        bestSlope[bin] = slopes[s]
      }
    }
  }
  const minimum = scanlines.length * MIN_SUPPORT * 0.8
  const peaks = []
  const order = [...best.keys()].filter((bin) => best[bin] >= minimum).sort((a, b) => best[b] - best[a])
  for (const bin of order) {
    if (peaks.some((peak) => Math.abs(peak.bin - bin) < separation)) continue
    peaks.push({ bin, b: low + bin, m: bestSlope[bin] })
    if (peaks.length >= 24) break
  }
  return peaks
}

/** The steps close to a voted line, fitted straight with least squares; twice, so the line settles on them. */
function fitLine(scanlines, { b, m }, tolerance) {
  let line = { b, m }
  let points = []
  for (let round = 0; round < 3; round++) {
    points = []
    for (const { v, edges } of scanlines) {
      const expected = line.b + line.m * v
      let nearest = null
      for (const edge of edges) {
        if (Math.abs(edge.at - expected) <= tolerance * (round === 0 ? 2 : 1) && (!nearest || Math.abs(edge.at - expected) < Math.abs(nearest.at - expected))) {
          nearest = edge
        }
      }
      if (nearest) points.push({ v, at: nearest.at, strength: nearest.strength })
    }
    if (points.length < 3) return null
    const n = points.length
    const meanV = points.reduce((sum, p) => sum + p.v, 0) / n
    const meanAt = points.reduce((sum, p) => sum + p.at, 0) / n
    let covariance = 0
    let variance = 0
    for (const p of points) {
      covariance += (p.v - meanV) * (p.at - meanAt)
      variance += (p.v - meanV) ** 2
    }
    const slope = variance > 0 ? covariance / variance : 0
    line = { b: meanAt - slope * meanV, m: slope }
  }
  const strengths = points.map((p) => p.strength).sort((a, b) => a - b)
  return { ...line, support: points.length / scanlines.length, strength: strengths[Math.floor(strengths.length / 2)] }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. The corners, and the card warped straight

/** Where two lines meet: x = bL + mL (y - cL) for a side line, y = bT + mT (x - cT) for a top or bottom line. */
function meet(sideLine, topLine) {
  const { b: bS, m: mS, center: cS } = sideLine
  const { b: bT, m: mT, center: cT } = topLine
  const x = (bS + mS * (bT - mT * cT - cS)) / (1 - mS * mT)
  return [x, bT + mT * (x - cT)]
}

/** Top left, top right, bottom right and bottom left. */
function cornersOf(lines) {
  return [meet(lines.left, lines.top), meet(lines.right, lines.top), meet(lines.right, lines.bottom), meet(lines.left, lines.bottom)]
}

const distance = ([x1, y1], [x2, y2]) => Math.hypot(x2 - x1, y2 - y1)

/** Four corners that could be a card: a convex shape of a reasonable size and shape, mostly inside the photo. */
function plausible(corners, image) {
  if (corners.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) return false
  const slack = 0.1 * Math.max(image.width, image.height)
  if (corners.some(([x, y]) => x < -slack || y < -slack || x > image.width + slack || y > image.height + slack)) return false
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = corners[i]
    const [bx, by] = corners[(i + 1) % 4]
    const [cx, cy] = corners[(i + 2) % 4]
    const turn = Math.sign((bx - ax) * (cy - by) - (by - ay) * (cx - bx))
    if (turn === 0 || (sign && turn !== sign)) return false
    sign = turn
  }
  const [tl, tr, br, bl] = corners
  const width = (distance(tl, tr) + distance(bl, br)) / 2
  const height = (distance(tl, bl) + distance(tr, br)) / 2
  const ratio = width / height
  return width > 40 && height > 40 && ratio > 0.45 && ratio < 2.2
}

/**
 * The size of the straight picture and where the card sits in it, with the mapping from the picture back to the
 * photo. The card's size comes from its sides in the photo; the aspect it gets doesn't change the centering.
 */
function straightLayout(corners) {
  const [tl, tr, br, bl] = corners
  let width = (distance(tl, tr) + distance(bl, br)) / 2
  let height = (distance(tl, bl) + distance(tr, br)) / 2
  const margin = width * MARGIN
  const scale = Math.min(1, MAX_SIDE / (Math.max(width, height) + 2 * margin))
  width *= scale
  height *= scale
  const room = Math.round(margin * scale)
  const card = { left: room, top: room, right: room + width, bottom: room + height }
  const target = [
    [card.left, card.top],
    [card.right, card.top],
    [card.right, card.bottom],
    [card.left, card.bottom],
  ]
  return {
    width: Math.round(width + 2 * room),
    height: Math.round(height + 2 * room),
    card,
    corners: target,
    toPhoto: homography(target, corners),
  }
}

/** The projective mapping that sends each of four points to its partner, as nine numbers (the last one 1). */
function homography(from, to) {
  const rows = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]
    const [u, v] = to[i]
    rows.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u])
    rows.push([0, 0, 0, x, y, 1, -x * v, -y * v, v])
  }
  return [...solve(rows), 1]
}

/** Gaussian elimination with partial pivoting on an augmented 8 × 9 system. */
function solve(rows) {
  const n = rows.length
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    ;[rows[col], rows[pivot]] = [rows[pivot], rows[col]]
    for (let row = 0; row < n; row++) {
      if (row === col) continue
      const factor = rows[row][col] / rows[col][col]
      for (let c = col; c <= n; c++) rows[row][c] -= factor * rows[col][c]
    }
  }
  return rows.map((row, i) => row[n] / row[i])
}

function project(h, [x, y]) {
  const w = h[6] * x + h[7] * y + h[8]
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]
}

function invert(h) {
  const [a, b, c, d, e, f, g, i, j] = h
  const inverse = [e * j - f * i, c * i - b * j, b * f - c * e, f * g - d * j, a * j - c * g, c * d - a * f, d * i - e * g, b * g - a * i, a * e - b * d]
  return inverse.map((value) => value / inverse[8])
}

/** The straight picture: every pixel looked up in the photo, between its four nearest pixels. */
function warp({ data, width, height }, layout) {
  const out = new Uint8ClampedArray(layout.width * layout.height * 4)
  const h = layout.toPhoto
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) {
      const w = h[6] * (x + 0.5) + h[7] * (y + 0.5) + h[8]
      const u = (h[0] * (x + 0.5) + h[1] * (y + 0.5) + h[2]) / w - 0.5
      const v = (h[3] * (x + 0.5) + h[4] * (y + 0.5) + h[5]) / w - 0.5
      const x0 = Math.min(Math.max(Math.floor(u), 0), width - 1)
      const y0 = Math.min(Math.max(Math.floor(v), 0), height - 1)
      const x1 = Math.min(x0 + 1, width - 1)
      const y1 = Math.min(y0 + 1, height - 1)
      const fx = Math.min(Math.max(u - x0, 0), 1)
      const fy = Math.min(Math.max(v - y0, 0), 1)
      const p00 = (y0 * width + x0) * 4
      const p10 = (y0 * width + x1) * 4
      const p01 = (y1 * width + x0) * 4
      const p11 = (y1 * width + x1) * 4
      const q = (y * layout.width + x) * 4
      for (let c = 0; c < 3; c++) {
        const top = data[p00 + c] + (data[p10 + c] - data[p00 + c]) * fx
        const bottom = data[p01 + c] + (data[p11 + c] - data[p01 + c]) * fx
        out[q + c] = top + (bottom - top) * fy
      }
      out[q + 3] = 255
    }
  }
  return { data: out, width: layout.width, height: layout.height }
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. The outer edges and the inner frame on the straight card

/**
 * How strong an edge is at each boundary along a side, over all lines across it: the median, so an edge only counts
 * when most lines show it. A frame's edge runs along the whole side, even where artwork meets it in other colours;
 * small print in a border, the artwork's own lines and glare don't.
 */
function sideProfile(image, card, side, start, end, { k = stepWidth(card), part = [0.12, 0.88] } = {}) {
  const upright = vertical(side)
  const alongStart = upright ? card.top : card.left
  const alongLength = upright ? card.bottom - card.top : card.right - card.left
  const alongFrom = Math.round(alongStart + part[0] * alongLength)
  const alongTo = Math.round(alongStart + part[1] * alongLength)
  const from = Math.max(k, Math.floor(start))
  const to = Math.min((upright ? image.width : image.height) - k, Math.ceil(end))
  const count = to - from + 1
  if (count < 3) return null
  const lines = []
  for (let along = alongFrom; along < alongTo; along += 2) lines.push(along)
  const columns = Array.from({ length: count }, () => new Float32Array(lines.length))
  lines.forEach((along, row) => {
    const strengths = stepStrengths(readProfile(image, upright, along, from - k, to + k), k)
    for (let i = 0; i < count; i++) columns[i][row] = strengths[i + k]
  })
  return { from, strengths: Float32Array.from(columns, median), k }
}

function median(values) {
  const sorted = values.slice().sort()
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/**
 * The outer edge of each side on the straight card, as a line. The outermost clear edge near where the first look put
 * it: over hundreds of lines a faint edge stands out (a silver border on a light table), while a patterned background
 * fades, because it no longer lines up once the card is straight. The two halves of the side give the line's tilt.
 */
function refineOuterLines(image, card) {
  const lines = {}
  const k = stepWidth(card)
  for (const side of SIDES) {
    const upright = vertical(side)
    const across = upright ? card.right - card.left : card.bottom - card.top
    const inward = inwardOf(side)
    const center = upright ? (card.top + card.bottom) / 2 : (card.left + card.right) / 2
    lines[side] = { side, b: card[side], m: 0, center }
    const ends = [card[side] - inward * 0.075 * across, card[side] + inward * 0.06 * across]
    const low = Math.min(...ends)
    const high = Math.max(...ends)
    const profile = sideProfile(image, card, side, low, high)
    if (!profile) continue
    const { strengths } = profile
    const reach = 3 * k + 2
    const edges = stepEdges(strengths, k, 0).map((edge) => {
      const i = Math.round(edge.at)
      let floor = edge.strength
      for (let d = 1; d <= reach; d++) {
        const j = i - inward * d
        if (j >= 0 && j < strengths.length) floor = Math.min(floor, strengths[j])
      }
      return { at: profile.from + edge.at, prominence: edge.strength - floor }
    })
    const clearest = Math.max(0, ...edges.map((edge) => edge.prominence))
    const clear = edges
      .filter((edge) => edge.prominence >= Math.max(10, 0.1 * clearest))
      .sort((a, b) => inward * (a.at - b.at))
    if (!clear.length) continue
    const chosen = clear[0]
    // The tilt, from where the edge is in each half of the side.
    const halves = [
      [0.12, 0.5],
      [0.5, 0.88],
    ].map((part) => {
      const half = sideProfile(image, card, side, chosen.at - k - 2, chosen.at + k + 2, { part })
      const peaks = half ? stepEdges(half.strengths, k, 0) : []
      if (!peaks.length) return null
      const peak = peaks.reduce((best, edge) => (edge.strength > best.strength ? edge : best))
      const alongStart = upright ? card.top : card.left
      const alongLength = upright ? card.bottom - card.top : card.right - card.left
      return { at: half.from + peak.at, along: alongStart + ((part[0] + part[1]) / 2) * alongLength }
    })
    if (halves[0] && halves[1]) {
      const m = (halves[1].at - halves[0].at) / (halves[1].along - halves[0].along)
      lines[side] = { side, b: (halves[0].at + halves[1].at) / 2, m, center }
    } else {
      lines[side] = { side, b: chosen.at, m: 0, center }
    }
  }
  return lines
}

/**
 * The outer edges once more on the straight card, to the pixel: the sharpest edge right where the corners put it. The
 * search stays narrow, so a thin border's inner edge next to it can't win.
 */
function findOuterBox(image, card) {
  const box = { ...card }
  const reach = stepWidth(card) + 2
  for (const side of SIDES) {
    const profile = sideProfile(image, card, side, card[side] - reach, card[side] + reach)
    if (!profile) continue
    const edges = stepEdges(profile.strengths, profile.k)
    if (!edges.length) continue
    const strongest = edges.reduce((best, edge) => (edge.strength > best.strength ? edge : best))
    box[side] = profile.from + strongest.at
  }
  return box
}

/**
 * The inner frame, where the even border ends. Per side that's normally the first clear edge inward from the outer
 * edge; an edge further in only wins when the first ones are faint next to it. A side without any edge (a full art or
 * borderless card) stays null.
 *
 * Most designs have a border about equally wide all round (Pokémon), so left plus right is about top plus bottom,
 * however far off centre the card is. When each side's own choice nearly agrees with that, the four sides are chosen
 * together, which keeps a line off small print in the border or a band in its design. A design that's clearly uneven
 * (Magic's modern frame has a wider border at the bottom) keeps each side's own choice.
 */
function findInnerBox(image, outer) {
  const options = Object.fromEntries(SIDES.map((side) => [side, innerCandidates(image, outer, side)]))
  const own = Object.fromEntries(
    SIDES.map((side) => [side, options[side].reduce((best, option) => (!best || option.cost < best.cost ? option : best), null)]),
  )
  const atOf = (chosen) => Object.fromEntries(SIDES.map((side) => [side, chosen[side]?.at ?? null]))
  if (SIDES.some((side) => !own[side]) || mismatch(own) > UNEVEN_DESIGN) return atOf(own)

  let best = Infinity
  let inner = atOf(own)
  const pick = (index, chosen, cost) => {
    if (index === SIDES.length) {
      const total = cost + 60 * Math.max(0, mismatch(chosen) - 0.12) ** 2
      if (total < best) {
        best = total
        inner = atOf(chosen)
      }
      return
    }
    const side = SIDES[index]
    for (const option of options[side]) pick(index + 1, { ...chosen, [side]: option }, cost + option.cost)
  }
  pick(0, {}, 0)
  return inner
}

/** How far left plus right and top plus bottom differ, as a share of their mean. */
function mismatch(chosen) {
  const leftRight = chosen.left.width + chosen.right.width
  const topBottom = chosen.top.width + chosen.bottom.width
  return Math.abs(leftRight - topBottom) / ((leftRight + topBottom) / 2)
}

/**
 * The edges on one side that could be where the border ends, nearest the outer edge first, each with a cost: low for
 * a clear edge, higher for a faint one and for every clear edge it would skip on its way in.
 */
function innerCandidates(image, outer, side) {
  const across = vertical(side) ? outer.right - outer.left : outer.bottom - outer.top
  const inward = inwardOf(side)
  const k = stepWidth(outer)
  const near = outer[side] + inward * Math.max(k + 1, MIN_BORDER * across)
  const far = outer[side] + inward * MAX_BORDER * across
  // From right by the outer edge, so even a thin border's quiet stretch is there to compare its edge with.
  // A narrower step than elsewhere: the median over hundreds of lines keeps it from noise, and it keeps the two edges
  // of a thin line along the frame apart.
  const fine = Math.max(2, Math.round(0.6 * k))
  const start = outer[side] + inward
  const profile = sideProfile(image, outer, side, Math.min(start, far), Math.max(start, far), { k: fine })
  if (!profile) return []
  const { strengths } = profile
  // How far an edge stands out above the quiet stretch just outward of it, where the border is when it's the right
  // one: small print or artwork further in doesn't make a border's edge look weaker.
  const reach = 3 * k + 2
  const edges = stepEdges(strengths, fine, 0)
    .map((edge) => {
      const i = Math.round(edge.at)
      let floor = edge.strength
      for (let d = 1; d <= reach; d++) {
        const j = i - inward * d
        if (j >= 0 && j < strengths.length) floor = Math.min(floor, strengths[j])
      }
      const at = profile.from + edge.at
      return { at, width: inward * (at - outer[side]), prominence: edge.strength - floor }
    })
    .filter((edge) => edge.prominence >= MIN_STEP * 0.75 && inward * (edge.at - near) >= 0 && inward * (far - edge.at) >= 0)
  if (!edges.length) return []
  // The nearest few that are at all clear: the border's edge is near the outer edge, whatever lies further in.
  const clearest = Math.max(...edges.map((edge) => edge.prominence))
  const kept = edges
    .filter((edge) => edge.prominence >= 0.12 * clearest)
    .sort((a, b) => a.width - b.width)
    .slice(0, 8)
  // An edge right behind a clear one is the far side of a thin outline or band along the frame (Magic's coloured
  // line, the dark rim round a Pokémon frame): the border ends at the first of the two.
  const outline = Math.max(2 * k, 0.007 * across)
  let skipped = 0
  return kept
    .map((edge, i) => {
      const share = edge.prominence / clearest
      const behindOutline = kept
        .slice(0, i)
        .some((before) => edge.width - before.width <= outline && before.prominence >= 0.15 * clearest)
      const option = behindOutline ? null : { at: edge.at, width: edge.width, cost: -Math.log(share) + 1.5 * skipped }
      skipped += share
      return option
    })
    .filter(Boolean)
}
