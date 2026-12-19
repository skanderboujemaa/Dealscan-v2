// RE08: offline candidate only. No network, no production dependency.
const MAX_PIXELS = 32_000_000;
const MAX_BYTES = 15 * 1024 * 1024;
function targetSize(width, height) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || width * height > MAX_PIXELS) return null;
  // Keep at least 1400 pixels across the short side; never cut a long receipt.
  const ratio = Math.min(1, Math.max(1400 / Math.min(width, height), 2400 / Math.max(width, height)));
  return { width: Math.round(width * ratio), height: Math.round(height * ratio) };
}
async function prepareCandidate(original, sharp) {
  if (!Buffer.isBuffer(original) || !original.length || original.length > MAX_BYTES) throw new Error('Invalid image size');
  let meta;
  try { meta = await sharp(original, { limitInputPixels: MAX_PIXELS, failOn: 'warning' }).metadata(); }
  catch { return { bytes: original, changed: false, reason: 'decode_failed' }; }
  if (!['jpeg','png','webp'].includes(meta.format) || (meta.pages ?? 1) !== 1 || meta.hasAlpha) return { bytes: original, changed: false, reason: 'unsupported_or_alpha' };
  const rotated = [5,6,7,8].includes(meta.orientation);
  const w = rotated ? meta.height : meta.width, h = rotated ? meta.width : meta.height;
  const target = targetSize(w,h);
  if (!target || (target.width === w && target.height === h)) return { bytes: original, changed: false, reason: 'preserve_resolution' };
  try {
    const candidate = await sharp(original, {limitInputPixels: MAX_PIXELS, failOn:'warning'}).rotate().resize(target.width,target.height,{fit:'inside',withoutEnlargement:true}).jpeg({quality:94,chromaSubsampling:'4:4:4'}).toBuffer();
    if (candidate.length >= original.length * .85) return {bytes:original,changed:false,reason:'insufficient_savings'};
    return {bytes:candidate,changed:true,mimeType:'image/jpeg',width:target.width,height:target.height,reason:'candidate_requires_ocr_validation'};
  } catch { return {bytes:original,changed:false,reason:'transform_failed'}; }
}
module.exports={targetSize,prepareCandidate};
