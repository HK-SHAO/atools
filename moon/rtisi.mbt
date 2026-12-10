///|
using @math {cos, log2, round, sin}

///|
let rtisi_budget : Double = 5.0e7

///|
let rtisi_band_flag : Int32 = 1

///|
let rtisi_indexed_flag : Int32 = 2

///|
let rtisi_separate_band_flag : Int32 = 4

///|
let rtisi_cues_flag : Int32 = 8

///|
let rtisi_cue_bytes : Int32 = 6

///|
priv struct RtJob {
  frames : Int32
  bins : Int32
  size : Int32
  hop : Int32
  samples : Int32
  k : Int32
  iters : Int32
  padded : Int32
  span : Int32
  slot_id : Int32
  has_warm : Bool
  indexed : Bool
  band_levels : Int32
  cue_offset : Int32
  cue_sines : FixedArray[Double]
  arena : FixedArray[Double]
  slot : FixedArray[Double]
  hann : FixedArray[Double]
  levels : FixedArray[Byte]
  off_warm : Int32
  off_out : Int32
  off_local : Int32
  off_re : Int32
  off_im : Int32
  off_band : Int32
  mut finished : Bool
}

///|
let rt_jobs : FixedArray[RtJob?] = FixedArray::make(max_jobs, None)

///|
fn rt_at(h : Int32) -> RtJob? {
  let j = job_seg(h)
  if j < 0 {
    None
  } else {
    rt_jobs.unsafe_get(j)
  }
}

///|
/// Opens an RTISI-LA job, adapting its workload to the supplied budget.
#export_name("dsp_rtisi_open")
pub fn rtisi_open(
  frames : Int32,
  bins : Int32,
  win : Int32,
  hop : Int32,
  samples : Int32,
  iters : Int32,
  has_warm : Int32,
  flags : Int32,
  budget : Double,
) -> Int32 {
  let a = hop
  if frames < 1 ||
    bins < 2 ||
    bins > win / 2 + 1 ||
    win < min_win ||
    win > max_win ||
    a < 1 ||
    a > win ||
    samples < 0 ||
    samples > max_job_words - win ||
    frames > max_job_words / bins {
    return 0
  }
  let plan_id = plan(win)
  if plan_id < 0 {
    return 0
  }
  let r = round(win.to_double() / a.to_double()).to_int()
  let mut k = (frames - 1).min(r.max(1) - 1).max(0)
  let requested = iters.max(1)
  let b = if budget > 0.0 && budget.is_finite() { budget } else { rtisi_budget }
  let unit = frames.to_double() * win.to_double() * log2(win.to_double())
  while k > 1 && unit * (k + 1).to_double() * requested.to_double() > b {
    k = k - 1
  }
  let cost = unit * (k + 1).to_double()
  let it = if cost * requested.to_double() > b {
    (b / cost).to_int().max(1)
  } else {
    requested
  }

  let fb = frames * bins
  let indexed = (flags & rtisi_indexed_flag) != 0
  let band = (flags & rtisi_band_flag) != 0
  let separate_band = indexed && band && (flags & rtisi_separate_band_flag) != 0
  let band_levels = if separate_band { fb } else if band { 0 } else { -1 }
  let level_bytes = if separate_band {
    2 * fb
  } else if indexed || band {
    fb
  } else {
    0
  }
  let has_cues = (flags & rtisi_cues_flag) != 0
  let bytes = if has_cues {
    level_bytes + frames * rtisi_cue_bytes
  } else {
    level_bytes
  }
  let padded = samples + win
  let span = k * a + win
  let state = (k + 1) * bins
  let off_warm = if indexed { 256 } else { fb }
  let off_out = off_warm + (if has_warm != 0 { fb } else { 0 })
  let off_local = off_out + padded
  let off_re = off_local + span
  let off_im = off_re + state
  let off_band = off_im + state
  let words = off_band + (if band { 512 } else { 0 })

  let h = job_open(words, bytes)
  if h == 0 {
    return 0
  }
  let slot_id = slot_open(win)
  if slot_id < 0 {
    job_close(h)
    return 0
  }
  let job : RtJob = {
    frames,
    bins,
    size: win,
    hop: a,
    samples,
    k,
    iters: it,
    padded,
    span,
    slot_id,
    has_warm: has_warm != 0,
    indexed,
    band_levels,
    cue_offset: if has_cues {
      level_bytes
    } else {
      -1
    },
    cue_sines: if has_cues {
      FixedArray::makei(256, angle => {
        sin(angle.to_double() * (@math.PI / 128.0))
      })
    } else {
      []
    },
    arena: job_d(h),
    slot: slot_mem_of(slot_id),
    hann: plan_hann_of(plan_id),
    levels: job_b(h),
    off_warm,
    off_out,
    off_local,
    off_re,
    off_im,
    off_band,
    finished: false,
  }
  rt_jobs.unsafe_set(h - 1, Some(job))
  h
}

