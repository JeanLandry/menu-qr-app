/* ============================================================================
   Encodeur QR Code ISO/IEC 18004 autonome (Versions 1..10, Mode Byte UTF-8)
   Supporte les niveaux de correction M (15 %) et H (30 %), rendu SVG vectoriel.
   ============================================================================ */

window.QR = (() => {
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const buf = new Uint8Array(data.length + ecLen);
    buf.set(data);
    for (let i = 0; i < data.length; i++) {
      const coef = buf[i];
      if (coef !== 0) {
        for (let j = 0; j < gen.length; j++) {
          buf[i + j] ^= gfMul(gen[j], coef);
        }
      }
    }
    return buf.slice(data.length);
  }

  const ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  };

  const EC_SPEC = {
    M: {
      1: [10, 1], 2: [16, 1], 3: [26, 1], 4: [18, 2], 5: [24, 2],
      6: [16, 4], 7: [18, 4], 8: [22, 4], 9: [22, 5], 10: [26, 5],
    },
    H: {
      1: [17, 1], 2: [28, 1], 3: [22, 2], 4: [16, 4], 5: [22, 4],
      6: [28, 4], 7: [26, 5], 8: [26, 6], 9: [24, 8], 10: [28, 8],
    },
  };

  const EC_BITS = { M: 0, H: 2 };

  function bchFormatBits(ecLevel, mask) {
    const data = (EC_BITS[ecLevel] << 3) | mask;
    let rem = data << 10;
    const poly = 0x537;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= poly << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function bchVersionBits(version) {
    let rem = version << 12;
    const poly = 0x1f25;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= poly << (i - 12);
    }
    return (version << 12) | rem;
  }

  function buildTemplate(version) {
    const size = 17 + 4 * version;
    const mat = Array.from({ length: size }, () => new Uint8Array(size));
    const func = Array.from({ length: size }, () => new Uint8Array(size));

    const setFunc = (r, c, v) => {
      mat[r][c] = v ? 1 : 0;
      func[r][c] = 1;
    };

    const drawFinder = (top, left) => {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = top + dr;
          const c = left + dc;
          if (r < 0 || r >= size || c < 0 || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunc(r, c, inOuter && (onBorder || inCenter) ? 1 : 0);
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    const centers = ALIGN[version];
    for (let i = 0; i < centers.length; i++) {
      for (let j = 0; j < centers.length; j++) {
        const cr = centers[i];
        const cc = centers[j];
        if (func[cr][cc]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(cr + dr, cc + dc, dist === 2 || dist === 0 ? 1 : 0);
          }
        }
      }
    }

    for (let i = 8; i < size - 8; i++) {
      if (!func[6][i]) setFunc(6, i, i % 2 === 0 ? 1 : 0);
      if (!func[i][6]) setFunc(i, 6, i % 2 === 0 ? 1 : 0);
    }

    setFunc(4 * version + 9, 8, 1);

    for (let i = 0; i <= 8; i++) {
      if (!func[8][i]) setFunc(8, i, 0);
      if (!func[i][8]) setFunc(i, 8, 0);
    }
    for (let i = size - 8; i < size; i++) {
      if (!func[8][i]) setFunc(8, i, 0);
    }
    for (let i = size - 7; i < size; i++) {
      if (!func[i][8]) setFunc(i, 8, 0);
    }

    if (version >= 7) {
      const bits = bchVersionBits(version);
      for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    let freeModules = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!func[r][c]) freeModules++;
      }
    }

    return { size, mat, func, totalCodewords: Math.floor(freeModules / 8) };
  }

  function writeFormatInfo(mat, size, ecLevel, mask) {
    const bits = bchFormatBits(ecLevel, mask);
    const getBit = (i) => (bits >>> i) & 1;

    for (let i = 0; i <= 5; i++) mat[8][i] = getBit(14 - i);
    mat[8][7] = getBit(8);
    mat[8][8] = getBit(7);
    mat[7][8] = getBit(6);
    for (let i = 9; i <= 14; i++) mat[14 - i][8] = getBit(14 - i);

    for (let i = 0; i < 8; i++) mat[8][size - 1 - i] = getBit(i);
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = getBit(14 - i);
  }

  function maskCond(mask, r, c) {
    switch (mask) {
      case 0: return (r + c) % 2 === 0;
      case 1: return r % 2 === 0;
      case 2: return c % 3 === 0;
      case 3: return (r + c) % 3 === 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      default: return false;
    }
  }

  function penaltyScore(mat, size) {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (mat[r][c] === mat[r][c - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (mat[r][c] === mat[r - 1][c]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
          score += 3;
        }
      }
    }
    const checkPat = (arr) => {
      let pts = 0;
      for (let i = 0; i <= arr.length - 11; i++) {
        const a =
          arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0;
        const b =
          arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
          arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
          arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1;
        if (a || b) pts += 40;
      }
      return pts;
    };
    for (let r = 0; r < size; r++) score += checkPat(mat[r]);
    const col = new Uint8Array(size);
    for (let c = 0; c < size; c++) {
      for (let r = 0; r < size; r++) col[r] = mat[r][c];
      score += checkPat(col);
    }
    let dark = 0;
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) dark += mat[r][c];
    }
    const pct = (dark * 100) / (size * size);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function escapeXml(str) {
    return String(str).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
    }[ch]));
  }

  function encodeBytes(text, ecLevel = 'H') {
    const bytes = new TextEncoder().encode(text);
    let chosen = null;

    for (let v = 1; v <= 10; v++) {
      const tpl = buildTemplate(v);
      const [ecPerBlock, numBlocks] = EC_SPEC[ecLevel][v];
      const dataCodewords = tpl.totalCodewords - ecPerBlock * numBlocks;
      const countBits = v <= 9 ? 8 : 16;
      const bitsNeeded = 4 + countBits + bytes.length * 8;
      if (bitsNeeded <= dataCodewords * 8) {
        chosen = { version: v, tpl, ecPerBlock, numBlocks, dataCodewords, countBits };
        break;
      }
    }
    if (!chosen) {
      throw new Error('URL trop longue pour un QR code compact (versions 1 à 10).');
    }

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, chosen.countBits);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = chosen.dataCodewords * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      dataBytes.push(v);
    }
    const pads = [0xec, 0x11];
    let pIdx = 0;
    while (dataBytes.length < chosen.dataCodewords) {
      dataBytes.push(pads[pIdx++ % 2]);
    }

    const { numBlocks, ecPerBlock, dataCodewords } = chosen;
    const shortLen = Math.floor(dataCodewords / numBlocks);
    const numLong = dataCodewords % numBlocks;
    const numShort = numBlocks - numLong;

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (let b = 0; b < numBlocks; b++) {
      const len = shortLen + (b >= numShort ? 1 : 0);
      const block = Uint8Array.from(dataBytes.slice(offset, offset + len));
      offset += len;
      dataBlocks.push(block);
      ecBlocks.push(rsRemainder(block, ecPerBlock));
    }

    const interleaved = [];
    const maxDataLen = shortLen + (numLong > 0 ? 1 : 0);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        if (i < dataBlocks[b].length) interleaved.push(dataBlocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < numBlocks; b++) {
        interleaved.push(ecBlocks[b][i]);
      }
    }

    const { size, mat, func } = chosen.tpl;
    let bitPos = 0;
    const totalBits = interleaved.length * 8;
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < size; i++) {
        const r = upward ? size - 1 - i : i;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (func[r][c]) continue;
          let bit = 0;
          if (bitPos < totalBits) {
            bit = (interleaved[bitPos >> 3] >>> (7 - (bitPos & 7))) & 1;
            bitPos++;
          }
          mat[r][c] = bit;
        }
      }
      upward = !upward;
    }

    let bestMask = 0;
    let bestScore = Infinity;
    let bestMat = null;
    for (let mask = 0; mask < 8; mask++) {
      const test = mat.map((row) => Uint8Array.from(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!func[r][c] && maskCond(mask, r, c)) test[r][c] ^= 1;
        }
      }
      writeFormatInfo(test, size, ecLevel, mask);
      const sc = penaltyScore(test, size);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
        bestMat = test;
      }
    }

    return { version: chosen.version, size, matrix: bestMat, mask: bestMask, ecLevel };
  }

  function toSvgString(qr, options = {}) {
    const quiet = options.quiet ?? 4;
    const total = qr.size + quiet * 2;
    const fg = options.fgColor ?? '#111827';
    const bg = options.bgColor ?? '#FFFFFF';
    const logoDataUrl = options.logoDataUrl ?? null;

    let d = '';
    for (let r = 0; r < qr.size; r++) {
      let c = 0;
      while (c < qr.size) {
        if (qr.matrix[r][c]) {
          const start = c;
          while (c < qr.size && qr.matrix[r][c]) c++;
          d += `M${start + quiet},${r + quiet}h${c - start}v1h-${c - start}z`;
        } else {
          c++;
        }
      }
    }

    let logoMarkup = '';
    if (logoDataUrl) {
      const box = Math.round(qr.size * 0.22);
      const pos = (total - box) / 2;
      const pad = 0.7;
      const rx = box * 0.22;
      logoMarkup =
        `<rect x="${pos - pad}" y="${pos - pad}" width="${box + pad * 2}" height="${box + pad * 2}" rx="${rx}" fill="${bg}" />` +
        `<clipPath id="qr-logo-clip-${options.id || 'x'}"><rect x="${pos}" y="${pos}" width="${box}" height="${box}" rx="${rx * 0.8}" /></clipPath>` +
        `<image href="${logoDataUrl}" x="${pos}" y="${pos}" width="${box}" height="${box}" preserveAspectRatio="xMidYMid slice" clip-path="url(#qr-logo-clip-${options.id || 'x'})" />`;
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="${escapeXml(options.label || 'QR Code')}">` +
      `<rect width="${total}" height="${total}" fill="${bg}" />` +
      `<path d="${d}" fill="${fg}" />` +
      logoMarkup +
      `</svg>`;
  }

  return { encodeBytes, toSvgString };
})();
