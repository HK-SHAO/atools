#!/usr/bin/env python3
"""Render synthetic magnitude events as a Spectrum Compact PNG."""

import argparse
import json
import math
from pathlib import Path
import random
import struct
import zlib


RATE = 48000
WINDOW = 1024
HOP = 256
BINS = 512
FRAME_TIME = HOP / RATE
BIN_HZ = RATE / WINDOW
MAX_WORK = 12_000_000
STOPS = [(0, 0, 0), (24, 34, 6), (64, 110, 22), (112, 190, 52),
         (168, 232, 120), (216, 250, 190), (255, 255, 255)]


def palette():
    colors = bytearray()
    for (a, red, blue), (b, next_red, next_blue) in zip(STOPS, STOPS[1:]):
        for level in range(a, b):
            fraction = (level - a) / (b - a)
            colors.extend((math.floor(red + (next_red - red) * fraction + 0.5),
                           level, math.floor(blue + (next_blue - blue) * fraction + 0.5)))
    colors.extend((255, 255, 255))
    return bytes(colors)


def number(event, key, minimum, maximum):
    value = event.get(key)
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise ValueError(f"{key} must be a number between {minimum:g} and {maximum:g}")
    return value


def ink(db):
    return max(0, min(255, math.floor((db + 96) * 255 / 96 + 0.5)))


def draw_event(raw, stride, duration, event, seed, work):
    if not isinstance(event, dict):
        raise ValueError("Each event must be an object")
    kind = event.get("kind")
    common = {"kind", "start", "end", "db"}
    if kind == "harmonic":
        fields = {"start_hz", "end_hz", "harmonics"}
    elif kind == "noise":
        fields = {"low_hz", "high_hz"}
    else:
        raise ValueError("kind must be harmonic or noise")
    if set(event) != common | fields:
        raise ValueError(f"{kind} fields must be {', '.join(sorted(common | fields))}")
    start = number(event, "start", 0, duration)
    end = number(event, "end", 0, duration)
    level = number(event, "db", -96, 0)
    if end - start < FRAME_TIME:
        raise ValueError(f"An event must span at least one frame ({FRAME_TIME:.6f} s)")
    first = math.ceil(start / FRAME_TIME)
    stop = min(stride - 1, math.floor(end / FRAME_TIME) + 1)
    attack = min(0.024, (end - start) / 4)
    release = min(0.16, (end - start) * 0.55)

    def frames():
        for x in range(first, stop):
            time = x * FRAME_TIME
            fade = min(1, (time - start + FRAME_TIME / 2) / attack,
                       (end - time + FRAME_TIME / 2) / release)
            yield x, (time - start) / (end - start), level + 20 * math.log10(fade)

    def paint(x, bin_index, db):
        at = (BINS - 1 - bin_index) * stride + x + 1
        value = ink(db)
        if value > raw[at]:
            raw[at] = value

    def remaining(bins):
        available = work - (stop - first) * bins
        if available < 0:
            raise ValueError("Use fewer overlapping events or shorter, narrower bands")
        return available

    if kind == "harmonic":
        start_hz = number(event, "start_hz", BIN_HZ, (BINS - 1) * BIN_HZ)
        end_hz = number(event, "end_hz", BIN_HZ, (BINS - 1) * BIN_HZ)
        harmonics = event["harmonics"]
        if type(harmonics) is not int or not 1 <= harmonics <= 32:
            raise ValueError("harmonics must be an integer between 1 and 32")
        partials = []
        for harmonic in range(1, harmonics + 1):
            sigma = 0.65 + 0.045 * harmonic
            partials.append((harmonic, 20 * math.log10(harmonic), sigma, math.ceil(3 * sigma)))
        work = remaining(sum(2 * radius + 2 for _, _, _, radius in partials))
        for x, fraction, db in frames():
            bin0 = (start_hz + fraction * (end_hz - start_hz)) / BIN_HZ
            for harmonic, loss, sigma, radius in partials:
                center = bin0 * harmonic
                if center >= BINS:
                    break
                for k in range(max(1, math.floor(center - radius)), min(BINS, math.ceil(center + radius) + 1)):
                    paint(x, k, db - loss - 4.343 * ((k - center) / sigma) ** 2)
    else:
        low = math.ceil(number(event, "low_hz", BIN_HZ, (BINS - 1) * BIN_HZ) / BIN_HZ)
        high = math.floor(number(event, "high_hz", BIN_HZ, (BINS - 1) * BIN_HZ) / BIN_HZ)
        if low > high:
            raise ValueError("The noise band must contain at least one frequency bin")
        work = remaining(high - low + 1)
        texture = random.Random(seed)
        tilt = 18 / max(1, high - low)
        for x, _, db in frames():
            for k in range(low, high + 1):
                paint(x, k, db - tilt * (k - low) - 28 * texture.random() ** 2)
    return work


def chunk(kind, data):
    body = kind + data
    return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))


def png(raw, frames, colors):
    samples = (frames - 1) * HOP
    meta = json.dumps([4, RATE, WINDOW, HOP, frames, BINS, samples, 8, 0, 0], separators=(",", ":"))
    return b"\x89PNG\r\n\x1a\n" + b"".join((
        chunk(b"IHDR", struct.pack(">IIBBBBB", frames, BINS, 8, 3, 0, 0, 0)),
        chunk(b"PLTE", colors),
        chunk(b"tEXt", b"spectrum\0" + meta.encode("ascii")),
        chunk(b"IDAT", zlib.compress(raw)),
        chunk(b"IEND", b""),
    ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("events", type=Path, help="JSON sound events")
    parser.add_argument("output_stem", type=Path, help="Output path without the format suffix or extension")
    args = parser.parse_args()

    try:
        with args.events.open("rb") as source:
            payload = source.read(65537)
        if len(payload) > 65536:
            raise ValueError("The event file must fit in 64 KiB")
        spec = json.loads(payload)
        if not isinstance(spec, dict) or set(spec) - {"frames", "events"}:
            raise ValueError("Expected an object with events and optional frames")
        frames = spec.get("frames", 1024)
        events = spec.get("events")
        if type(frames) is not int or not 320 <= frames <= 8192:
            raise ValueError("frames must be an integer between 320 and 8192")
        if not isinstance(events, list) or len(events) > 64:
            raise ValueError("events must be an array of at most 64 events")

        samples = (frames - 1) * HOP
        stride = frames + 1
        raw = bytearray(stride * BINS)
        work = MAX_WORK
        for i, event in enumerate(events):
            try:
                work = draw_event(raw, stride, samples / RATE, event, i, work)
            except ValueError as error:
                raise ValueError(f"Event {i + 1}: {error}") from error
        colors = palette()
        stem = args.output_stem
        tagged = stem.with_name(f"{stem.name}_SR{RATE}_N{WINDOW}_H{HOP}_F{frames}_L{samples}_B8_K{BINS}_R0.png")
        tagged.write_bytes(png(raw, frames, colors))
        print(tagged)
    except (OSError, ValueError, OverflowError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
