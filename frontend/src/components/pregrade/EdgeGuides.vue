<script setup>
import { computed, ref, shallowRef } from 'vue'
import { t } from '../../utils/i18n'

/**
 * A photo with the card's outer edge (blue) and its inner frame (amber) as lines the customer drags onto the exact
 * edges (phase 11, pre-grade check). Arrow keys move a focused line by one step, with Shift by ten. The two boxes are
 * v-models, in thousandths of the photo.
 *
 * Since 2026-12-08 a line moves as far as the finger does from where it took hold, instead of jumping to the finger, so
 * the finger can rest beside the line rather than on it. While dragging, a magnifier above the finger shows the line
 * on the photo four times larger.
 */
const props = defineProps({
  src: { type: String, required: true },
  label: { type: String, required: true },
})
const outer = defineModel('outer', { type: Object, required: true })
const inner = defineModel('inner', { type: Object, required: true })

const frame = ref(null)
// The line being dragged, where the pointer took hold of it, and where the pointer is now (in pixels of the frame).
// Shallow, so `line` stays the entry of LINES it is compared with.
const dragging = shallowRef(null)

const LOUPE = 128
const ZOOM = 4
/** Room at the top of the screen that the sticky header may cover, in CSS pixels. */
const HEADER_ROOM = 96

const LINES = [
  { box: 'outer', side: 'left' },
  { box: 'outer', side: 'right' },
  { box: 'outer', side: 'top' },
  { box: 'outer', side: 'bottom' },
  { box: 'inner', side: 'left' },
  { box: 'inner', side: 'right' },
  { box: 'inner', side: 'top' },
  { box: 'inner', side: 'bottom' },
]

const vertical = (line) => line.side === 'left' || line.side === 'right'
const model = (line) => (line.box === 'outer' ? outer : inner)

/** Keeps the lines in order: outer left < inner left < inner right < outer right, and the same top to bottom. */
function limits(line) {
  const o = outer.value
  const i = inner.value
  const gap = 4
  const bounds = {
    'outer-left': [0, i.left - gap],
    'inner-left': [o.left + gap, i.right - gap],
    'inner-right': [i.left + gap, o.right - gap],
    'outer-right': [i.right + gap, 1000],
    'outer-top': [0, i.top - gap],
    'inner-top': [o.top + gap, i.bottom - gap],
    'inner-bottom': [i.top + gap, o.bottom - gap],
    'outer-bottom': [i.bottom + gap, 1000],
  }
  return bounds[`${line.box}-${line.side}`]
}

function set(line, value) {
  const [low, high] = limits(line)
  const box = model(line)
  box.value = { ...box.value, [line.side]: Math.min(Math.max(value, low), high) }
}

function onPointerDown(line, event) {
  if (!frame.value) return
  const rect = frame.value.getBoundingClientRect()
  dragging.value = {
    line,
    from: model(line).value[line.side],
    start: vertical(line) ? event.clientX : event.clientY,
    pointer: { x: event.clientX - rect.left, y: event.clientY - rect.top },
    screenY: event.clientY,
  }
  event.target.setPointerCapture(event.pointerId)
}

function onPointerMove(event) {
  const drag = dragging.value
  if (!drag || !frame.value) return
  const rect = frame.value.getBoundingClientRect()
  const moved = (vertical(drag.line) ? event.clientX : event.clientY) - drag.start
  set(drag.line, drag.from + (moved / (vertical(drag.line) ? rect.width : rect.height)) * 1000)
  dragging.value = { ...drag, pointer: { x: event.clientX - rect.left, y: event.clientY - rect.top }, screenY: event.clientY }
}

function onPointerUp() {
  dragging.value = null
}

function onKeydown(line, event) {
  const step = event.shiftKey ? 10 : 1
  const keys = vertical(line) ? { ArrowLeft: -step, ArrowRight: step } : { ArrowUp: -step, ArrowDown: step }
  const delta = keys[event.key]
  if (delta === undefined) return
  event.preventDefault()
  set(line, model(line).value[line.side] + delta)
}

const style = (line) => {
  const value = `${model(line).value[line.side] / 10}%`
  return vertical(line) ? { left: value } : { top: value }
}

const lineLabel = (line) => t(`pregrade.lines.${line.box}.${line.side}`)
const boxes = computed(() => ({ outer: outer.value, inner: inner.value }))

