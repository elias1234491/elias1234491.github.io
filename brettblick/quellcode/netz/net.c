// Kleines Faltungsnetz, Bilder als Höhe x Breite x Kanäle. Je Ausgabepunkt werden die 3x3 Nachbarn mit gepackten Gewichten verrechnet; Nullen werden übersprungen.
#include <wasm_simd128.h>
#define E(n) __attribute__((export_name(n)))
extern unsigned char __heap_base; static unsigned long top = 0;
E("alloc") void *alloc(unsigned long n) { if (!top) top = (unsigned long)&__heap_base; top = (top + 15) & ~15ul; void *p = (void *)top; top += n; unsigned long have = __builtin_wasm_memory_size(0) * 65536ul; if (top > have) __builtin_wasm_memory_grow(0, (top - have + 65535) / 65536); return p; }
// w: [co/8][9*ci][8], b: [co]. co ist durch 8 teilbar.
E("conv") void conv(const float *in, int h, int w, int ci, float *out, int co, int stride, const float *W, const float *b) {
  int oh = (h + stride - 1) / stride, ow = (w + stride - 1) / stride; const v128_t zero = wasm_f32x4_const_splat(0);
  for (int y = 0; y < oh; y++) for (int x = 0; x < ow; x++) {
    float *o = out + (y * ow + x) * co; int cy = y * stride, cx = x * stride;
    for (int g = 0; g < co; g += 16) {
      int two = g + 8 < co; v128_t a0 = wasm_v128_load(b + g), a1 = wasm_v128_load(b + g + 4), a2 = two ? wasm_v128_load(b + g + 8) : zero, a3 = two ? wasm_v128_load(b + g + 12) : zero; const float *w0 = W + g * 9 * ci, *w1 = w0 + 72 * ci;
      for (int j = 0; j < 3; j++) { int yy = cy + j - 1; if (yy < 0 || yy >= h) continue; for (int i = 0; i < 3; i++) { int xx = cx + i - 1; if (xx < 0 || xx >= w) continue;
        const float *p = in + (yy * w + xx) * ci, *q0 = w0 + (j * 3 + i) * ci * 8, *q1 = w1 + (j * 3 + i) * ci * 8;
        if (two) for (int c = 0; c < ci; c++) { float v = p[c]; if (v == 0) continue; v128_t s = wasm_f32x4_splat(v); a0 = wasm_f32x4_add(a0, wasm_f32x4_mul(s, wasm_v128_load(q0 + c * 8))); a1 = wasm_f32x4_add(a1, wasm_f32x4_mul(s, wasm_v128_load(q0 + c * 8 + 4))); a2 = wasm_f32x4_add(a2, wasm_f32x4_mul(s, wasm_v128_load(q1 + c * 8))); a3 = wasm_f32x4_add(a3, wasm_f32x4_mul(s, wasm_v128_load(q1 + c * 8 + 4))); }
        else for (int c = 0; c < ci; c++) { float v = p[c]; if (v == 0) continue; v128_t s = wasm_f32x4_splat(v); a0 = wasm_f32x4_add(a0, wasm_f32x4_mul(s, wasm_v128_load(q0 + c * 8))); a1 = wasm_f32x4_add(a1, wasm_f32x4_mul(s, wasm_v128_load(q0 + c * 8 + 4))); }
      } }
      wasm_v128_store(o + g, wasm_f32x4_pmax(zero, a0)); wasm_v128_store(o + g + 4, wasm_f32x4_pmax(zero, a1)); if (two) { wasm_v128_store(o + g + 8, wasm_f32x4_pmax(zero, a2)); wasm_v128_store(o + g + 12, wasm_f32x4_pmax(zero, a3)); }
    }
  }
}
// w: [no][ni]
E("dense") void dense(const float *in, int ni, float *out, int no, const float *W, const float *b, int relu) {
  for (int o = 0; o < no; o++) { const float *w = W + o * ni; v128_t a = wasm_f32x4_const_splat(0); int i = 0; for (; i + 4 <= ni; i += 4) a = wasm_f32x4_add(a, wasm_f32x4_mul(wasm_v128_load(in + i), wasm_v128_load(w + i)));
    float s = b[o] + wasm_f32x4_extract_lane(a, 0) + wasm_f32x4_extract_lane(a, 1) + wasm_f32x4_extract_lane(a, 2) + wasm_f32x4_extract_lane(a, 3); for (; i < ni; i++) s += in[i] * w[i]; out[o] = relu && s < 0 ? 0 : s; }
}
