///|
fn fft_at(
  plan_id : Int32,
  arena : FixedArray[Double],
  re_off : Int32,
  im_off : Int32,
  inverse : Bool,
) -> Unit {
  let p = match plan_at(plan_id) {
    Some(p) => p
    None => return
  }
  let tc = p.cos
  let ts = if inverse { p.inverse_sin } else { p.sin }
  let n = tc.length() * 2
  let levels = n.ctz()
  let swaps = p.swaps
  let swap_count = swaps.length()
  let mask = n - 1
  for k = 0; k < swap_count; k = k + 1 {
    let packed = swaps.unsafe_get(k)
    let i = packed >> levels
    let j = packed & mask
    let a = arena.unsafe_get(re_off + i)
    arena.unsafe_set(re_off + i, arena.unsafe_get(re_off + j))
    arena.unsafe_set(re_off + j, a)
    let b = arena.unsafe_get(im_off + i)
    arena.unsafe_set(im_off + i, arena.unsafe_get(im_off + j))
    arena.unsafe_set(im_off + j, b)
  }
  let quarter = n >> 2
  let quarter_cos = tc.unsafe_get(quarter)
  let quarter_sin = ts.unsafe_get(quarter)
  for base = 0; base < n; base = base + 4 {
    let r = re_off + base
    let i = im_off + base
    let ar = arena.unsafe_get(r)
    let ai = arena.unsafe_get(i)
    let br = arena.unsafe_get(r + 1)
    let bi = arena.unsafe_get(i + 1)
    let cr = arena.unsafe_get(r + 2)
    let ci = arena.unsafe_get(i + 2)
    let dr = arena.unsafe_get(r + 3)
    let di = arena.unsafe_get(i + 3)
    let even_r = cr + dr
    let even_i = ci + di
    let odd_r = cr - dr
    let odd_i = ci - di
    let qr = odd_r * quarter_cos + odd_i * quarter_sin
    let qi = -odd_r * quarter_sin + odd_i * quarter_cos
    let sum_r = ar + br
    let sum_i = ai + bi
    let diff_r = ar - br
    let diff_i = ai - bi
    arena.unsafe_set(r, sum_r + even_r)
    arena.unsafe_set(i, sum_i + even_i)
    arena.unsafe_set(r + 2, sum_r - even_r)
    arena.unsafe_set(i + 2, sum_i - even_i)
    arena.unsafe_set(r + 1, diff_r + qr)
    arena.unsafe_set(i + 1, diff_i + qi)
    arena.unsafe_set(r + 3, diff_r - qr)
    arena.unsafe_set(i + 3, diff_i - qi)
  }
  let mut width = 8
  while 2 * width <= n {
    let half = width / 2
    let span = 2 * width
    let step = n / span
    let mut base = 0
    while base < n {
      let mut j = base
      let mut k = 0
      while j < base + half {
        let b = j + half
        let c = j + width
        let d = c + half
        let ar = arena.unsafe_get(re_off + j)
        let ai = arena.unsafe_get(im_off + j)
        let br = arena.unsafe_get(re_off + b)
        let bi = arena.unsafe_get(im_off + b)
        let cr = arena.unsafe_get(re_off + c)
        let ci = arena.unsafe_get(im_off + c)
        let dr = arena.unsafe_get(re_off + d)
        let di = arena.unsafe_get(im_off + d)
        let cos = tc.unsafe_get(2 * k)
        let sin = ts.unsafe_get(2 * k)
        let tr = br * cos + bi * sin
        let ti = -br * sin + bi * cos
        let ur = dr * cos + di * sin
        let ui = -dr * sin + di * cos

        let even_r = cr + ur
        let even_i = ci + ui
        let odd_r = cr - ur
        let odd_i = ci - ui
        let even_cos = tc.unsafe_get(k)
        let even_sin = ts.unsafe_get(k)
        let odd_cos = tc.unsafe_get(k + n / 4)
        let odd_sin = ts.unsafe_get(k + n / 4)
        let pr = even_r * even_cos + even_i * even_sin
        let pi = -even_r * even_sin + even_i * even_cos
        let qr = odd_r * odd_cos + odd_i * odd_sin
        let qi = -odd_r * odd_sin + odd_i * odd_cos
        let sum_r = ar + tr
        let sum_i = ai + ti
        let diff_r = ar - tr
        let diff_i = ai - ti
        arena.unsafe_set(re_off + j, sum_r + pr)
        arena.unsafe_set(im_off + j, sum_i + pi)
        arena.unsafe_set(re_off + c, sum_r - pr)
        arena.unsafe_set(im_off + c, sum_i - pi)
        arena.unsafe_set(re_off + b, diff_r + qr)
        arena.unsafe_set(im_off + b, diff_i + qi)
        arena.unsafe_set(re_off + d, diff_r - qr)
        arena.unsafe_set(im_off + d, diff_i - qi)
        j = j + 1
        k = k + step
      }
      base = base + span
    }
    width = width * 4
  }
  if width <= n {
    let half = n / 2
    for j = 0; j < half; j = j + 1 {
      let p = j + half
      let c = tc.unsafe_get(j)
      let s = ts.unsafe_get(j)
      let rp = arena.unsafe_get(re_off + p)
      let ip = arena.unsafe_get(im_off + p)
      let tre = rp * c + ip * s
      let tim = -rp * s + ip * c
      let rj = arena.unsafe_get(re_off + j)
      let ij = arena.unsafe_get(im_off + j)
      arena.unsafe_set(re_off + p, rj - tre)
      arena.unsafe_set(im_off + p, ij - tim)
      arena.unsafe_set(re_off + j, rj + tre)
      arena.unsafe_set(im_off + j, ij + tim)
    }
  }
  if inverse {
    let scale = 1.0 / n.to_double()
    for i = 0; i < n; i = i + 1 {
      arena.unsafe_set(re_off + i, arena.unsafe_get(re_off + i) * scale)
      arena.unsafe_set(im_off + i, arena.unsafe_get(im_off + i) * scale)
    }
  }
}