/**
 * The magnifier: the photo around the dragged line, enlarged, above the finger, or below it when the finger is near
 * the top of the screen, where the sticky header would hide it.
 */
const loupe = computed(() => {
  const drag = dragging.value
  if (!drag || !frame.value) return null
  const width = frame.value.clientWidth
  const height = frame.value.clientHeight
  const clamp = (value, low, high) => Math.min(Math.max(value, low), high)
  const value = model(drag.line).value[drag.line.side] / 1000
  const focus = vertical(drag.line)
    ? { x: value * width, y: clamp(drag.pointer.y, 0, height) }
    : { x: clamp(drag.pointer.x, 0, width), y: value * height }
  const above = drag.screenY - LOUPE - 32 >= HEADER_ROOM
  return {
    class: [drag.line.box, vertical(drag.line) ? 'vertical' : 'horizontal'],
    style: {
      left: `${clamp(drag.pointer.x - LOUPE / 2, -LOUPE / 4, width - (LOUPE * 3) / 4)}px`,
      top: `${above ? drag.pointer.y - LOUPE - 32 : drag.pointer.y + 32}px`,
      backgroundImage: `url(${props.src})`,
      backgroundSize: `${width * ZOOM}px ${height * ZOOM}px`,
      backgroundPosition: `${LOUPE / 2 - focus.x * ZOOM}px ${LOUPE / 2 - focus.y * ZOOM}px`,
    },
  }
})
</script>

<template>
  <figure class="guides">
    <div ref="frame" class="frame" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="onPointerUp">
      <img :src="src" :alt="label" draggable="false" />
      <button
        v-for="line in LINES"
        :key="`${line.box}-${line.side}`"
        type="button"
        class="line"
        :class="[line.box, vertical(line) ? 'vertical' : 'horizontal', { active: dragging?.line === line }]"
        :style="style(line)"
        :aria-label="lineLabel(line)"
        :aria-valuenow="Math.round(boxes[line.box][line.side])"
        role="slider"
        aria-valuemin="0"
        aria-valuemax="1000"
        @pointerdown.prevent="onPointerDown(line, $event)"
        @keydown="onKeydown(line, $event)"
      ></button>
      <div v-if="loupe" class="loupe" :class="loupe.class" :style="loupe.style" aria-hidden="true"></div>
    </div>
    <figcaption>{{ label }}</figcaption>
  </figure>
</template>

<style scoped>
.guides {
  margin: 0;
}

.frame {
  position: relative;
  touch-action: none;
  user-select: none;
}

.frame img {
  display: block;
  width: 100%;
  border-radius: var(--radius-sm);
}

/* A thin visible line inside a wide invisible grip, so a finger can catch it. */
.line {
  position: absolute;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: grab;
}

.line::after {
  position: absolute;
  content: '';
}

.line.vertical {
  top: 0;
  bottom: 0;
  width: 24px;
  transform: translateX(-50%);
  cursor: ew-resize;
}

.line.vertical::after {
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
}

.line.horizontal {
  right: 0;
  left: 0;
  height: 24px;
  transform: translateY(-50%);
  cursor: ns-resize;
}

.line.horizontal::after {
  top: 50%;
  right: 0;
  left: 0;
  height: 2px;
  transform: translateY(-50%);
}

.line.outer::after {
  background: var(--color-brand);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 70%);
}

.line.inner::after {
  background: var(--color-warning);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 70%);
}

.line:focus-visible::after,
.line.active::after {
  outline: 2px solid var(--color-focus);
  outline-offset: 1px;
}

/* The magnifier, with the dragged line through its middle. */
.loupe {
  position: absolute;
  z-index: 2;
  width: 128px;
  height: 128px;
  border: 3px solid #fff;
  border-radius: 50%;
  background-color: var(--color-surface);
  background-repeat: no-repeat;
  box-shadow: 0 4px 16px rgb(0 0 0 / 35%);
  pointer-events: none;
}

.loupe::after {
  position: absolute;
  content: '';
}

.loupe.vertical::after {
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  transform: translateX(-50%);
}

.loupe.horizontal::after {
  top: 50%;
  right: 0;
  left: 0;
  height: 2px;
  transform: translateY(-50%);
}

.loupe.outer::after {
  background: var(--color-brand);
}

.loupe.inner::after {
  background: var(--color-warning);
}

figcaption {
  margin-top: var(--space-1);
  color: var(--color-ink-soft);
  font-size: var(--text-sm);
  text-align: center;
}
</style>