///|
/// Returns a double-buffer offset of an open RTISI-LA job.
#export_name("dsp_rtisi_off")
pub fn rtisi_off(h : Int32, which : Int32) -> Int32 {
  match rt_at(h) {
    None => -1
    Some(job) =>
      match which {
        0 => 0
        1 => if job.has_warm { job.off_warm } else { -1 }
        2 => job.off_out + job.size / 2
        4 => if job.band_levels >= 0 { job.off_band } else { -1 }
        _ => -1
      }
  }
}

///|
/// Returns a byte-buffer offset for band levels, magnitude levels, or phase cues.
#export_name("dsp_rtisi_levels")
pub fn rtisi_levels(h : Int32, which : Int32) -> Int32 {
  match rt_at(h) {
    None => -1
    Some(job) =>
      match which {
        0 => job.band_levels
        1 => if job.indexed { 0 } else { -1 }
        2 => job.cue_offset
        _ => -1
      }
  }
}

///|
/// Builds the phase seed directly in the RTISI-LA job's magnitude and phase workspace.
#export_name("dsp_rtisi_seed")
pub fn rtisi_seed(
  h : Int32,
  gamma : Double,
  tol_hi : Double,
  tol_lo : Double,
) -> Int32 {
  match rt_at(h) {
    Some(job) if job.has_warm &&
      !job.finished &&
      gamma > 0.0 &&
      gamma.is_finite() => {
      pghi_into({
        frames: job.frames.min((job.padded - 1) / job.hop + 1),
        bins: job.bins,
        win: job.size,
        hop: job.hop,
        gamma,
        tol_hi,
        tol_lo,
        arena: job.arena,
        off_mag: 0,
        off_phase: job.off_warm,
        indexed: job.indexed,
        levels: job.levels,
      })
      1
    }
    _ => 0
  }
}

///|
/// Releases an RTISI-LA job, its FFT slot, and its arena.
#export_name("dsp_rtisi_close")
pub fn rtisi_close(h : Int32) -> Unit {
  let j = job_seg(h)
  if j < 0 {
    return
  }
  match rt_jobs.unsafe_get(j) {
    None => ()
    Some(job) => {
      slot_close(job.slot_id)
      rt_jobs.unsafe_set(j, None)
      job_close(h)
    }
  }
}

///|
fn rt_fit(job : RtJob, d : Double, i : Int32) -> Double {
  if job.band_levels >= 0 {
    let lv = job.levels.unsafe_get(job.band_levels + i).to_int()
    let lo = job.arena.unsafe_get(job.off_band + lv)
    let hi = job.arena.unsafe_get(job.off_band + 256 + lv)
    d.clamp(min=lo, max=hi)
  } else {
    let magnitude = if job.indexed {
      job.levels.unsafe_get(i).to_int()
    } else {
      i
    }
    job.arena.unsafe_get(magnitude)
  }
}

///|
fn rt_load(job : RtJob, at : Int32) -> Unit {
  let avail = job.span.min(job.padded - at)
  job.arena.blit_to(
    job.arena,
    len=avail,
    src_offset=job.off_out + at,
    dst_offset=job.off_local,
  )
  for n = avail; n < job.span; n = n + 1 {
    job.arena.unsafe_set(job.off_local + n, 0.0)
  }
}

///|
fn rt_row(job : RtJob, head : Int32, frame : Int32) -> Int32 {
  let row = head + frame
  let count = job.k + 1
  (if row < count { row } else { row - count }) * job.bins
}

