// Small gaps between Hermes and a browser that Morrow's shared code expects.
if (typeof globalThis.TextDecoder === 'undefined') {
  globalThis.TextDecoder = class TextDecoder {
    decode(input) {
      const b = input instanceof Uint8Array ? input : new Uint8Array(input || []);
      let out = '';
      for (let i = 0; i < b.length;) {
        const c = b[i++];
        let cp;
        if (c < 0x80) cp = c;
        else if (c >= 0xf0 && i + 2 < b.length + 1) { cp = ((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63); }
        else if (c >= 0xe0) { cp = ((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63); }
        else if (c >= 0xc0) { cp = ((c & 31) << 6) | (b[i++] & 63); }
        else cp = 0xfffd;
        out += String.fromCodePoint(cp);
      }
      return out;
    }
  };
}
