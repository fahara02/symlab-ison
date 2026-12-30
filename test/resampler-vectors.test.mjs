// The converter is the same to the bit in every engine and in ison-core: the vectors were written by the Rust crate
// (crates/ison-core/tests/vectors.rs) and this file must reach every digest from the same inputs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pcm16 } from "../dist/pcm.js";
import { sinPi, StreamingResampler } from "../dist/resampler.js";

const vectors = JSON.parse(readFileSync(new URL("../crates/ison-core/tests/vectors.json", import.meta.url), "utf8"));

const fnvOffset = 0xcbf29ce484222325n;
const fnvPrime = 0x100000001b3n;
const mask = (1n << 64n) - 1n;

function fnv(bytes) {
  let hash = fnvOffset;
  for (const byte of bytes) hash = ((hash ^ BigInt(byte)) * fnvPrime) & mask;
  return hash.toString(16).padStart(16, "0");
}

const bytesOf = (typed) => new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);

/** The Rust test's input, built the same way: xorshift32 noise over a triangle, full-scale every 997 samples. */
function vectorInput(rate, seed) {
  const length = Math.floor(rate / 2);
  const samples = new Float32Array(length);
  let state = seed >>> 0;
  for (let index = 0; index < length; index++) {
    state = (state ^ (state << 13)) >>> 0;
    state = (state ^ (state >>> 17)) >>> 0;
    state = (state ^ (state << 5)) >>> 0;
    if (index % 997 < 4) {
      samples[index] = index % 2 === 0 ? 1 : -1;
      continue;
    }
    const noise = ((state >>> 8) / 16_777_216) * 2 - 1;
    const triangle = (Math.abs((index % 64) - 32) - 16) / 32;
    samples[index] = noise * 0.25 + triangle * 0.5;
  }
  return samples;
}

function convertInQuanta(resampler, input, block) {
  const output = new Float32Array(Math.floor((input.length * resampler.outputRate) / resampler.inputRate));
  const scratch = new Float32Array(resampler.maxOutput(block) + resampler.maxFlush);
  let written = 0;
  for (let at = 0; at < input.length; at += block) {
    const produced = resampler.pushInto(input.subarray(at, at + block), scratch);
    output.set(scratch.subarray(0, produced), written);
    written += produced;
  }
  written += resampler.flushInto(output, written);
  assert.equal(written, output.length);
  return output;
}

function convertWithEmit(resampler, input, block) {
  const values = [];
  for (let at = 0; at < input.length; at += block)
    resampler.push(input.subarray(at, at + block), (v) => values.push(v));
  resampler.flush((v) => values.push(v));
  return Float32Array.from(values);
}

for (const vector of vectors.cases) {
  const { inputRate, outputRate, seed } = vector;
  test(`${inputRate} Hz to ${outputRate} Hz gives ison-core's bits, taps and PCM16`, () => {
    const input = vectorInput(inputRate, seed);
    assert.equal(input.length, vector.length);
    const resampler = new StreamingResampler(inputRate, outputRate);
    assert.equal(resampler.taps, vector.taps);
    assert.equal(fnv(bytesOf(resampler.coefficients())), vector.tableFnv1a, "the taps");
    const output = convertInQuanta(resampler, input, vectors.block);
    assert.equal(output.length, vector.outputs);
    for (const [index, bits] of vector.probes) {
      const word = new Uint32Array(output.buffer, index * 4, 1)[0];
      assert.equal(word.toString(16).padStart(8, "0"), bits, `sample ${index}`);
    }
    assert.equal(fnv(bytesOf(output)), vector.outputFnv1a, "every output bit");
    const pcm = Int16Array.from(output, (sample) => pcm16(sample));
    assert.equal(fnv(bytesOf(pcm)), vector.pcm16Fnv1a, "every PCM16 sample");
    for (const block of [1, 441]) {
      const again = convertWithEmit(new StreamingResampler(inputRate, outputRate), input, block);
      assert.equal(fnv(bytesOf(again)), vector.outputFnv1a, `blocks of ${block}`);
    }
  });
}

test("The fixed sine is within 1e-14 of Math.sin and needs no engine-chosen bits", () => {
  for (let step = -4000; step <= 4000; step++) {
    const x = step / 997;
    assert.ok(Math.abs(sinPi(x) - Math.sin(Math.PI * x)) < 1e-14, `${x}`);
  }
  assert.equal(sinPi(0), 0);
  assert.equal(sinPi(-3), -0);
});