///|
fn rt_cue_record(job : RtJob, at : Int32) -> Int32 {
  job.levels.unsafe_get(at).to_int() |
  (job.levels.unsafe_get(at + 1).to_int() << 8)
}

///|
fn rt_cue_bin(job : RtJob, record : Int32) -> Int32 {
  let code = record & 0x0fff
  if code > job.bins {
    -1
  } else {
    code - 1
  }
}

///|
fn rt_cue_magnitude(job : RtJob, cell : Int32) -> Double {
  let index = if job.indexed {
    job.levels.unsafe_get(cell).to_int()
  } else {
    cell
  }
  job.arena.unsafe_get(index)
}

///|
fn rt_apply_cue(
  job : RtJob,
  row : Int32,
  frame : Int32,
  bin : Int32,
  other : Int32,
  angle : Int32,
  neighbors : Int32,
) -> Unit {
  let arena = job.arena
  let re = job.off_re + row
  let im = job.off_im + row
  let r = arena.unsafe_get(re + bin)
  let i = arena.unsafe_get(im + bin)
  let amplitude = (r * r + i * i).sqrt()
  if amplitude <= 0.0 {
    return
  }
  let u = job.cue_sines.unsafe_get((angle + 64) & 255)
  let v = job.cue_sines.unsafe_get(angle)
  arena.unsafe_set(re + bin, amplitude * u)
  arena.unsafe_set(im + bin, amplitude * v)
  if neighbors == 0 {
    return
  }

  let base = frame * job.bins
  let minimum = rt_cue_magnitude(job, base + bin) * 0.18
  for d = -1; d <= 1; d = d + 2 {
    let flag = if d < 0 { 0x1000 } else { 0x2000 }
    if (neighbors & flag) == 0 {
      continue
    }
    let b = bin + d
    if b <= 0 || b >= job.bins - 1 || (other >= 0 && (b - other).abs() <= 1) {
      continue
    }
    if (job.indexed && job.levels.unsafe_get(base + b).to_int() == 0) ||
      rt_cue_magnitude(job, base + b) < minimum {
      continue
    }
    let x = arena.unsafe_get(re + b)
    let y = arena.unsafe_get(im + b)
    let m = (x * x + y * y).sqrt()
    let xr = 0.45 * x - 0.55 * m * u
    let yi = 0.45 * y - 0.55 * m * v
    let norm = (xr * xr + yi * yi).sqrt()
    if norm > 0.0 {
      let scale = m / norm
      arena.unsafe_set(re + b, xr * scale)
      arena.unsafe_set(im + b, yi * scale)
    }
  }
}

///|
fn rt_apply_cues(job : RtJob, row : Int32, frame : Int32) -> Unit {
  if job.cue_offset < 0 {
    return
  }
  let at = job.cue_offset + frame * rtisi_cue_bytes
  let first = rt_cue_record(job, at)
  let second = rt_cue_record(job, at + 3)
  let left = rt_cue_bin(job, first)
  let right = rt_cue_bin(job, second)
  if left >= 0 {
    rt_apply_cue(
      job,
      row,
      frame,
      left,
      right,
      job.levels.unsafe_get(at + 2).to_int(),
      first & 0x3000,
    )
  }
  if right >= 0 && right != left {
    rt_apply_cue(
      job,
      row,
      frame,
      right,
      left,
      job.levels.unsafe_get(at + 5).to_int(),
      second & 0x3000,
    )
  }
}

///|
fn rt_start(job : RtJob, row : Int32, f : Int32) -> Unit {
  let bins = job.bins
  let base = f * bins
  let arena = job.arena
  let re = job.off_re + row
  let im = job.off_im + row
  if job.has_warm {
    let warm = job.off_warm + base
    for b = 0; b < bins; b = b + 1 {
      let g = rt_fit(job, 0.0, base + b)
      let p = arena.unsafe_get(warm + b)
      arena.unsafe_set(re + b, g * cos(p))
      arena.unsafe_set(im + b, g * sin(p))
    }
  } else {
    for b = 0; b < bins; b = b + 1 {
      let g = rt_fit(job, 0.0, base + b)
      arena.unsafe_set(re + b, g)
      arena.unsafe_set(im + b, g * 0.0)
    }
  }
  rt_apply_cues(job, row, f)
}

