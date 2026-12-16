// Zero-dependency streaming ISO-BMFF (MP4 / MOV / M4V) demuxer for deterministic
// sequential WebCodecs VideoDecoder export. Reads only the `moov` header box into RAM
// (even for multi-GB 4K/8K files) and fetches compressed samples on demand via Blob.slice().

export interface Mp4Sample {
  /** Index in decode order (0..N-1) */
  index: number;
  /** Byte offset inside source file/blob */
  offset: number;
  /** Byte length of encoded sample */
  size: number;
  /** Decode timestamp in seconds */
  dtsSec: number;
  /** Presentation timestamp in seconds (includes ctts + elst offset) */
  ptsSec: number;
  /** Presentation timestamp in integer microseconds */
  ptsUs: number;
  /** Sample duration in integer microseconds */
  durationUs: number;
  /** True if this sample is an IDR / sync keyframe */
  isKeyframe: boolean;
}

export interface Mp4VideoTrackInfo {
  codec: string;
  codedWidth: number;
  codedHeight: number;
  description?: Uint8Array<ArrayBuffer>;
  timescale: number;
  durationSec: number;
  rotationDegrees: number;
  hasBFrames: boolean;
  samples: Mp4Sample[];
  /** Decode-order sample indices sorted by ascending presentation time (ptsSec) */
  ptsOrder: Int32Array;
  /** For each decode-order index i, the nearest preceding (or equal) keyframe decode index */
  prevKeyframeIdx: Int32Array;
}

