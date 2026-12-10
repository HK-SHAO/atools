///|
#borrow(values)
extern "wasm" fn double_address(values : FixedArray[Double]) -> Int32 =
  #|(func (param i32) (result i32) local.get 0)

///|
#borrow(values)
extern "wasm" fn byte_address(values : FixedArray[Byte]) -> Int32 =
  #|(func (param i32) (result i32) local.get 0)

///|
/// Borrows the double arena until the job closes.
#export_name("dsp_job_d")
pub fn job_double_address(h : Int32) -> Int32 {
  let j = job_seg(h)
  if j < 0 {
    0
  } else {
    double_address(job_mem.unsafe_get(j))
  }
}

///|
/// Borrows the byte arena until the job closes.
#export_name("dsp_job_b")
pub fn job_byte_address(h : Int32) -> Int32 {
  let j = job_seg(h)
  if j < 0 {
    0
  } else {
    byte_address(job_bmem.unsafe_get(j))
  }
}

///|
/// Borrows the FFT workspace until the slot closes.
#export_name("dsp_slot_mem")
pub fn slot_address(s : Int32) -> Int32 {
  if slot_live(s) {
    double_address(slot_mem.unsafe_get(s))
  } else {
    0
  }
}

///|
/// Borrows the cached Hann window.
#export_name("dsp_plan_hann")
pub fn plan_hann_address(i : Int32) -> Int32 {
  match plan_at(i) {
    Some(p) => double_address(p.hann)
    None => 0
  }
}
