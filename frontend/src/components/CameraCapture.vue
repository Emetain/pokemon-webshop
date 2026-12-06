<script setup>
import { nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Camera, Flashlight, FlashlightOff, ImageUp, X } from 'lucide-vue-next'
import FormMessage from './FormMessage.vue'
import { t } from '../utils/i18n'
import { sharpness } from '../utils/sharpness'

/**
 * A live camera view with a shutter button, inside the page. On a computer it sits in the page; on a phone it fills
 * the screen like a camera app (2026-12-06). Phones used to open their own camera app from a file input, and the
 * browser was often closed in the background meanwhile: the page loaded again and the photo was lost.
 * On a phone the view is zoomed in, so the card fills the frame at a distance the camera can focus at, and a press of
 * the shutter keeps the sharpest of a few frames.
 * Emits `photo` with a JPEG of the card frame and a margin around it, `pick` when the customer would rather choose a
 * photo (on a phone always offered, otherwise when there's no camera or no access to it), and `close`.
 */
defineProps({
  /** The line below the camera; the scanner's by default. */
  hint: { type: String, default: '' },
  /** On a phone, the line at the top of the screen, such as which side of the card to photograph. */
  title: { type: String, default: '' },
})

const emit = defineEmits(['photo', 'pick', 'close'])

/** A phone or tablet: the camera takes the whole screen, in the browser's modal dialog (focus, Escape, inert page). */
const fullscreen = window.matchMedia('(pointer: coarse), (max-width: 40rem)').matches

const root = ref(null)
const video = ref(null)
const shutter = ref(null)
const guide = ref(null)
const ready = ref(false)
const failure = ref('')
const torch = reactive({ available: false, on: false })
const zoom = ref(1)
const capturing = ref(false)
let stream = null
let closed = false
let previousOverflow = ''

onMounted(() => {
  if (fullscreen) {
    root.value.showModal()
    // A phone would otherwise scroll the page behind the camera.
    previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
  }
  start()
})

onBeforeUnmount(() => {
  stop()
  if (fullscreen) document.documentElement.style.overflow = previousOverflow
})

async function start() {
  let opened
  try {
    opened = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, ...(fullscreen ? PHONE_SIZE : COMPUTER_SIZE) },
    })
  } catch (exception) {
    failure.value = failureKind(exception)
    return
  }
  if (closed) {
    // Closed while the browser was still asking for access.
    opened.getTracks().forEach((track) => track.stop())
    return
  }
  stream = opened
  tuneTrack(stream.getVideoTracks()[0])
  // Never mirrored, not even for a camera facing the customer as in a video call: the card's text has to read the
  // right way round, and the view shows exactly the photo that is taken.
  video.value.srcObject = stream
  try {
    await video.value.play()
  } catch {
    // Autoplay rules don't apply to a muted video, but a browser may still refuse; the shutter then waits for a frame.
  }
  ready.value = true
  await nextTick()
  if (fullscreen) zoom.value = previewZoom()
  shutter.value?.focus()
}

/**
 * A phone asks for its largest picture: the view is zoomed in, and the card should still have plenty of pixels. A
 * webcam at that size is slow, and a card is held close to it anyway.
 */
const PHONE_SIZE = { width: { ideal: 3840 }, height: { ideal: 2160 } }
const COMPUTER_SIZE = { width: { ideal: 1920 }, height: { ideal: 1080 } }

/** The card's width in the camera's own pixels that keeps a collector number readable. */
const CARD_PIXELS = 560
/** Like a camera app's 2.5× zoom at most: beyond that every shake of the hand shows. */
const MAX_ZOOM = 2.5

/**
 * How far the phone's view is zoomed in (2026-12-06). Without zoom the card only fills the frame at about 8 cm, closer
 * than most phone cameras can focus: the name was readable, the small collector number blurred, and the scanner was
 * rarely sure of a card. Zoomed in, the card fills the frame at 2 to 2.5 times that distance. As far as the camera's
 * pixels allow: the card keeps at least [CARD_PIXELS] across. Measured once, at zoom 1.
 */
function previewZoom() {
  const element = video.value
  const frame = guide.value?.getBoundingClientRect()
  if (!element?.videoWidth || !frame?.width) return 1
  const shown = element.getBoundingClientRect()
  const cover = Math.max(shown.width / element.videoWidth, shown.height / element.videoHeight)
  return Math.min(MAX_ZOOM, Math.max(1, frame.width / cover / CARD_PIXELS))
}

/** Keeps a phone camera focusing by itself, and offers its lamp when it has one. Browsers without either skip it. */
function tuneTrack(track) {
  const capabilities = track?.getCapabilities?.() ?? {}
  if (capabilities.focusMode?.includes('continuous')) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {})
  }
  torch.available = Boolean(capabilities.torch)
}

async function toggleTorch() {
  const track = stream?.getVideoTracks()[0]
  if (!track) return
  try {
    await track.applyConstraints({ advanced: [{ torch: !torch.on }] })
    torch.on = !torch.on
  } catch {
    torch.available = false
  }
}

