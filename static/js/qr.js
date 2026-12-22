// 轻量级纯前端 QR Code 生成器（ISO/IEC 18004 Byte 模式，ECC Level M，支持 Version 1-10）
(function (global) {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }
  function rsGenPoly(deg) {
    let p = [1];
    for (let i = 0; i < deg; i++) {
      const next = new Array(p.length + 1).fill(0);
      const f = EXP[i];
      for (let j = 0; j < p.length; j++) {
        next[j] ^= p[j];
        next[j + 1] ^= gfMul(p[j], f);
      }
      p = next;
    }
    return p;
  }
  function rsRemainder(data, ecLen) {
    const gen = rsGenPoly(ecLen);
    const res = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  // Version 1..10 (ECC Level M): [totalDataCodewords, ecPerBlock, [[count, dataPerBlock], ...], alignPositions]
  const VERSIONS = [
    null,
    [16, 10, [[1, 16]], []],
    [28, 16, [[1, 28]], [6, 18]],
    [44, 26, [[1, 44]], [6, 22]],
    [64, 18, [[2, 32]], [6, 26]],
    [86, 24, [[2, 43]], [6, 30]],
    [108, 16, [[4, 27]], [6, 34]],
    [124, 18, [[4, 31]], [6, 22, 38]],
    [154, 22, [[2, 38], [2, 39]], [6, 24, 42]],
    [182, 22, [[3, 36], [2, 37]], [6, 26, 46]],
    [216, 26, [[4, 43], [1, 44]], [6, 28, 50]],
  ];

  // Format bits for ECC Level M (00) + mask 0..7 (pre-computed with BCH + XOR 0x5412)
  const FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
  // Version info bits for V7..V10
  const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

  function makeQrMatrix(text) {
    const bytes = new TextEncoder().encode(String(text || ''));
    let ver = 1;
    while (ver <= 10) {
      const cap = VERSIONS[ver][0];
      const hdrBits = 4 + (ver < 10 ? 8 : 16);
      if (bytes.length * 8 + hdrBits <= cap * 8) break;
      ver++;
    }
    if (ver > 10) ver = 10;

    const [totalData, ecPerBlock, groups, alignPos] = VERSIONS[ver];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);
    const maxBits = totalData * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const pad = [0xec, 0x11];
    let pi = 0;
    while (bits.length < maxBits) { pushBits(pad[pi++ & 1], 8); }

    const dataBytes = new Uint8Array(totalData);
    for (let i = 0; i < totalData; i++) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
      dataBytes[i] = v;
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [cnt, sz] of groups) {
      for (let i = 0; i < cnt; i++) {
        const blk = dataBytes.slice(offset, offset + sz);
        offset += sz;
        dataBlocks.push(blk);
        ecBlocks.push(rsRemainder(blk, ecPerBlock));
      }
    }

    const codewords = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) if (i < b.length) codewords.push(b[i]);
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (const b of ecBlocks) codewords.push(b[i]);
    }

    const n = ver * 4 + 17;
    const mat = Array.from({ length: n }, () => new Int8Array(n)); // 0=unset, 1=dark, -1=light
    const isFunc = Array.from({ length: n }, () => new Uint8Array(n));

    const setMod = (r, c, dark, func = true) => {
      if (r < 0 || c < 0 || r >= n || c >= n) return;
      mat[r][c] = dark ? 1 : -1;
      if (func) isFunc[r][c] = 1;
    };

    const drawFinder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = r0 + dr, c = c0 + dc;
          if (r < 0 || c < 0 || r >= n || c >= n) continue;
          const dark =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setMod(r, c, dark, true);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, n - 7);
    drawFinder(n - 7, 0);

    for (let i = 8; i < n - 8; i++) {
      setMod(6, i, i % 2 === 0, true);
      setMod(i, 6, i % 2 === 0, true);
    }
    setMod(n - 8, 8, true, true);

    for (const ar of alignPos) {
      for (const ac of alignPos) {
        if ((ar === 6 && ac === 6) || (ar === 6 && ac === n - 7) || (ar === n - 7 && ac === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setMod(ar + dr, ac + dc, dark, true);
          }
        }
      }
    }

    // Reserve format & version areas
    for (let i = 0; i < 9; i++) {
      if (i !== 6) { isFunc[8][i] = 1; isFunc[i][8] = 1; }
    }
    for (let i = 0; i < 8; i++) {
      isFunc[8][n - 1 - i] = 1;
      isFunc[n - 1 - i][8] = 1;
    }
    if (ver >= 7) {
      const vi = VERSION_INFO[ver];
      for (let i = 0; i < 18; i++) {
        const bit = ((vi >> i) & 1) === 1;
        const r = Math.floor(i / 3), c = n - 11 + (i % 3);
        setMod(r, c, bit, true);
        setMod(c, r, bit, true);
      }
    }

    // Place data bits in zigzag
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let step = 0; step < n; step++) {
        const r = upward ? n - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (!isFunc[r][c]) {
            let dark = false;
            if (bitIdx < totalBits) {
              dark = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
              bitIdx++;
            }
            mat[r][c] = dark ? 1 : -1;
          }
        }
      }
      upward = !upward;
    }

    const maskFns = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    const writeFormat = (grid, mask) => {
      const f = FORMAT_M[mask];
      for (let i = 0; i <= 5; i++) grid[8][i] = ((f >> (14 - i)) & 1) ? 1 : -1;
      grid[8][7] = ((f >> 8) & 1) ? 1 : -1;
      grid[8][8] = ((f >> 7) & 1) ? 1 : -1;
      grid[7][8] = ((f >> 6) & 1) ? 1 : -1;
      for (let i = 0; i <= 5; i++) grid[5 - i][8] = ((f >> (5 - i)) & 1) ? 1 : -1;
      for (let i = 0; i < 8; i++) grid[8][n - 1 - i] = ((f >> i) & 1) ? 1 : -1;
      for (let i = 0; i < 7; i++) grid[n - 1 - i][8] = ((f >> (14 - i)) & 1) ? 1 : -1;
    };

    const penalty = (g) => {
      let score = 0;
      for (let r = 0; r < n; r++) {
        let run = 1;
        for (let c = 1; c < n; c++) {
          if (g[r][c] === g[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
          else run = 1;
        }
      }
      for (let c = 0; c < n; c++) {
        let run = 1;
        for (let r = 1; r < n; r++) {
          if (g[r][c] === g[r - 1][c]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
          else run = 1;
        }
      }
      for (let r = 0; r < n - 1; r++) {
        for (let c = 0; c < n - 1; c++) {
          const v = g[r][c];
          if (v === g[r][c + 1] && v === g[r + 1][c] && v === g[r + 1][c + 1]) score += 3;
        }
      }
      return score;
    };

    let bestGrid = null, bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      const g = mat.map((row, r) => {
        const out = new Int8Array(n);
        for (let c = 0; c < n; c++) {
          out[c] = !isFunc[r][c] && maskFns[m](r, c) ? -row[c] : row[c];
        }
        return out;
      });
      writeFormat(g, m);
      const sc = penalty(g);
      if (sc < bestScore) { bestScore = sc; bestGrid = g; }
    }
    return bestGrid;
  }

  global.drawQrCanvas = function drawQrCanvas(canvas, text, size = 160) {
    const grid = makeQrMatrix(text);
    const n = grid.length;
    const quiet = 3;
    const total = n + quiet * 2;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    canvas.style.width = size + 'px';
    canvas.style.height = size + 'px';
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const cell = canvas.width / total;
    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (grid[r][c] === 1) {
          ctx.fillRect(
            Math.floor((c + quiet) * cell),
            Math.floor((r + quiet) * cell),
            Math.ceil(cell),
            Math.ceil(cell)
          );
        }
      }
    }
  };
})(window);