interface BoxHeader {
  type: string;
  start: number;
  dataStart: number;
  end: number;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function readUint64(view: DataView, offset: number): number {
  const hi = view.getUint32(offset);
  const lo = view.getUint32(offset + 4);
  return hi * 4294967296 + lo;
}

function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function parseChildren(view: DataView, start: number, end: number): BoxHeader[] {
  const boxes: BoxHeader[] = [];
  let off = start;
  while (off + 8 <= end) {
    let size = view.getUint32(off);
    const type = readAscii(view, off + 4, 4);
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = readUint64(view, off + 8);
      hdr = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (size < hdr || off + size > end) break;
    boxes.push({
      type,
      start: off,
      dataStart: off + hdr,
      end: off + size,
    });
    off += size;
  }
  return boxes;
}

function findChild(boxes: BoxHeader[], type: string): BoxHeader | undefined {
  return boxes.find((b) => b.type === type);
}

/** Reverses 32-bit general_profile_compatibility_flags per ISO/IEC 14496-15 HEVC codec string spec */
function reverseBits32(val: number): number {
  let out = 0;
  for (let i = 0; i < 32; i++) {
    out = (out << 1) | ((val >>> i) & 1);
  }
  return out >>> 0;
}

function buildHevcCodecString(fourcc: string, hvcC: Uint8Array): string {
  if (hvcC.byteLength < 13) return `${fourcc}.1.6.L153.B0`;
  const generalProfileSpace = (hvcC[1] >> 6) & 0x03;
  const generalTierFlag = (hvcC[1] >> 5) & 0x01;
  const generalProfileIdc = hvcC[1] & 0x1f;
  const profileSpaceStr = ['', 'A', 'B', 'C'][generalProfileSpace] || '';

  const compatRaw =
    ((hvcC[2] << 24) | (hvcC[3] << 16) | (hvcC[4] << 8) | hvcC[5]) >>> 0;
  const compatHex = reverseBits32(compatRaw).toString(16).toUpperCase();
  const tierChar = generalTierFlag ? 'H' : 'L';
  const levelIdc = hvcC[12];

  const constraints: string[] = [];
  for (let i = 6; i < 12; i++) {
    constraints.push(hvcC[i].toString(16).toUpperCase());
  }
  while (constraints.length > 1 && constraints[constraints.length - 1] === '0') {
    constraints.pop();
  }

  return `${fourcc}.${profileSpaceStr}${generalProfileIdc}.${compatHex}.${tierChar}${levelIdc}.${constraints.join('.')}`;
}

function buildVp9CodecString(vpcC: Uint8Array): string {
  // FullBox (4 bytes version+flags) followed by profile, level, bitDepth...
  if (vpcC.byteLength < 8) return 'vp09.00.41.08';
  const profile = vpcC[4];
  const level = vpcC[5];
  const bitDepth = (vpcC[6] >> 4) & 0x0f;
  return `vp09.${String(profile).padStart(2, '0')}.${String(level).padStart(2, '0')}.${String(bitDepth || 8).padStart(2, '0')}`;
}

function buildAv1CodecString(av1C: Uint8Array): string {
  if (av1C.byteLength < 4) return 'av01.0.08M.08';
  const seqProfile = (av1C[1] >> 5) & 0x07;
  const seqLevelIdx0 = av1C[1] & 0x1f;
  const seqTier0 = (av1C[2] >> 7) & 0x01;
  const highBitdepth = (av1C[2] >> 6) & 0x01;
  const twelveBit = (av1C[2] >> 5) & 0x01;
  const bitDepth = seqProfile === 2 && highBitdepth ? (twelveBit ? 12 : 10) : highBitdepth ? 10 : 8;
  const tier = seqTier0 ? 'H' : 'M';
  return `av01.${seqProfile}.${String(seqLevelIdx0).padStart(2, '0')}${tier}.${String(bitDepth).padStart(2, '0')}`;
}

function detectTkhdRotation(view: DataView, tkhd: BoxHeader): number {
  const version = view.getUint8(tkhd.dataStart);
  const matrixOff = version === 1 ? tkhd.dataStart + 52 : tkhd.dataStart + 40;
  if (matrixOff + 36 > tkhd.end) return 0;
  const a = view.getInt32(matrixOff) / 65536;
  const b = view.getInt32(matrixOff + 4) / 65536;
  const angleRad = Math.atan2(b, a);
  const deg = Math.round((angleRad * 180) / Math.PI);
  const norm = ((deg % 360) + 360) % 360;
  if (norm >= 45 && norm < 135) return 90;
  if (norm >= 135 && norm < 225) return 180;
  if (norm >= 225 && norm < 315) return 270;
  return 0;
}

/**
 * Parses an already-loaded `moov` box ArrayBuffer into a full Mp4VideoTrackInfo sample index.
 * Exported directly so unit tests & streaming blob readers share the exact same parser.
 */
export function parseMp4MoovBuffer(moovBytes: ArrayBuffer): Mp4VideoTrackInfo | null {
  const view = new DataView(moovBytes);
  const moovChildren = parseChildren(view, 0, moovBytes.byteLength);

  // Fragmented MP4 (mvex) requires moof/trun scanning; let caller fall back cleanly
  if (findChild(moovChildren, 'mvex')) {
    return null;
  }

  // Movie timescale from mvhd (for elst edit list conversion if present)
  let movieTimescale = 1000;
  const mvhd = findChild(moovChildren, 'mvhd');
  if (mvhd) {
    const ver = view.getUint8(mvhd.dataStart);
    movieTimescale = ver === 1 ? view.getUint32(mvhd.dataStart + 20) : view.getUint32(mvhd.dataStart + 12);
    if (!movieTimescale) movieTimescale = 1000;
  }

  const traks = moovChildren.filter((b) => b.type === 'trak');
  for (const trak of traks) {
    const trakChildren = parseChildren(view, trak.dataStart, trak.end);
    const mdia = findChild(trakChildren, 'mdia');
    if (!mdia) continue;

    const mdiaChildren = parseChildren(view, mdia.dataStart, mdia.end);
    const hdlr = findChild(mdiaChildren, 'hdlr');
    if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;
    const handlerType = readAscii(view, hdlr.dataStart + 8, 4);
    if (handlerType !== 'vide') continue;

    const mdhd = findChild(mdiaChildren, 'mdhd');
    if (!mdhd) continue;
    const mdhdVer = view.getUint8(mdhd.dataStart);
    const timescale =
      mdhdVer === 1 ? view.getUint32(mdhd.dataStart + 20) : view.getUint32(mdhd.dataStart + 12);
    const mediaDurUnits =
      mdhdVer === 1 ? readUint64(view, mdhd.dataStart + 24) : view.getUint32(mdhd.dataStart + 16);
    if (!timescale || timescale <= 0) continue;

    const tkhd = findChild(trakChildren, 'tkhd');
    const rotationDegrees = tkhd ? detectTkhdRotation(view, tkhd) : 0;

    // Optional edit list (edts -> elst) media_time shift (common in ffmpeg/QuickTime B-frame MP4s)
    let editMediaTimeUnits = 0;
    let editEmptyDelaySec = 0;
    const edts = findChild(trakChildren, 'edts');
    if (edts) {
      const elst = findChild(parseChildren(view, edts.dataStart, edts.end), 'elst');
      if (elst && elst.dataStart + 8 <= elst.end) {
        const elstVer = view.getUint8(elst.dataStart);
        const entryCount = view.getUint32(elst.dataStart + 4);
        let p = elst.dataStart + 8;
        for (let i = 0; i < entryCount; i++) {
          const entrySize = elstVer === 1 ? 20 : 12;
          if (p + entrySize > elst.end) break;
          const segDur = elstVer === 1 ? readUint64(view, p) : view.getUint32(p);
          const mediaTime =
            elstVer === 1
              ? Number(view.getBigInt64(p + 8))
              : view.getInt32(p + 4);
          p += entrySize;
          if (mediaTime === -1) {
            editEmptyDelaySec += segDur / movieTimescale;
          } else {
            editMediaTimeUnits = mediaTime;
            break;
          }
        }
      }
    }

    const minf = findChild(mdiaChildren, 'minf');
    if (!minf) continue;
    const stbl = findChild(parseChildren(view, minf.dataStart, minf.end), 'stbl');
    if (!stbl) continue;
    const stblChildren = parseChildren(view, stbl.dataStart, stbl.end);

    // 1. Parse stsd -> codec string, dimensions, decoder description bytes
    const stsd = findChild(stblChildren, 'stsd');
    if (!stsd || stsd.dataStart + 8 > stsd.end) continue;
    const sampleEntries = parseChildren(view, stsd.dataStart + 8, stsd.end);
    const entry = sampleEntries[0];
    if (!entry || entry.dataStart + 78 > entry.end) continue;

    const codedWidth = view.getUint16(entry.dataStart + 24);
    const codedHeight = view.getUint16(entry.dataStart + 26);
    const entrySubBoxes = parseChildren(view, entry.dataStart + 78, entry.end);

    let codec = '';
    let description: Uint8Array<ArrayBuffer> | undefined;

    if (entry.type === 'avc1' || entry.type === 'avc3') {
      const avcC = findChild(entrySubBoxes, 'avcC');
      if (!avcC || avcC.end - avcC.dataStart < 4) continue;
      const raw = new Uint8Array(new ArrayBuffer(avcC.end - avcC.dataStart));
      raw.set(new Uint8Array(moovBytes, avcC.dataStart, avcC.end - avcC.dataStart));
      codec = `${entry.type}.${hex2(raw[1])}${hex2(raw[2])}${hex2(raw[3])}`;
      description = raw;
    } else if (entry.type === 'hvc1' || entry.type === 'hev1') {
      const hvcC = findChild(entrySubBoxes, 'hvcC');
      if (!hvcC || hvcC.end - hvcC.dataStart < 13) continue;
      const raw = new Uint8Array(new ArrayBuffer(hvcC.end - hvcC.dataStart));
      raw.set(new Uint8Array(moovBytes, hvcC.dataStart, hvcC.end - hvcC.dataStart));
      codec = buildHevcCodecString(entry.type, raw);
      description = raw;
    } else if (entry.type === 'vp09') {
      const vpcC = findChild(entrySubBoxes, 'vpcC');
      if (!vpcC) continue;
      const raw = new Uint8Array(new ArrayBuffer(vpcC.end - vpcC.dataStart));
      raw.set(new Uint8Array(moovBytes, vpcC.dataStart, vpcC.end - vpcC.dataStart));
      codec = buildVp9CodecString(raw);
    } else if (entry.type === 'av01') {
      const av1C = findChild(entrySubBoxes, 'av1C');
      if (!av1C) continue;
      const raw = new Uint8Array(new ArrayBuffer(av1C.end - av1C.dataStart));
      raw.set(new Uint8Array(moovBytes, av1C.dataStart, av1C.end - av1C.dataStart));
      codec = buildAv1CodecString(raw);
    } else {
      continue;
    }

    // 2. Parse stsz -> sample count & byte sizes
    const stsz = findChild(stblChildren, 'stsz');
    if (!stsz || stsz.dataStart + 12 > stsz.end) continue;
    const defaultSampleSize = view.getUint32(stsz.dataStart + 4);
    const sampleCount = view.getUint32(stsz.dataStart + 8);
    if (sampleCount === 0) continue;

    const sampleSizes = new Uint32Array(sampleCount);
    if (defaultSampleSize > 0) {
      sampleSizes.fill(defaultSampleSize);
    } else {
      if (stsz.dataStart + 12 + sampleCount * 4 > stsz.end) continue;
      for (let i = 0; i < sampleCount; i++) {
        sampleSizes[i] = view.getUint32(stsz.dataStart + 12 + i * 4);
      }
    }

    // 3. Parse stco / co64 -> chunk file offsets
    const stco = findChild(stblChildren, 'stco');
    const co64 = findChild(stblChildren, 'co64');
    let chunkOffsets: Float64Array;
    if (stco && stco.dataStart + 8 <= stco.end) {
      const count = view.getUint32(stco.dataStart + 4);
      chunkOffsets = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        chunkOffsets[i] = view.getUint32(stco.dataStart + 8 + i * 4);
      }
    } else if (co64 && co64.dataStart + 8 <= co64.end) {
      const count = view.getUint32(co64.dataStart + 4);
      chunkOffsets = new Float64Array(count);
      for (let i = 0; i < count; i++) {
        chunkOffsets[i] = readUint64(view, co64.dataStart + 8 + i * 8);
      }
    } else {
      continue;
    }

    // 4. Parse stsc -> map each sample to its byte offset inside its chunk
    const stsc = findChild(stblChildren, 'stsc');
    if (!stsc || stsc.dataStart + 8 > stsc.end) continue;
    const stscCount = view.getUint32(stsc.dataStart + 4);
    const stscFirstChunk = new Uint32Array(stscCount);
    const stscSamplesPerChunk = new Uint32Array(stscCount);
    for (let i = 0; i < stscCount; i++) {
      const p = stsc.dataStart + 8 + i * 12;
      stscFirstChunk[i] = view.getUint32(p); // 1-based
      stscSamplesPerChunk[i] = view.getUint32(p + 4);
    }

    const sampleOffsets = new Float64Array(sampleCount);
    let sIdx = 0;
    for (let c = 0; c < chunkOffsets.length && sIdx < sampleCount; c++) {
      const chunkOneBased = c + 1;
      // Find active stsc run (binary or monotonic pointer)
      let spc = 1;
      for (let r = stscCount - 1; r >= 0; r--) {
        if (chunkOneBased >= stscFirstChunk[r]) {
          spc = stscSamplesPerChunk[r];
          break;
        }
      }
      let curOff = chunkOffsets[c];
      for (let k = 0; k < spc && sIdx < sampleCount; k++) {
        sampleOffsets[sIdx] = curOff;
        curOff += sampleSizes[sIdx];
        sIdx++;
      }
    }
    if (sIdx < sampleCount) continue;

    // 5. Parse stts -> DTS and sample durations
    const stts = findChild(stblChildren, 'stts');
    if (!stts || stts.dataStart + 8 > stts.end) continue;
    const sttsCount = view.getUint32(stts.dataStart + 4);
    const sampleDts = new Float64Array(sampleCount);
    const sampleDurs = new Uint32Array(sampleCount);
    let dtsAcc = 0;
    let dIdx = 0;
    for (let i = 0; i < sttsCount && dIdx < sampleCount; i++) {
      const p = stts.dataStart + 8 + i * 8;
      const runCount = view.getUint32(p);
      const delta = view.getUint32(p + 4);
      for (let k = 0; k < runCount && dIdx < sampleCount; k++) {
        sampleDts[dIdx] = dtsAcc;
        sampleDurs[dIdx] = delta;
        dtsAcc += delta;
        dIdx++;
      }
    }

    // 6. Parse ctts (optional composition time offsets for B-frames)
    const ctts = findChild(stblChildren, 'ctts');
    const sampleCts = new Int32Array(sampleCount);
    let hasBFrames = false;
    if (ctts && ctts.dataStart + 8 <= ctts.end) {
      const cttsCount = view.getUint32(ctts.dataStart + 4);
      let cIdx = 0;
      for (let i = 0; i < cttsCount && cIdx < sampleCount; i++) {
        const p = ctts.dataStart + 8 + i * 8;
        if (p + 8 > ctts.end) break;
        const runCount = view.getUint32(p);
        // Use signed int32 for both v0 and v1: standard v0 values are well under 2^31,
        // while QuickTime MOV files frequently store negative composition offsets in v0.
        const offset = view.getInt32(p + 4);
        if (offset !== 0) hasBFrames = true;
        for (let k = 0; k < runCount && cIdx < sampleCount; k++) {
          sampleCts[cIdx] = offset;
          cIdx++;
        }
      }
    }

    // 7. Parse stss (sync / keyframe table; if omitted, all samples are keyframes)
    const stss = findChild(stblChildren, 'stss');
    const keyframeFlags = new Uint8Array(sampleCount);
    if (stss && stss.dataStart + 8 <= stss.end) {
      const kCount = view.getUint32(stss.dataStart + 4);
      for (let i = 0; i < kCount; i++) {
        const sampleOneBased = view.getUint32(stss.dataStart + 8 + i * 4);
        if (sampleOneBased >= 1 && sampleOneBased <= sampleCount) {
          keyframeFlags[sampleOneBased - 1] = 1;
        }
      }
      // Guarantee sample 0 is marked keyframe if stss omitted it
      keyframeFlags[0] = 1;
    } else {
      keyframeFlags.fill(1);
    }

    // Compute baseline PTS normalization so first presented frame aligns cleanly with media 0.0s
    let minRawPts = Infinity;
    for (let i = 0; i < sampleCount; i++) {
      const rawPts = sampleDts[i] + sampleCts[i];
      if (rawPts < minRawPts) minRawPts = rawPts;
    }
    const ptsOriginUnits = editMediaTimeUnits > 0 ? editMediaTimeUnits : minRawPts;

    const samples: Mp4Sample[] = new Array(sampleCount);
    const prevKeyframeIdx = new Int32Array(sampleCount);
    let lastKey = 0;
    for (let i = 0; i < sampleCount; i++) {
      if (keyframeFlags[i]) lastKey = i;
      prevKeyframeIdx[i] = lastKey;

      const dtsSec = sampleDts[i] / timescale;
      const ptsSec = Math.max(0, (sampleDts[i] + sampleCts[i] - ptsOriginUnits) / timescale + editEmptyDelaySec);
      const durSec = Math.max(1 / 240, sampleDurs[i] / timescale);

      samples[i] = {
        index: i,
        offset: sampleOffsets[i],
        size: sampleSizes[i],
        dtsSec,
        ptsSec,
        ptsUs: Math.round(ptsSec * 1_000_000),
        durationUs: Math.max(1000, Math.round(durSec * 1_000_000)),
        isKeyframe: keyframeFlags[i] === 1,
      };
    }

    const order = Array.from({ length: sampleCount }, (_, i) => i);
    if (hasBFrames) {
      order.sort((a, b) => samples[a].ptsSec - samples[b].ptsSec || a - b);
    }
    const ptsOrder = new Int32Array(order);
    const lastSample = samples[ptsOrder[sampleCount - 1]];
    const durationSec = Math.max(
      mediaDurUnits / timescale,
      lastSample ? lastSample.ptsSec + lastSample.durationUs / 1_000_000 : 0
    );

    return {
      codec,
      codedWidth,
      codedHeight,
      description,
      timescale,
      durationSec,
      rotationDegrees,
      hasBFrames,
      samples,
      ptsOrder,
      prevKeyframeIdx,
    };
  }