function failureKind(exception) {
  switch (exception?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing'
    case 'NotReadableError':
      return 'busy'
    default:
      return 'other'
  }
}

function stop() {
  closed = true
  stream?.getTracks().forEach((track) => track.stop())
  stream = null
}

/** Room around the frame in the photo, as a share of the frame's height, for a card held a little outside it. */
const CROP_MARGIN = 0.12

/**
 * The part of the camera picture inside the card frame plus a margin, in the video's own pixels. A webcam picture is
 * wide with the card in the middle: cropping gives the scanner more pixels on the card, and a photo that looks like
 * the card it's compared with.
 */
function cropArea(element) {
  const width = element.videoWidth
  const height = element.videoHeight
  const shown = element.getBoundingClientRect()
  const frame = guide.value?.getBoundingClientRect()
  if (!frame?.height) return { x: 0, y: 0, width, height }
  // The picture is scaled to fit (object-fit: contain, on a computer) or to fill (cover, on a phone) and centred.
  const fit = getComputedStyle(element).objectFit === 'cover' ? Math.max : Math.min
  const scale = fit(shown.width / width, shown.height / height)
  const left = shown.left + (shown.width - width * scale) / 2
  const top = shown.top + (shown.height - height * scale) / 2
  const margin = frame.height * CROP_MARGIN
  const x = Math.max(0, (frame.left - margin - left) / scale)
  const y = Math.max(0, (frame.top - margin - top) / scale)
  const right = Math.min(width, (frame.right + margin - left) / scale)
  const bottom = Math.min(height, (frame.bottom + margin - top) / scale)
  return { x, y, width: right - x, height: bottom - y }
}

/** Frames looked at per press of the shutter, about a quarter of a second: the shake of the tap settles meanwhile. */
const BURST = 8
/** The width frames are compared at: enough to see the edges of the text, quick on a phone. */
const PROBE_WIDTH = 240

/** Keeps the sharpest of [BURST] frames of the card frame, at full size. */
async function capture() {
  const element = video.value
  if (!element?.videoWidth || capturing.value) return
  capturing.value = true
  const area = cropArea(element)
  const photo = document.createElement('canvas')
  photo.width = Math.round(area.width)
  photo.height = Math.round(area.height)
  const photoContext = photo.getContext('2d')
  const probe = document.createElement('canvas')
  probe.width = PROBE_WIDTH
  probe.height = Math.max(1, Math.round((PROBE_WIDTH * area.height) / area.width))
  const probeContext = probe.getContext('2d', { willReadFrequently: true })
  let best = -1
  for (let frame = 0; frame < BURST; frame++) {
    await nextFrame(element)
    if (closed) return
    probeContext.drawImage(element, area.x, area.y, area.width, area.height, 0, 0, probe.width, probe.height)
    const score = sharpness(probeContext.getImageData(0, 0, probe.width, probe.height))
    if (score > best) {
      best = score
      photoContext.drawImage(element, area.x, area.y, area.width, area.height, 0, 0, photo.width, photo.height)
    }
  }
  photo.toBlob(
    (blob) => {
      capturing.value = false
      if (!blob) return
      stop()
      emit('photo', blob)
    },
    'image/jpeg',
    0.92,
  )
}

/** The next frame of the camera; a paused video gets a moment instead, so a press never hangs. */
function nextFrame(element) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 120)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    if (element.requestVideoFrameCallback) element.requestVideoFrameCallback(done)
    else requestAnimationFrame(done)
  })
}
</script>

<template>
  <component
    :is="fullscreen ? 'dialog' : 'section'"
    ref="root"
    class="camera"
    :class="{ fullscreen }"
    :aria-label="title || t('camera.label')"
    @keydown.esc="!fullscreen && emit('close')"
    @cancel.prevent="emit('close')"
  >
    <div v-if="fullscreen" class="bar">
      <button class="round" type="button" :aria-label="t('camera.cancel')" @click="emit('close')">
        <X :size="24" aria-hidden="true" />
      </button>
      <p class="title">{{ title }}</p>
      <button v-if="torch.available" class="round" type="button" :aria-pressed="torch.on" :aria-label="t('camera.torch')" @click="toggleTorch">
        <component :is="torch.on ? FlashlightOff : Flashlight" :size="22" aria-hidden="true" />
      </button>
      <span v-else class="round-space" aria-hidden="true"></span>
    </div>

    <div v-if="!failure" class="viewport">
      <video ref="video" playsinline muted autoplay :style="zoom > 1 ? { transform: `scale(${zoom})` } : null"></video>
      <span v-if="ready" ref="guide" class="guide" aria-hidden="true"></span>
      <p v-else class="starting" role="status">{{ t('camera.starting') }}</p>
      <div v-if="fullscreen && ready" class="overlay-hint">
        <p v-if="capturing" role="status">{{ t('camera.holdStill') }}</p>
        <template v-else>
          <p>{{ hint || t('camera.hint') }}</p>
          <p>{{ t('camera.distance') }}</p>
        </template>
      </div>
    </div>
    <div v-else class="failure">
      <FormMessage>{{ t(`camera.${failure}`) }}</FormMessage>
    </div>

    <div v-if="fullscreen && !failure" class="phone-actions">
      <button class="pick" type="button" @click="emit('pick')">
        <ImageUp :size="20" aria-hidden="true" />
        {{ t('camera.pick') }}
      </button>
      <button ref="shutter" class="shutter" type="button" :disabled="!ready || capturing" :aria-label="t('camera.shoot')" @click="capture">
        <span class="shutter-dot" aria-hidden="true"></span>
      </button>
      <span aria-hidden="true"></span>
    </div>
    <div v-else class="actions">
      <button v-if="!failure" ref="shutter" class="btn btn-primary" type="button" :disabled="!ready || capturing" @click="capture">
        <Camera :size="18" aria-hidden="true" />
        {{ t('camera.shoot') }}
      </button>
      <button v-else class="btn btn-primary" type="button" @click="emit('pick')">
        <ImageUp :size="18" aria-hidden="true" />
        {{ t('camera.pick') }}
      </button>
      <button class="btn btn-secondary" type="button" @click="emit('close')">
        <X :size="18" aria-hidden="true" />
        {{ t('camera.cancel') }}
      </button>
    </div>
    <p v-if="!failure && !fullscreen" class="hint" :role="capturing ? 'status' : null">
      {{ capturing ? t('camera.holdStill') : hint || t('camera.hint') }}
    </p>
  </component>
