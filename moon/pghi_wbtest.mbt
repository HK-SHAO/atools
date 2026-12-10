///|
let wb_gamma : Double = 0.25645

///|
let wb_tol_hi : Double = 0.1

///|
let wb_tol_lo : Double = 1.0e-10

///|
fn ang_gap(a : Double, b : Double) -> Double {
  @math.atan2(@math.sin(a - b), @math.cos(a - b))
}

///|
fn wb_chirp(
  n : Int32,
  sr : Double,
  from : Double,
  to : Double,
) -> FixedArray[Double] {
  let x = FixedArray::make(n, 0.0)
  for i = 0; i < n; i = i + 1 {
    let t = i.to_double() / n.to_double()
    let phase = 2.0 *
      @math.PI *
      n.to_double() *
      (from * t + 0.5 * (to - from) * t * t) /
      sr
    x.unsafe_set(i, @math.sin(phase))
  }
  x
}

///|
fn wb_stft(
  x : FixedArray[Double],
  win : Int32,
  hop : Int32,
  frames : Int32,
) -> (FixedArray[Double], FixedArray[Double], Int32) raise {
  let bins = win / 2 + 1
  let s = slot_open(win)
  assert_true(s >= 0)
  let arena = slot_mem_of(s)
  let w = plan_hann_of(plan(win))
  let pad = FixedArray::make(x.length() + win, 0.0)
  for i = 0; i < x.length(); i = i + 1 {
    pad.unsafe_set(win / 2 + i, x.unsafe_get(i))
  }
  let mag = FixedArray::make(frames * bins, 0.0)
  let ph = FixedArray::make(frames * bins, 0.0)
  for f = 0; f < frames; f = f + 1 {
    for m = 0; m < win; m = m + 1 {
      arena.unsafe_set(m, pad.unsafe_get(f * hop + m) * w.unsafe_get(m))
      arena.unsafe_set(win + m, 0.0)
    }
    forward(s)
    for b = 0; b < bins; b = b + 1 {
      let re = arena.unsafe_get(b)
      let im = arena.unsafe_get(win + b)
      mag.unsafe_set(f * bins + b, (re * re + im * im).sqrt())
      ph.unsafe_set(f * bins + b, @math.atan2(im, re))
    }
  }
  slot_close(s)
  (mag, ph, bins)
}

///|
fn wb_run(
  mag : FixedArray[Double],
  frames : Int32,
  bins : Int32,
  win : Int32,
  hop : Int32,
) -> FixedArray[Double] {
  let n = frames * bins
  let arena = FixedArray::make(2 * n, 0.0)
  mag.blit_to(arena, len=n, src_offset=0, dst_offset=0)
  pghi_into({
    frames,
    bins,
    win,
    hop,
    gamma: wb_gamma,
    tol_hi: wb_tol_hi,
    tol_lo: wb_tol_lo,
    arena,
    off_mag: 0,
    off_phase: n,
    indexed: false,
    levels: [],
  })
  FixedArray::makei(n, i => arena.unsafe_get(n + i))
}

///|
fn circ_rms_deg(
  got : FixedArray[Double],
  truth : FixedArray[Double],
  weight : FixedArray[Double],
) -> Double {
  let n = got.length()
  let mut cr = 0.0
  let mut ci = 0.0
  for i = 0; i < n; i = i + 1 {
    let d = got.unsafe_get(i) - truth.unsafe_get(i)
    cr = cr + weight.unsafe_get(i) * @math.cos(d)
    ci = ci + weight.unsafe_get(i) * @math.sin(d)
  }
  let k = @math.atan2(ci, cr)
  let mut num = 0.0
  let mut den = 0.0
  for i = 0; i < n; i = i + 1 {
    let e = ang_gap(got.unsafe_get(i) - truth.unsafe_get(i), k)
    num = num + weight.unsafe_get(i) * e * e
    den = den + weight.unsafe_get(i)
  }
  (num / den).sqrt() * 180.0 / @math.PI
}

///|
test "white box: wrap lands in [−π, π] and agrees with atan2" {
  assert_eq(pghi_wrap(0.0), 0.0)
  assert_eq(pghi_wrap(@math.PI), -@math.PI)
  assert_eq(pghi_wrap(-@math.PI), -@math.PI)
  assert_true((pghi_wrap(0.5 * @math.PI) - 0.5 * @math.PI).abs() < 1.0e-15)
  let mut worst = 0.0
  for i = -400; i <= 400; i = i + 1 {
    let a = i.to_double() * 0.05 * @math.PI
    let v = pghi_wrap(a)
    assert_true(v >= -@math.PI && v <= @math.PI)
    let d = ang_gap(v, @math.atan2(@math.sin(a), @math.cos(a))).abs()
    if d > worst {
      worst = d
    }
  }
  assert_true(worst < 1.0e-9)
}