///|
fn rt_fill(job : RtJob, row : Int32, rr : Int32, ii : Int32) -> Unit {
  let arena = job.arena
  let slot = job.slot
  let bins = job.bins
  arena.blit_to(slot, len=bins, src_offset=job.off_re + row, dst_offset=rr)
  arena.blit_to(slot, len=bins, src_offset=job.off_im + row, dst_offset=ii)
}

///|
fn rt_lay(job : RtJob, head : Int32, k0 : Int32, k1 : Int32) -> Unit {
  let size = job.size
  rt_fill(job, rt_row(job, head, k0), pair_off(0, size), pair_off(1, size))
  if k1 >= 0 {
    rt_fill(job, rt_row(job, head, k1), pair_off(2, size), pair_off(3, size))
  }
  pair_inverse(job.slot_id, single=k1 < 0, bins=job.bins)
  let arena = job.arena
  let slot = job.slot
  let hann = job.hann
  let x1 = pair_off(4, size)
  let from0 = job.off_local + k0 * job.hop
  for n = 0; n < size; n = n + 1 {
    let i = from0 + n
    arena.unsafe_set(
      i,
      arena.unsafe_get(i) + slot.unsafe_get(x1 + n) * hann.unsafe_get(n),
    )
  }
  if k1 >= 0 {
    let x2 = pair_off(5, size)
    let from1 = job.off_local + k1 * job.hop
    for n = 0; n < size; n = n + 1 {
      let i = from1 + n
      arena.unsafe_set(
        i,
        arena.unsafe_get(i) + slot.unsafe_get(x2 + n) * hann.unsafe_get(n),
      )
    }
  }
}

///|
fn rt_unpack(job : RtJob, row : Int32, f : Int32, side : Int32) -> Unit {
  let size = job.size
  let bins = job.bins
  let rr = pair_off(side * 2, size)
  let ii = pair_off(side * 2 + 1, size)
  let base = f * bins
  let arena = job.arena
  let slot = job.slot
  let re = job.off_re + row
  let im = job.off_im + row
  for b = 0; b < bins; b = b + 1 {
    let r = slot.unsafe_get(rr + b)
    let i = slot.unsafe_get(ii + b)
    let d = (r * r + i * i).sqrt()
    let g = rt_fit(job, d, base + b)
    let (u, v) = if d > 0.0 { (r / d, i / d) } else { (1.0, 0.0) }
    arena.unsafe_set(re + b, g * u)
    arena.unsafe_set(im + b, g * v)
  }
  rt_apply_cues(job, row, f)
}

///|
fn rt_read(
  job : RtJob,
  m : Int32,
  head : Int32,
  k0 : Int32,
  k1 : Int32,
  project_second~ : Bool = true,
) -> Unit {
  let size = job.size
  let x1 = pair_off(4, size)
  let x2 = pair_off(5, size)
  let arena = job.arena
  let slot = job.slot
  let hann = job.hann
  let from0 = job.off_local + k0 * job.hop
  if k1 >= 0 {
    let from1 = job.off_local + k1 * job.hop
    for n = 0; n < size; n = n + 1 {
      let w = hann.unsafe_get(n)
      slot.unsafe_set(x1 + n, arena.unsafe_get(from0 + n) * w)
      slot.unsafe_set(x2 + n, arena.unsafe_get(from1 + n) * w)
    }
  } else {
    for n = 0; n < size; n = n + 1 {
      slot.unsafe_set(x1 + n, arena.unsafe_get(from0 + n) * hann.unsafe_get(n))
      slot.unsafe_set(x2 + n, 0.0)
    }
  }
  pair_forward(job.slot_id, single=k1 < 0 || !project_second, bins=job.bins)
  rt_unpack(job, rt_row(job, head, k0), m + k0, 0)
  if k1 >= 0 && project_second {
    rt_unpack(job, rt_row(job, head, k1), m + k1, 1)
  }
}

