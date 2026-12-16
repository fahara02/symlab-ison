/**
 * The disc. At 33 1/3 turns a minute one turn lasts 1.8 s, which is 90 frames of 20 ms: every frame is cut as exactly
 * 4 degrees of groove, from the samples in that frame and nothing else.
 */

export const FRAMES_PER_TURN = 90;
export const TURNS = 16;
export const DISC_FRAMES = FRAMES_PER_TURN * TURNS;

const SIZE = 1600;
const CENTRE = SIZE / 2;
const EDGE = SIZE * 0.492;
const FIRST_GROOVE = SIZE * 0.47;
const LAST_GROOVE = SIZE * 0.205;
const LABEL = SIZE * 0.165;
const PITCH = (FIRST_GROOVE - LAST_GROOVE) / TURNS;
const FRAME_ANGLE = (2 * Math.PI) / FRAMES_PER_TURN;
const POINTS = 40;

const LACQUER = "#16100f";
const GROOVE = "#f7d9cc";
const TAIL = "#8fdcec";
const LABEL_PAPER = "#b9e4ec";

/** Where the groove runs at a frame: its angle and its distance from the centre. */
function groove(frame) {
  return { angle: frame * FRAME_ANGLE, radius: FIRST_GROOVE - (frame / FRAMES_PER_TURN) * PITCH };
}

/** The loudest sample (with its sign) in one slice of a frame: a 320-sample frame has far more samples than pixels. */
function peakOf(samples, from, to) {
  let peak = 0;
  for (let index = from; index < to; index++) {
    const sample = samples[index] ?? 0;
    if (Math.abs(sample) > Math.abs(peak)) peak = sample;
  }
  return peak;
}

export class Disc {
  #lacquer = document.createElement("canvas");
  #ink;
  #view;
  #screen;
  #lines = ["", ""];

  constructor(canvas) {
    this.#lacquer.width = SIZE;
    this.#lacquer.height = SIZE;
    this.#ink = this.#lacquer.getContext("2d");
    this.#view = canvas;
    this.#screen = canvas.getContext("2d");
    this.wipe();
  }

  /** A fresh lacquer. */
  wipe() {
    const ink = this.#ink;
    ink.clearRect(0, 0, SIZE, SIZE);
    ink.fillStyle = LACQUER;
    ink.beginPath();
    ink.arc(CENTRE, CENTRE, EDGE, 0, 2 * Math.PI);
    ink.fill();
    ink.strokeStyle = "rgb(247 217 204 / 0.09)";
    ink.lineWidth = 1;
    for (let turn = 0; turn <= TURNS; turn++) {
      ink.beginPath();
      ink.arc(CENTRE, CENTRE, FIRST_GROOVE - turn * PITCH, 0, 2 * Math.PI);
      ink.stroke();
    }
    ink.fillStyle = LABEL_PAPER;
    ink.beginPath();
    ink.arc(CENTRE, CENTRE, LABEL, 0, 2 * Math.PI);
    ink.fill();
  }

  /** Cuts one frame into the groove. A short last frame covers a shorter arc, in its own colour. */
  cut(index, samples, frameSamples) {
    const ink = this.#ink;
    const share = samples.length / frameSamples;
    const points = Math.max(2, Math.round(POINTS * share));
    ink.strokeStyle = share < 1 ? TAIL : GROOVE;
    ink.lineWidth = share < 1 ? 7 : 2.4;
    ink.beginPath();
    for (let point = 0; point <= points; point++) {
      const along = (point / points) * share;
      const { angle, radius } = groove(index + along);
      const width = samples.length / points;
      const swing = peakOf(samples, Math.floor((point - 1) * width), Math.floor(point * width)) * PITCH * 0.62;
      const x = CENTRE + (radius + swing) * Math.cos(angle);
      const y = CENTRE + (radius + swing) * Math.sin(angle);
      if (point === 0) ink.moveTo(x, y);
      else ink.lineTo(x, y);
    }
    ink.stroke();
  }