  return null;
}

/**
 * Streams top-level ISO-BMFF box headers from a Blob/File (never loading `mdat` into memory)
 * and parses the `moov` box into a complete video sample index.
 */
export async function parseMp4VideoTrackFromBlob(blob: Blob): Promise<Mp4VideoTrackInfo | null> {
  const totalSize = blob.size;
  if (totalSize < 24) return null;

  let pos = 0;
  let steps = 0;
  while (pos + 8 <= totalSize && steps < 128) {
    steps++;
    const hdrBuf = await blob.slice(pos, Math.min(totalSize, pos + 16)).arrayBuffer();
    if (hdrBuf.byteLength < 8) break;
    const view = new DataView(hdrBuf);
    let boxSize = view.getUint32(0);
    const type = readAscii(view, 4, 4);
    let hdrSize = 8;
    if (boxSize === 1) {
      if (hdrBuf.byteLength < 16) break;
      boxSize = readUint64(view, 8);
      hdrSize = 16;
    } else if (boxSize === 0) {
      boxSize = totalSize - pos;
    }
    if (boxSize < hdrSize || pos + boxSize > totalSize) break;

    if (type === 'moov') {
      // Safety cap: avoid parsing pathological >64 MB moov headers
      if (boxSize - hdrSize > 64 * 1024 * 1024) return null;
      const moovBuf = await blob.slice(pos + hdrSize, pos + boxSize).arrayBuffer();
      return parseMp4MoovBuffer(moovBuf);
    }
    pos += boxSize;
  }

  return null;
}

/**
 * Binary-searches `ptsOrder` for the decode-order sample index whose PTS is the
 * greatest timestamp `<= targetSec + epsilon`, matching deterministic NLE hold-last-frame rules.
 */
export function findSampleIndexForTime(track: Mp4VideoTrackInfo, targetSec: number): number {
  const order = track.ptsOrder;
  const n = order.length;
  if (n === 0) return 0;

  const eps = 0.0005;
  if (targetSec <= track.samples[order[0]].ptsSec + eps) {
    return order[0];
  }
  if (targetSec >= track.samples[order[n - 1]].ptsSec - eps) {
    return order[n - 1];
  }

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (track.samples[order[mid]].ptsSec <= targetSec + eps) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return order[lo];
}