///|
test "white box: phase initialization stays within its output region" {
  let frames = 6
  let bins = 5
  let n = frames * bins
  let arena = FixedArray::make(2 * n + 2, -1.0)
  for i = 0; i < n; i = i + 1 {
    arena.unsafe_set(1 + i, 1.0 + i.to_double())
  }
  pghi_into({
    frames,
    bins,
    win: 256,
    hop: 64,
    gamma: wb_gamma,
    tol_hi: wb_tol_hi,
    tol_lo: wb_tol_lo,
    arena,
    off_mag: 1,
    off_phase: n + 1,
    indexed: false,
    levels: [],
  })
  assert_eq(arena.unsafe_get(0), -1.0)
  for i = 0; i < n; i = i + 1 {
    assert_eq(arena.unsafe_get(1 + i), 1.0 + i.to_double())
    assert_true(arena.unsafe_get(n + 1 + i).is_finite())
  }
  assert_eq(arena.unsafe_get(2 * n + 1), -1.0)
}

///|
test "white box: two runs over the same spectrum are bit-identical" {
  let win = 256
  let hop = 64
  let frames = 40
  let bins = win / 2 + 1
  let x = wb_chirp(4000, 8000.0, 300.0, 3000.0)
  let (mag, _, _) = wb_stft(x, win, hop, frames)
  for i = 0; i < 20 * bins; i = i + 1 {
    mag.unsafe_set(i, 0.0)
  }
  let a = wb_run(mag, frames, bins, win, hop)
  let b = wb_run(mag, frames, bins, win, hop)
  for i = 0; i < a.length(); i = i + 1 {
    assert_eq(a.unsafe_get(i), b.unsafe_get(i))
  }
}

///|
test "white box: indexed phase preserves ties and tolerance boundaries" {
  let frames = 31
  let bins = 37
  let win = 256
  let hop = 71
  let n = frames * bins
  let values : FixedArray[Double] = [
    0.0, 1.0, wb_tol_hi, wb_tol_lo, 1.1e-10, 0.00390625,
  ]
  let table = FixedArray::makei(256, level => {
    values.unsafe_get(level % values.length())
  })
  let levels = FixedArray::makei(n, i => {
    ((i * 149 + i / bins * 31) & 255).to_byte()
  })
  let raw = FixedArray::makei(n, i => {
    table.unsafe_get(levels.unsafe_get(i).to_int())
  })
  let expected = wb_run(raw, frames, bins, win, hop)
  let arena = FixedArray::make(256 + n, 0.0)
  table.blit_to(arena, len=256, src_offset=0, dst_offset=0)
  pghi_into({
    frames,
    bins,
    win,
    hop,
    gamma: wb_gamma,
    tol_hi: wb_tol_hi,
    tol_lo: wb_tol_lo,
    arena,
    off_mag: 0,
    off_phase: 256,
    indexed: true,
    levels,
  })
  for i = 0; i < n; i = i + 1 {
    assert_eq(arena.unsafe_get(256 + i), expected.unsafe_get(i))
  }
}

///|
test "white box: silent spectra stay silent and single frames center their phase" {
  let silent = wb_run(FixedArray::make(64 * 33, 0.0), 64, 33, 64, 16)
  for i = 0; i < silent.length(); i = i + 1 {
    assert_eq(silent.unsafe_get(i), 0.0)
  }
  let one = wb_run(FixedArray::make(33, 1.0), 1, 33, 64, 16)
  for i = 0; i < one.length(); i = i + 1 {
    assert_eq(one.unsafe_get(i), if i % 2 == 0 { 0.0 } else { @math.PI })
  }
}

///|
test "white box: an isolated loud bin keeps a zero phase, the rest gets the fill" {
  let frames = 5
  let bins = 5
  let n = frames * bins
  let peak = 2 * bins + 2
  let mag = FixedArray::make(n, 0.0)
  mag.unsafe_set(peak, 1.0)
  let out = wb_run(mag, frames, bins, 64, 16)
  assert_eq(out.unsafe_get(peak), 0.0)
  let mut distinct = false
  for i = 0; i < n; i = i + 1 {
    if i != peak {
      assert_true(
        out.unsafe_get(i) >= -@math.PI && out.unsafe_get(i) <= @math.PI,
      )
      if out.unsafe_get(i) != out.unsafe_get(0) {
        distinct = true
      }
    }
  }
  assert_true(distinct)
}

///|
test "white box: a chirp's phase comes back almost exactly" {
  let win = 512
  let hop = 128
  let frames = 126
  let bins = win / 2 + 1
  let x = wb_chirp(16000, 16000.0, 300.0, 4000.0)
  let (mag, ph, got_bins) = wb_stft(x, win, hop, frames)
  assert_eq(got_bins, bins)
  let got = wb_run(mag, frames, bins, win, hop)
  let weight = FixedArray::make(mag.length(), 0.0)
  for i = 0; i < mag.length(); i = i + 1 {
    weight.unsafe_set(i, mag.unsafe_get(i) * mag.unsafe_get(i))
  }
  assert_true(circ_rms_deg(got, ph, weight) < 25.0)
}