  /** Marks where a capture was lost: a scratch across the disc at that frame. */
  scratch(frame) {
    const { angle, radius } = groove(frame);
    const ink = this.#ink;
    ink.strokeStyle = "#ffffff";
    ink.lineWidth = 6;
    ink.beginPath();
    ink.moveTo(
      CENTRE + (radius + PITCH * 1.6) * Math.cos(angle - 0.03),
      CENTRE + (radius + PITCH * 1.6) * Math.sin(angle - 0.03),
    );
    ink.lineTo(CENTRE + LABEL * 1.06 * Math.cos(angle + 0.12), CENTRE + LABEL * 1.06 * Math.sin(angle + 0.12));
    ink.stroke();
  }

  /** The two lines on the label. */
  title(...lines) {
    this.#lines = lines;
  }

  /** Which frame is under a point of the canvas, given the disc's turn; undefined off the grooves. */
  frameAt(x, y, turned) {
    const box = this.#view.getBoundingClientRect();
    const dx = ((x - box.left) / box.width - 0.5) * SIZE;
    const dy = ((y - box.top) / box.height - 0.5) * SIZE;
    const angle = (((Math.atan2(dy, dx) - turned) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const turns = (FIRST_GROOVE - Math.hypot(dx, dy)) / PITCH;
    const turn = Math.round(turns - angle / (2 * Math.PI));
    const frame = Math.floor((turn + angle / (2 * Math.PI)) * FRAMES_PER_TURN);
    return turn >= 0 && frame < DISC_FRAMES ? frame : undefined;
  }

  /** Draws the disc turned by `turned`, with the head over `head` (a frame number) and a highlighted frame. */
  draw({ turned, head, marked }) {
    const view = this.#view;
    const pixels = Math.round(view.clientWidth * Math.min(window.devicePixelRatio || 1, 2));
    if (view.width !== pixels) {
      view.width = pixels;
      view.height = pixels;
    }
    const screen = this.#screen;
    const scale = pixels / SIZE;
    screen.setTransform(scale, 0, 0, scale, 0, 0);
    screen.clearRect(0, 0, SIZE, SIZE);
    screen.translate(CENTRE, CENTRE);
    screen.save();
    screen.rotate(turned);
    screen.drawImage(this.#lacquer, -CENTRE, -CENTRE);
    if (marked !== undefined) this.#mark(marked);
    this.#drawLabel();
    screen.restore();
    if (head !== undefined) this.#drawHead(head, turned);
  }

  #mark(frame) {
    const { angle, radius } = groove(frame);
    const screen = this.#screen;
    screen.strokeStyle = TAIL;
    screen.lineWidth = PITCH * 1.1;
    screen.beginPath();
    screen.arc(0, 0, radius, angle, angle + FRAME_ANGLE);
    screen.stroke();
  }

  #drawLabel() {
    const screen = this.#screen;
    screen.fillStyle = LACQUER;
    screen.textAlign = "center";
    screen.font = '800 64px "Archivo"';
    screen.fillText("ISON", 0, -LABEL * 0.36);
    screen.font = '500 27px "Archivo"';
    screen.fillText(this.#lines[0] ?? "", 0, LABEL * 0.42);
    screen.fillText(this.#lines[1] ?? "", 0, LABEL * 0.6);
    screen.beginPath();
    screen.arc(0, 0, 13, 0, 2 * Math.PI);
    screen.fill();
  }

  #drawHead(frame, turned) {
    const { angle, radius } = groove(Math.min(frame, DISC_FRAMES));
    const screen = this.#screen;
    const at = angle + turned;
    screen.save();
    screen.translate(radius * Math.cos(at), radius * Math.sin(at));
    screen.fillStyle = "#ffffff";
    screen.beginPath();
    screen.moveTo(0, 0);
    screen.lineTo(-30, -70);
    screen.lineTo(-30, -190);
    screen.lineTo(30, -190);
    screen.lineTo(30, -70);
    screen.closePath();
    screen.fill();
    screen.restore();
  }
}

/** How far the disc turns in one frame. */
export const frameAngle = FRAME_ANGLE;