///|
/// Transforms the complex buffers in an open FFT slot in place.
#export_name("dsp_fft")
pub fn forward(s : Int32) -> Unit {
  if slot_live(s) {
    let plan_id = slot_plan.unsafe_get(s)
    let n = slot_win(s)
    fft_at(plan_id, slot_mem.unsafe_get(s), 0, n, false)
  }
}

///|
/// Inverts the complex buffers in an open FFT slot in place.
pub fn inverse(s : Int32) -> Unit {
  if slot_live(s) {
    let plan_id = slot_plan.unsafe_get(s)
    let n = slot_win(s)
    fft_at(plan_id, slot_mem.unsafe_get(s), 0, n, true)
  }
}

///|
/// Reconstructs and inverts a one-sided real spectrum in place.
#export_name("dsp_real_ifft")
pub fn real_ifft(s : Int32, bins : Int32) -> Int32 {
  if !slot_live(s) {
    return 0
  }
  let plan_id = slot_plan.unsafe_get(s)
  let n = slot_win(s)
  if bins < 1 || bins > n / 2 + 1 {
    return 0
  }
  let mem = slot_mem.unsafe_get(s)
  let half = n / 2
  mem.unsafe_set(n, 0.0)
  let upper = bins.min(half)
  for b = 1; b < upper; b = b + 1 {
    mem.unsafe_set(n - b, mem.unsafe_get(b))
    mem.unsafe_set(2 * n - b, -mem.unsafe_get(n + b))
  }
  if bins > half {
    mem.unsafe_set(n + half, 0.0)
  } else {
    for b = bins; b <= n - bins; b = b + 1 {
      mem.unsafe_set(b, 0.0)
      mem.unsafe_set(n + b, 0.0)
    }
  }
  fft_at(plan_id, mem, 0, n, true)
  1
}
