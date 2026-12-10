///|
let max_slots : Int32 = 6

///|
fn slot_capacity(win : Int32) -> Int32 {
  4 * win + 4 * (win / 2 + 1)
}

///|
let slot_plan : FixedArray[Int32] = FixedArray::make(max_slots, -1)

///|
let slot_mem : FixedArray[FixedArray[Double]] = FixedArray::makei(max_slots, _ => {
  FixedArray::make(0, 0.0)
})

///|
fn slot_live(s : Int32) -> Bool {
  s >= 0 && s < max_slots && slot_plan.unsafe_get(s) >= 0
}

///|
fn slot_win(s : Int32) -> Int32 {
  min_win << slot_plan.unsafe_get(s)
}

///|
/// Opens a zeroed FFT slot for a supported window size.
#export_name("dsp_slot_open")
pub fn slot_open(win : Int32) -> Int32 {
  let plan_id = plan(win)
  if plan_id < 0 {
    return -1
  }
  let mut s = 0
  while s < max_slots && slot_live(s) {
    s = s + 1
  }
  if s == max_slots {
    return -2
  }
  let words = slot_capacity(win)
  let mem = slot_mem.unsafe_get(s)
  if mem.length() < words {
    slot_mem.unsafe_set(s, FixedArray::make(words, 0.0))
  } else {
    mem.fill(0.0, end=words)
  }
  slot_plan.unsafe_set(s, plan_id)
  s
}

///|
/// Releases an FFT slot; invalid slot IDs are ignored.
#export_name("dsp_slot_close")
pub fn slot_close(s : Int32) -> Unit {
  if s >= 0 && s < max_slots {
    slot_plan.unsafe_set(s, -1)
  }
}

///|
/// Returns the memory of an open FFT slot, or an empty array.
pub fn slot_mem_of(s : Int32) -> FixedArray[Double] {
  if !slot_live(s) {
    FixedArray::make(0, 0.0)
  } else {
    slot_mem.unsafe_get(s)
  }
}

///|
/// Returns the double capacity of an open FFT slot.
#export_name("dsp_slot_words")
pub fn slot_words_of(s : Int32) -> Int32 {
  if !slot_live(s) {
    0
  } else {
    slot_capacity(slot_win(s))
  }
}
