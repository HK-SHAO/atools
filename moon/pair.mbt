///|
fn pair_off(which : Int32, size : Int32) -> Int32 {
  let half = size / 2 + 1
  if which < 4 {
    2 * size + which * half
  } else if which == 4 {
    2 * size + 4 * half
  } else {
    3 * size + 4 * half
  }
}

///|
/// Computes one or two real spectra with one complex transform.
pub fn pair_forward(
  s : Int32,
  single~ : Bool = false,
  bins~ : Int32 = 0,
) -> Unit {
  if !slot_live(s) {
    return
  }
  let size = slot_win(s)
  let full = size / 2 + 1
  let count = if bins > 0 { bins.min(full) } else { full }
  let arena = slot_mem.unsafe_get(s)
  let zr_off = pair_off(4, size)
  let zi_off = pair_off(5, size)
  fft_at(slot_plan.unsafe_get(s), arena, zr_off, zi_off, false)
  let r1 = pair_off(0, size)
  let i1 = pair_off(1, size)
  if single {
    for k = 0; k < count; k = k + 1 {
      let m = (0 - k) & (size - 1)
      let r = arena.unsafe_get(zr_off + k) + arena.unsafe_get(zr_off + m)
      let i = arena.unsafe_get(zi_off + k) - arena.unsafe_get(zi_off + m)
      arena.unsafe_set(r1 + k, 0.5 * r)
      arena.unsafe_set(i1 + k, 0.5 * i)
    }
    return
  }
  let r2 = pair_off(2, size)
  let i2 = pair_off(3, size)
  for k = 0; k < count; k = k + 1 {
    let m = (0 - k) & (size - 1)
    let a = arena.unsafe_get(zr_off + k)
    let b = arena.unsafe_get(zi_off + k)
    let c = arena.unsafe_get(zr_off + m)
    let d = arena.unsafe_get(zi_off + m)
    arena.unsafe_set(r1 + k, 0.5 * (a + c))
    arena.unsafe_set(i1 + k, 0.5 * (b - d))
    arena.unsafe_set(r2 + k, 0.5 * (b + d))
    arena.unsafe_set(i2 + k, -0.5 * (a - c))
  }
}

///|
/// Inverts one or two real spectra with one complex transform.
pub fn pair_inverse(
  s : Int32,
  single~ : Bool = false,
  bins~ : Int32 = 0,
) -> Unit {
  if !slot_live(s) {
    return
  }
  let size = slot_win(s)
  let last = size / 2
  let count = if bins > 0 { bins.min(last + 1) } else { last + 1 }
  let upper = last.min(count)
  let arena = slot_mem.unsafe_get(s)
  let zr_off = pair_off(4, size)
  let zi_off = pair_off(5, size)
  let r1 = pair_off(0, size)
  let i1 = pair_off(1, size)
  let r2 = pair_off(2, size)
  let i2 = pair_off(3, size)
  arena.unsafe_set(zr_off, arena.unsafe_get(r1))
  arena.unsafe_set(zi_off, if single { 0.0 } else { arena.unsafe_get(r2) })
  if count > last {
    arena.unsafe_set(zr_off + last, arena.unsafe_get(r1 + last))
    arena.unsafe_set(
      zi_off + last,
      if single {
        0.0
      } else {
        arena.unsafe_get(r2 + last)
      },
    )
  } else {
    for k = count; k <= size - count; k = k + 1 {
      arena.unsafe_set(zr_off + k, 0.0)
      arena.unsafe_set(zi_off + k, 0.0)
    }
  }
  if single {
    for k = 1; k < upper; k = k + 1 {
      let m = size - k
      let a = arena.unsafe_get(r1 + k)
      let b = arena.unsafe_get(i1 + k)
      arena.unsafe_set(zr_off + k, a)
      arena.unsafe_set(zi_off + k, b + 0.0)
      arena.unsafe_set(zr_off + m, a + 0.0)
      arena.unsafe_set(zi_off + m, 0.0 - b)
    }
  } else {
    for k = 1; k < upper; k = k + 1 {
      let m = size - k
      let a = arena.unsafe_get(r1 + k)
      let b = arena.unsafe_get(i1 + k)
      let c = arena.unsafe_get(r2 + k)
      let d = arena.unsafe_get(i2 + k)
      arena.unsafe_set(zr_off + k, a - d)
      arena.unsafe_set(zi_off + k, b + c)
      arena.unsafe_set(zr_off + m, a + d)
      arena.unsafe_set(zi_off + m, c - b)
    }
  }
  fft_at(slot_plan.unsafe_get(s), arena, zr_off, zi_off, true)
}
