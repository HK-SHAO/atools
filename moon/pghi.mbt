///|
let pghi_buckets : Int32 = 256

///|
let pg_free : Byte = b'\x00'

///|
let pg_waiting : Byte = b'\x01'

///|
let pg_ready : Byte = b'\x02'

///|
priv struct Pghi {
  frames : Int32
  bins : Int32
  win : Int32
  hop : Int32
  gamma : Double
  tol_hi : Double
  tol_lo : Double
  arena : FixedArray[Double]
  off_mag : Int32
  off_phase : Int32
  indexed : Bool
  levels : FixedArray[Byte]
}

///|
priv struct Pg {
  frames : Int32
  bins : Int32
  n : Int32
  top : Double
  tol_hi : Double
  tol_lo : Double
  c_f : Double
  c_t : Double
  off_mag : Int32
  off_phase : Int32
  arena : FixedArray[Double]
  indexed : Bool
  levels : FixedArray[Byte]
  indexed_log : FixedArray[Double]
  carrier : FixedArray[Double]
  fgrad : FixedArray[Float]
  tgrad : FixedArray[Float]
  state : FixedArray[Byte]
  mut h_idx : FixedArray[Int32]
  mut h_key : FixedArray[Double]
  mut h_size : Int32
}

///|
fn pghi_wrap(a : Double) -> Double {
  let two_pi = 2.0 * @math.PI
  let offset = a + @math.PI
  if offset >= 0.0 && offset < two_pi {
    return offset - @math.PI
  }
  let v = offset % two_pi
  (if v < 0.0 { v + two_pi } else { v }) - @math.PI
}

///|
fn pg_push(pg : Pg, value : Int32, key : Double) -> Unit {
  let c0 = pg.h_size
  if c0 == pg.h_idx.length() {
    let capacity = (2 * c0).min(pg.n)
    let idx = FixedArray::make(capacity, 0)
    let keys = FixedArray::make(capacity, 0.0)
    pg.h_idx.blit_to(idx, len=c0, src_offset=0, dst_offset=0)
    pg.h_key.blit_to(keys, len=c0, src_offset=0, dst_offset=0)
    pg.h_idx = idx
    pg.h_key = keys
  }
  let idx = pg.h_idx
  let keys = pg.h_key
  pg.h_size = c0 + 1
  let mut c = c0
  while c > 0 {
    let p = (c - 1) >> 1
    let parent_key = keys.unsafe_get(p)
    if parent_key >= key {
      break
    }
    idx.unsafe_set(c, idx.unsafe_get(p))
    keys.unsafe_set(c, parent_key)
    c = p
  }
  idx.unsafe_set(c, value)
  keys.unsafe_set(c, key)
}

///|
fn pg_pop(pg : Pg) -> Int32 {
  let idx = pg.h_idx
  let keys = pg.h_key
  let top = idx.unsafe_get(0)
  let last = pg.h_size - 1
  pg.h_size = last
  if last > 0 {
    let value = idx.unsafe_get(last)
    let key = keys.unsafe_get(last)
    let mut c = 0
    while true {
      let ch = 2 * c + 1
      if ch >= last {
        break
      }
      let mut best = ch
      let mut best_key = keys.unsafe_get(ch)
      if ch + 1 < last {
        let right_key = keys.unsafe_get(ch + 1)
        if right_key > best_key {
          best = ch + 1
          best_key = right_key
        }
      }
      if best_key <= key {
        break
      }
      idx.unsafe_set(c, idx.unsafe_get(best))
      keys.unsafe_set(c, best_key)
      c = best
    }
    idx.unsafe_set(c, value)
    keys.unsafe_set(c, key)
  }
  top
}

///|
fn pg_mag(pg : Pg, j : Int32) -> Double {
  let at = if pg.indexed { pg.levels.unsafe_get(j).to_int() } else { j }
  pg.arena.unsafe_get(pg.off_mag + at)
}

///|
fn pg_visit(pg : Pg, j : Int32, limit : Double) -> Double {
  let state = pg.state.unsafe_get(j)
  if state == pg_ready {
    return pg_mag(pg, j)
  }
  if state == pg_free {
    let m = pg_mag(pg, j)
    if !(m <= limit) {
      pg.state.unsafe_set(j, pg_waiting)
      pg_push(pg, j, m)
    }
  }
  -1.0
}

