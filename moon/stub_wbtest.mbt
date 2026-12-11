///|
fn open_stub(w : Int32, sr : Int32, win : Int32, exact : Bool) -> Int32 raise {
  let h = job_open(0, stub_luma_bytes(w))
  assert_true(h >= 1)
  assert_eq(stub_luma(h, w, sr, win, if exact { 1 } else { 0 }), 1)
  h
}

///|
fn profile(buf : FixedArray[Byte]) -> FixedArray[Double] {
  FixedArray::makei(buf.length(), x => buf.unsafe_get(x).to_double())
}

///|
fn decode(prof : FixedArray[Double]) -> Int32 raise {
  let n = prof.length()
  let h = job_open(stub_decode_words(n), 0)
  assert_true(h >= 1)
  let mem = job_d(h)
  for i = 0; i < n; i = i + 1 {
    mem.unsafe_set(i, prof.unsafe_get(i))
  }
  let packed = stub_decode(h, n)
  job_close(h)
  packed
}

///|
fn pk_width(p : Int32) -> Int32 {
  p & 0xffff
}

///|
fn pk_sr(p : Int32) -> Int32 {
  stub_sr.unsafe_get((p >> 16) & 0xf)
}

///|
fn pk_win(p : Int32) -> Int32 {
  stub_wins.unsafe_get((p >> 20) & 7)
}

///|
fn pk_exact(p : Int32) -> Bool {
  ((p >> 23) & 1) == 1
}

///|
fn resample_profile(
  buf : FixedArray[Byte],
  s : Double,
  noise : Double,
) -> FixedArray[Double] {
  let w = buf.length()
  let n = (w.to_double() * s).round().to_int()
  let out = FixedArray::make(n, 0.0)
  for x = 0; x < n; x = x + 1 {
    let x0 = x.to_double() / s
    let x1 = (x + 1).to_double() / s
    let lo = x0.to_int()
    let mut hi = lo + 1
    let c1 = x1.ceil().to_int()
    if c1 > hi {
      hi = c1
    }
    let mut sum = 0.0
    let mut cnt = 0
    let mut xi = lo
    while xi < hi {
      if xi < w {
        sum = sum + buf.unsafe_get(xi).to_double()
        cnt = cnt + 1
      }
      xi = xi + 1
    }
    let mid = if cnt > 0 { sum / cnt.to_double() } else { 0.0 }
    out.unsafe_set(x, mid + @math.sin(x.to_double() * 12.9898) * noise)
  }
  out
}

///|
test "white box: still decodes at 0.5x / 0.75x / 0.9x scale with jitter" {
  let w = 600
  let jh = open_stub(w, 48000, 1024, false)
  for s in [0.5, 0.75, 0.9] {
    let p = decode(resample_profile(job_b(jh), s, 6.0))
    assert_true(p != 0)
    assert_eq(pk_width(p), w)
    assert_eq(pk_sr(p), 48000)
    assert_eq(pk_win(p), 1024)
    assert_true(!pk_exact(p))
  }
  job_close(jh)
}

///|
test "a narrow luma profile decodes and a flat profile has no packet" {
  let w = 160
  let jh = open_stub(w, 8000, 256, false)
  let p = decode(profile(job_b(jh)))
  assert_true(p != 0)
  assert_eq(pk_width(p), w)
  assert_eq(pk_sr(p), 8000)
  assert_eq(pk_win(p), 256)
  let flat = FixedArray::make(w, 111.2)
  assert_eq(decode(flat), 0)
  job_close(jh)
}

///|
fn flip_bit(buf : FixedArray[Byte], bit : Int32) -> Unit {
  for x = 4 + bit * 4; x < 8 + bit * 4; x = x + 1 {
    let cur = buf.unsafe_get(x).to_int()
    let flip = if cur == stub_light { stub_dark } else { stub_light }
    buf.unsafe_set(x, flip.to_byte())
  }
}

///|
test "white box: CRC rejects a bad bit stream, and one of two redundant copies is caught by the other" {
  let one = 200
  let jh = open_stub(one, 44100, 512, true)
  assert_true(decode(profile(job_b(jh))) != 0)
  flip_bit(job_b(jh), 8)
  assert_eq(decode(profile(job_b(jh))), 0)
  job_close(jh)
  let two = 400
  let j2 = open_stub(two, 44100, 512, true)
  flip_bit(job_b(j2), 8)
  let p = decode(profile(job_b(j2)))
  assert_true(p != 0)
  assert_eq(pk_width(p), two)
  assert_eq(pk_sr(p), 44100)
  job_close(j2)
}

///|
test "white box: all three width prefixes round-trip (including the two-window wide image)" {
  for w in [255, 4095, 65535] {
    let jh = open_stub(w, 96000, 2048, true)
    let p = decode(profile(job_b(jh)))
    assert_true(p != 0)
    assert_eq(pk_width(p), w)
    assert_eq(pk_sr(p), 96000)
    assert_eq(pk_win(p), 2048)
    assert_true(pk_exact(p))
    job_close(jh)
  }
}

///|
test "inset packet recovers a single frame and a 4096-sample window from either side" {
  let width = 320
  let h = job_open(0, width)
  assert_true(h > 0)
  assert_eq(stub_inset_luma(h, width, 1, 48000, 4096), 1)
  let bytes = job_b(h)
  for start in [0, width / 2] {
    let profile = FixedArray::make(width / 2, 0.0)
    for x = 0; x < width / 2; x = x + 1 {
      profile.unsafe_set(x, bytes.unsafe_get(start + x).to_double())
    }
    let packed = decode(profile)
    assert_eq(pk_width(packed), 1)
    assert_eq(pk_sr(packed), 48000)
    assert_eq(pk_win(packed), 4096)
    assert_false(pk_exact(packed))
    assert_eq(packed >> 24, 1)
  }
  job_close(h)
}

///|
test "white box: parameters that do not fit write no receipt (not a broken one)" {
  let bad : FixedArray[(Int32, Int32, Int32)] = [
    (400, 12345, 512),
    (400, 44100, 300),
    (1, 44100, 512),
  ]
  for (w, sr, win) in bad {
    let h = job_open(0, stub_luma_bytes(w))
    assert_true(h >= 1)
    assert_eq(stub_luma(h, w, sr, win, 0), 0)
    job_close(h)
  }
}

///|
test "white box: an image too narrow does not reserve a receipt position" {
  assert_true(stub_fits(100) == 1)
  assert_true(stub_fits(160) == 1)
  assert_true(stub_fits(42) == 0)
  assert_true(stub_fits(stub_min_decode) == 1)
  assert_true(stub_fits(stub_min_decode - 1) == 0)
  assert_true(stub_fits(30) == 0)
}

///|
test "white box: when stub_fits says it fits, that width really decodes" {
  let mut w = 1
  let mut first_bad = 0
  let mut fits_n = 0
  let mut ok_n = 0
  while w <= 512 {
    let fits = stub_fits(w) == 1
    let jh = job_open(0, stub_luma_bytes(w))
    assert_true(jh >= 1)
    let mut ok = false
    if stub_luma(jh, w, 44100, 512, 1) == 1 {
      ok = decode(profile(job_b(jh))) != 0
    }
    job_close(jh)
    if fits {
      fits_n = fits_n + 1
    }
    if ok {
      ok_n = ok_n + 1
    }
    if fits != ok && first_bad == 0 {
      first_bad = w
    }
    w = w + 1
  }
  assert_true(fits_n > 0 && fits_n < 512)
  assert_eq(first_bad, 0)
  assert_eq(fits_n, ok_n)
}
