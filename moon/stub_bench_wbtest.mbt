///|
test "bench stub: encode luma and decode" (it : @bench.T) {
  for w in [400, 2048, 65535] {
    let jh = job_open(0, stub_luma_bytes(w))
    assert_true(jh >= 1)
    assert_eq(stub_luma(jh, w, 48000, 1024, 0), 1)
    let luma = job_b(jh)
    let dh = job_open(stub_decode_words(w), 0)
    assert_true(dh >= 1)
    let mem = job_d(dh)
    for i = 0; i < w; i = i + 1 {
      mem.unsafe_set(i, luma.unsafe_get(i).to_double())
    }
    it.bench(name="luma-\{w}", fn() {
      it.keep(stub_luma(jh, w, 48000, 1024, 0).to_double())
    })
    it.bench(name="decode-\{w}", fn() {
      it.keep(stub_decode(dh, w).to_double())
    })
    job_close(jh)
    job_close(dh)
  }
}