///|
fn pg_ln(pg : Pg, i : Int32) -> Double {
  pg.indexed_log.unsafe_get(pg.levels.unsafe_get(i).to_int())
}

///|
fn pg_step(pg : Pg, i : Int32, bin : Int32, best : Int32) -> Double {
  let frequency = (best - i).abs() == 1
  if !pg.indexed {
    let grad = if frequency { pg.fgrad } else { pg.tgrad }
    return 0.5 *
      (grad.unsafe_get(i).to_double() + grad.unsafe_get(best).to_double())
  }
  if frequency {
    let before = if i >= pg.bins { -pg.bins } else { 0 }
    let after = if i < pg.n - pg.bins { pg.bins } else { 0 }
    let scale = if before != 0 && after != 0 { -0.5 * pg.c_f } else { -pg.c_f }
    let from = Float::from_double(
      scale * (pg_ln(pg, best + after) - pg_ln(pg, best + before)) - @math.PI,
    )
    let to = Float::from_double(
      scale * (pg_ln(pg, i + after) - pg_ln(pg, i + before)) - @math.PI,
    )
    0.5 * (from.to_double() + to.to_double())
  } else {
    let before = if bin > 0 { -1 } else { 0 }
    let after = if bin < pg.bins - 1 { 1 } else { 0 }
    let scale = if before != 0 && after != 0 { 0.5 * pg.c_t } else { pg.c_t }
    let carrier = pg.carrier.unsafe_get(bin)
    let from = Float::from_double(
      scale * (pg_ln(pg, best + after) - pg_ln(pg, best + before)) + carrier,
    )
    let to = Float::from_double(
      scale * (pg_ln(pg, i + after) - pg_ln(pg, i + before)) + carrier,
    )
    0.5 * (from.to_double() + to.to_double())
  }
}

///|
fn pg_drain(pg : Pg, limit : Double) -> Unit {
  let bins = pg.bins
  let frames = pg.frames
  while pg.h_size > 0 {
    let i = pg_pop(pg)
    let f = i / bins
    let b = i - f * bins
    let mut best = -1
    let mut best_mag = -1.0
    if b > 0 {
      let m = pg_visit(pg, i - 1, limit)
      if m > best_mag {
        best = i - 1
        best_mag = m
      }
    }
    if b < bins - 1 {
      let m = pg_visit(pg, i + 1, limit)
      if m > best_mag {
        best = i + 1
        best_mag = m
      }
    }
    if f > 0 {
      let m = pg_visit(pg, i - bins, limit)
      if m > best_mag {
        best = i - bins
        best_mag = m
      }
    }
    if f < frames - 1 {
      let m = pg_visit(pg, i + bins, limit)
      if m > best_mag {
        best = i + bins
      }
    }
    let value = if best < 0 {
      0.0
    } else {
      let step = pg_step(pg, i, b, best)
      let phase = pg.arena.unsafe_get(pg.off_phase + best)
      pghi_wrap(if best < i { phase + step } else { phase - step })
    }
    pg.arena.unsafe_set(pg.off_phase + i, value)
    pg.state.unsafe_set(i, pg_ready)
  }
}

///|
fn pg_log_row(
  pg : Pg,
  row : FixedArray[Double],
  frame : Int32,
  floor : Double,
  log_floor : Double,
) -> Unit {
  let at = pg.off_mag + frame * pg.bins
  let mut last = floor
  let mut log = log_floor
  for b = 0; b < pg.bins; b = b + 1 {
    let magnitude = pg.arena.unsafe_get(at + b).max(floor)
    if magnitude != last {
      last = magnitude
      log = @math.ln(magnitude)
    }
    row.unsafe_set(b, log)
  }
}

///|
fn pg_bucket(pg : Pg, value : Double) -> Int32 {
  if value >= pg.top {
    pghi_buckets - 1
  } else if value > 0.0 {
    (value / pg.top * pghi_buckets.to_double()).to_int().min(pghi_buckets - 1)
  } else {
    0
  }
}