</template>

<style scoped>
.camera {
  display: grid;
  gap: var(--space-3);
}

/* Always over a camera picture, in any theme, so these colours are fixed. */
.viewport {
  position: relative;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius-lg);
  background: #000;
}

.viewport video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

/* The shape of a card (63 × 88 mm), with the rest of the picture dimmed, to show where the card goes. */
.guide {
  position: absolute;
  top: 50%;
  left: 50%;
  height: 82%;
  aspect-ratio: 63 / 88;
  border: 2px dashed rgb(255 255 255 / 0.9);
  border-radius: 4.5% / 3.2%;
  box-shadow: 0 0 0 100vmax rgb(0 0 0 / 0.35);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.starting {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  margin: 0;
  color: rgb(255 255 255 / 0.85);
  font-size: var(--text-sm);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.hint {
  color: var(--color-ink-soft);
  font-size: var(--text-sm);
}

/* On a phone: the whole screen, black like a camera app, the shutter at the bottom within reach of a thumb. */
.camera.fullscreen {
  position: fixed;
  inset: 0;
  width: 100%;
  max-width: none;
  height: 100%;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: #000;
  color: #fff;
}

.camera.fullscreen[open] {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 0;
}

.camera.fullscreen::backdrop {
  background: #000;
}

.fullscreen .viewport {
  aspect-ratio: auto;
  border-radius: 0;
  container-type: size;
}

.fullscreen .viewport video {
  object-fit: cover;
}

/* As large as fits, with room around it for fingers holding the card. */
.fullscreen .guide {
  height: min(80cqh, calc(84cqw * 88 / 63));
}

.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: calc(env(safe-area-inset-top) + var(--space-2)) var(--space-3) var(--space-2);
}

.title {
  flex: 1;
  margin: 0;
  font-weight: 650;
  text-align: center;
}

.round,
.round-space {
  display: grid;
  flex: none;
  place-items: center;
  width: var(--touch-target);
  height: var(--touch-target);
  border: 0;
  border-radius: 50%;
}

.round {
  background: rgb(255 255 255 / 0.14);
  color: #fff;
  cursor: pointer;
}

.round[aria-pressed='true'] {
  background: #fff;
  color: #000;
}

.overlay-hint {
  position: absolute;
  right: var(--space-4);
  bottom: var(--space-3);
  left: var(--space-4);
  display: grid;
  gap: var(--space-1);
  margin: 0;
  color: #fff;
  font-size: var(--text-sm);
  text-align: center;
  text-shadow: 0 1px 3px rgb(0 0 0 / 0.8);
}

.failure {
  align-self: center;
  padding: var(--space-4);
}

.phone-actions {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-4) var(--space-3) calc(env(safe-area-inset-bottom) + var(--space-5));
}

.pick {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: var(--space-1);
  min-height: var(--touch-target);
  padding: 0 var(--space-2);
  border: 0;
  background: none;
  color: #fff;
  cursor: pointer;
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
}

.shutter {
  display: grid;
  place-items: center;
  width: 4.75rem;
  height: 4.75rem;
  padding: 0;
  border: 4px solid #fff;
  border-radius: 50%;
  background: none;
  cursor: pointer;
}

.shutter-dot {
  width: 3.75rem;
  height: 3.75rem;
  border-radius: 50%;
  background: #fff;
  transition: transform 120ms ease-out;
}

.shutter:active .shutter-dot {
  transform: scale(0.9);
}

.shutter:disabled {
  opacity: 0.5;
  cursor: default;
}

.shutter:focus-visible,
.round:focus-visible,
.pick:focus-visible {
  outline: 3px solid #fff;
  outline-offset: 3px;
}

@media (prefers-reduced-motion: reduce) {
  .shutter-dot {
    transition: none;
  }
}
</style>