///|
fn rt_second(kk : Int32, act : Int32) -> Int32 {
  if kk + 1 < act {
    kk + 1
  } else {
    -1
  }
}

///|
/// Reconstructs a bounded range of frames for an open RTISI-LA job.
#export_name("dsp_rtisi_run")
pub fn rtisi_run(h : Int32, from : Int32, to : Int32) -> Int32 {
  match rt_at(h) {
    None => 0
    Some(job) => {
      if job.finished {
        return 0
      }
      let frames = job.frames.min((job.padded - 1) / job.hop + 1)
      let k = job.k
      let win = job.size
      let mut m = from.max(0)
      let stop = to.min(frames)
      let mut head = m % (k + 1)
      while m < stop {
        let act = (k + 1).min(frames - m)
        let at = m * job.hop
        rt_load(job, at)

        if m == 0 {
          if job.has_warm {
            for kk = 0; kk < act; kk = kk + 1 {
              rt_start(job, rt_row(job, head, kk), kk)
            }
          } else {
            let mut kk = 0
            while kk < act {
              rt_read(job, m, head, kk, rt_second(kk, act))
              kk = kk + 2
            }
          }
        } else {
          if k > 0 && act > k {
            rt_start(job, rt_row(job, head, k), m + k)
          }
          rt_read(job, m, head, 0, -1)
        }

        for it = 0; it < job.iters; it = it + 1 {
          let mut kk = 0
          while kk < act {
            rt_lay(job, head, kk, rt_second(kk, act))
            kk = kk + 2
          }
          let more = it + 1 < job.iters
          // The next frame is reanalyzed from committed audio.
          rt_read(job, m, head, 0, rt_second(0, act), project_second=more)
          kk = 2
          while kk < act {
            rt_read(job, m, head, kk, rt_second(kk, act))
            kk = kk + 2
          }
          if more {
            rt_load(job, at)
          }
        }

        rt_fill(job, rt_row(job, head, 0), 0, win)
        ignore(real_ifft(job.slot_id, job.bins))
        let room = win.min(job.padded - at)
        for n = 0; n < room; n = n + 1 {
          job.arena.unsafe_set(
            job.off_out + at + n,
            job.arena.unsafe_get(job.off_out + at + n) +
            job.slot.unsafe_get(n) * job.hann.unsafe_get(n),
          )
        }

        m = m + 1
        head = if head == k { 0 } else { head + 1 }
      }
      m
    }
  }
}

///|
fn rt_coverage(job : RtJob, at : Int32) -> Double {
  let hop = job.hop
  let first = ((at - job.size + hop) / hop).max(0)
  let last = (at / hop).min(job.frames - 1)
  let mut sum = 0.0
  for f = first; f <= last; f = f + 1 {
    sum = sum + job.slot.unsafe_get(at - f * hop)
  }
  sum
}

///|
/// Normalizes and crops the completed RTISI-LA waveform.
#export_name("dsp_rtisi_finish")
pub fn rtisi_finish(h : Int32) -> Unit {
  match rt_at(h) {
    None => ()
    Some(job) => {
      if job.finished {
        return
      }
      job.finished = true
      let win = job.size
      let a = job.hop
      let half = win / 2
      let w = job.hann
      for i = 0; i < win; i = i + 1 {
        let tap = w.unsafe_get(i)
        job.slot.unsafe_set(i, tap * tap)
      }
      let middle = a * (job.frames - 1).min((job.padded - 1) / a)
      let mut top = 0.0
      for i = 0; i < win; i = i + 1 {
        let c = rt_coverage(job, i)
        top = top.max(c)
        if i >= win - a && i / a <= job.frames - 1 {
          job.slot.unsafe_set(win + i % a, c)
        }
      }
      let floor = top * 0.05
      for i = 0; i < job.samples; i = i + 1 {
        let at = half + i
        let c = if at >= win - a && at - a < middle {
          job.slot.unsafe_get(win + at % a)
        } else {
          rt_coverage(job, at)
        }
        job.arena.unsafe_set(
          job.off_out + at,
          if c > floor {
            job.arena.unsafe_get(job.off_out + at) / c
          } else {
            0.0
          },
        )
      }
    }
  }
}