///|
fn pg_gradients(pg : Pg) -> Unit {
  let bins = pg.bins
  let frames = pg.frames
  let floor = pg.top * 1.0e-12
  let log_floor = @math.ln(floor)
  let mut previous = FixedArray::make(bins, 0.0)
  let mut current = FixedArray::make(bins, 0.0)
  let mut next = FixedArray::make(bins, 0.0)
  pg_log_row(pg, current, 0, floor, log_floor)
  pg_log_row(pg, next, 1, floor, log_floor)
  let last = bins - 1
  for f = 0; f < frames; f = f + 1 {
    let base = f * bins
    let up = if f == 0 { current } else { previous }
    let down = if f == frames - 1 { current } else { next }
    let fg_scale = if f > 0 && f < frames - 1 { -0.5 * pg.c_f } else { -pg.c_f }
    for b = 0; b < bins; b = b + 1 {
      let fg = fg_scale * (down.unsafe_get(b) - up.unsafe_get(b)) - @math.PI
      pg.fgrad.unsafe_set(base + b, Float::from_double(fg))
    }
    let tg = pg.c_t * (current.unsafe_get(1) - current.unsafe_get(0))
    pg.tgrad.unsafe_set(base, Float::from_double(tg + pg.carrier.unsafe_get(0)))
    let tg_scale = 0.5 * pg.c_t
    for b = 1; b < last; b = b + 1 {
      let tg = tg_scale *
        (current.unsafe_get(b + 1) - current.unsafe_get(b - 1))
      pg.tgrad.unsafe_set(
        base + b,
        Float::from_double(tg + pg.carrier.unsafe_get(b)),
      )
    }
    let tg = pg.c_t * (current.unsafe_get(last) - current.unsafe_get(last - 1))
    pg.tgrad.unsafe_set(
      base + last,
      Float::from_double(tg + pg.carrier.unsafe_get(last)),
    )
    let spare = previous
    previous = current
    current = next
    next = spare
    if f + 2 < frames {
      pg_log_row(pg, next, f + 2, floor, log_floor)
    }
  }
}

///|
fn pg_positions(positions : FixedArray[Int32]) -> (FixedArray[Int32], Int32) {
  let ends = FixedArray::make(pghi_buckets, 0)
  let mut start = 0
  let mut b = pghi_buckets - 1
  while b >= 0 {
    let count = positions.unsafe_get(b)
    positions.unsafe_set(b, start)
    start = start + count
    ends.unsafe_set(b, start)
    b = b - 1
  }
  (ends, start)
}

///|
fn pg_order(
  pg : Pg,
  counts : FixedArray[Int32],
) -> (FixedArray[Int32], FixedArray[Int32]) {
  let positions = FixedArray::make(pghi_buckets, 0)
  if pg.indexed {
    let limit = pg.top * pg.tol_hi.min(pg.tol_lo)
    let buckets = FixedArray::makei(256, level => {
      let value = pg.arena.unsafe_get(pg.off_mag + level)
      if value <= limit {
        -1
      } else {
        let k = pg_bucket(pg, value)
        positions.unsafe_set(
          k,
          positions.unsafe_get(k) + counts.unsafe_get(level),
        )
        k
      }
    })
    let (ends, count) = pg_positions(positions)
    let order = FixedArray::make(count, 0)
    for i = 0; i < pg.n; i = i + 1 {
      let k = buckets.unsafe_get(pg.levels.unsafe_get(i).to_int())
      if k >= 0 {
        let p = positions.unsafe_get(k)
        order.unsafe_set(p, i)
        positions.unsafe_set(k, p + 1)
      }
    }
    return (order, ends)
  }
  for i = 0; i < pg.n; i = i + 1 {
    let k = pg_bucket(pg, pg_mag(pg, i))
    pg.state.unsafe_set(i, k.to_byte())
    positions.unsafe_set(k, positions.unsafe_get(k) + 1)
  }
  let (ends, count) = pg_positions(positions)
  let order = FixedArray::make(count, 0)
  for i = 0; i < pg.n; i = i + 1 {
    let k = pg.state.unsafe_get(i).to_int()
    pg.state.unsafe_set(i, pg_free)
    let p = positions.unsafe_get(k)
    order.unsafe_set(p, i)
    positions.unsafe_set(k, p + 1)
  }
  (order, ends)
}

