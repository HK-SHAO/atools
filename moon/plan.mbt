///|
let max_win : Int32 = 4096

///|
let min_win : Int32 = 256

///|
let plan_count : Int32 = 5

///|
priv struct Plan {
  swaps : FixedArray[Int32]
  cos : FixedArray[Double]
  sin : FixedArray[Double]
  inverse_sin : FixedArray[Double]
  hann : FixedArray[Double]
}

///|
let plans : FixedArray[Plan?] = FixedArray::make(plan_count, None)

///|
fn plan_of(win : Int32) -> Int32 {
  if win < min_win || win > max_win || (win & (win - 1)) != 0 {
    return -1
  }
  win.ctz() - min_win.ctz()
}

///|
fn plan_at(i : Int32) -> Plan? {
  if i < 0 || i >= plan_count {
    None
  } else {
    plans.unsafe_get(i)
  }
}

///|
/// Returns the cached plan for a supported window, or `-1`.
#export_name("dsp_plan")
pub fn plan(win : Int32) -> Int32 {
  let i = plan_of(win)
  if i < 0 {
    return -1
  }
  match plans.unsafe_get(i) {
    Some(_) => i
    None => {
      let levels = win.ctz()
      let fixed_points = 1 << ((levels + 1) / 2)
      let swaps = FixedArray::make((win - fixed_points) / 2, 0)
      let mut next = 0
      let mut reverse = 0
      for k = 1; k < win; k = k + 1 {
        let changed_bits = k.ctz() + 1
        reverse = reverse ^ (win - (win >> changed_bits))
        if reverse > k {
          swaps.unsafe_set(next, (k << levels) | reverse)
          next = next + 1
        }
      }
      let half = win / 2
      let n = win.to_double()
      let cos = FixedArray::make(half, 0.0)
      let sin = FixedArray::make(half, 0.0)
      let inverse_sin = FixedArray::make(half, 0.0)
      let hann = FixedArray::make(win, 0.0)
      for k = 0; k < half; k = k + 1 {
        let angle = 2.0 * @math.PI * k.to_double() / n
        let c = @math.cos(angle)
        let s = @math.sin(angle)
        cos.unsafe_set(k, c)
        sin.unsafe_set(k, s)
        inverse_sin.unsafe_set(k, -s)
        hann.unsafe_set(k, 0.5 - 0.5 * c)
      }
      for k = half; k < win; k = k + 1 {
        hann.unsafe_set(
          k,
          0.5 - 0.5 * @math.cos(2.0 * @math.PI * k.to_double() / n),
        )
      }
      let p : Plan = { swaps, cos, sin, inverse_sin, hann, }
      plans.unsafe_set(i, Some(p))
      i
    }
  }
}

///|
/// Returns a plan's Hann window, or an empty array.
pub fn plan_hann_of(i : Int32) -> FixedArray[Double] {
  match plan_at(i) {
    Some(p) => p.hann
    None => FixedArray::make(0, 0.0)
  }
}