///|
fn pg_propagate(
  pg : Pg,
  order : FixedArray[Int32],
  ends : FixedArray[Int32],
) -> Unit {
  for limit in [pg.top * pg.tol_hi, pg.top * pg.tol_lo] {
    let end = ends.unsafe_get(pg_bucket(pg, limit))
    for k = 0; k < end; k = k + 1 {
      let i = order.unsafe_get(k)
      if pg.state.unsafe_get(i) != pg_free {
        continue
      }
      let m = pg_mag(pg, i)
      if m <= limit {
        continue
      }
      pg.state.unsafe_set(i, pg_waiting)
      pg_push(pg, i, m)
      pg_drain(pg, limit)
    }
  }
}

///|
fn pghi_into(job : Pghi) -> Unit {
  let n = job.frames * job.bins
  let phase = job.off_phase
  if job.frames == 1 {
    for i = 0; i < n; i = i + 1 {
      job.arena.unsafe_set(phase + i, if i % 2 == 0 { 0.0 } else { @math.PI })
    }
    return
  }
  let mut top = 0.0
  let counts = if job.indexed {
    let counts = FixedArray::make(256, 0)
    for i = 0; i < n; i = i + 1 {
      let level = job.levels.unsafe_get(i).to_int()
      counts.unsafe_set(level, counts.unsafe_get(level) + 1)
    }
    for level = 0; level < 256; level = level + 1 {
      if counts.unsafe_get(level) != 0 {
        top = top.max(job.arena.unsafe_get(job.off_mag + level))
      }
    }
    counts
  } else {
    for i = 0; i < n; i = i + 1 {
      top = top.max(job.arena.unsafe_get(job.off_mag + i))
    }
    []
  }
  if top <= 0.0 || !top.is_finite() {
    for i = 0; i < n; i = i + 1 {
      job.arena.unsafe_set(phase + i, 0.0)
    }
    return
  }
  let twice_pi_hop = 2.0 * @math.PI * job.hop.to_double()
  let carrier = FixedArray::makei(job.bins, b => {
    twice_pi_hop * b.to_double() / job.win.to_double()
  })
  let floor = top * 1.0e-12
  let indexed_log = if job.indexed {
    FixedArray::makei(256, level => {
      @math.ln(job.arena.unsafe_get(job.off_mag + level).max(floor))
    })
  } else {
    []
  }
  let zero_f : Float = 0.0
  let pg : Pg = {
    frames: job.frames,
    bins: job.bins,
    n,
    top,
    tol_hi: job.tol_hi,
    tol_lo: job.tol_lo,
    c_f: job.gamma *
    (job.win * job.win).to_double() /
    (job.hop * job.win).to_double(),
    c_t: (job.hop * job.win).to_double() /
    (job.gamma * (job.win * job.win).to_double()),
    off_mag: job.off_mag,
    off_phase: phase,
    arena: job.arena,
    indexed: job.indexed,
    levels: job.levels,
    indexed_log,
    carrier,
    fgrad: if job.indexed {
      []
    } else {
      FixedArray::make(n, zero_f)
    },
    tgrad: if job.indexed {
      []
    } else {
      FixedArray::make(n, zero_f)
    },
    state: FixedArray::make(n, pg_free),
    h_idx: FixedArray::make(n.min(pghi_buckets), 0),
    h_key: FixedArray::make(n.min(pghi_buckets), 0.0),
    h_size: 0,
  }
  if !job.indexed {
    pg_gradients(pg)
  }
  let (order, ends) = pg_order(pg, counts)
  pg_propagate(pg, order, ends)
  let two_pi = 2.0 * @math.PI
  let mut seed : UInt32 = 0x9e3779b9
  for i = 0; i < n; i = i + 1 {
    if pg.state.unsafe_get(i) != pg_ready {
      seed = seed ^ (seed << 13)
      seed = seed ^ (seed >> 17)
      seed = seed ^ (seed << 5)
      job.arena.unsafe_set(
        phase + i,
        seed.to_double() / 4294967295.0 * two_pi - @math.PI,
      )
    }
  }
}
