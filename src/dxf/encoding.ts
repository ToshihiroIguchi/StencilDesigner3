// Text decoding for DXF files. R2007+ files are UTF-8; older files use the
// code page named in $DWGCODEPAGE, which R2007+ files may also declare. Strict
// UTF-8 is therefore tried first: legacy multi-byte text is practically never
// valid UTF-8.

const CODEPAGES: Record<string, string> = {
  '874': 'windows-874',
  '932': 'shift_jis',
  '936': 'gbk',
  '949': 'euc-kr',
  '950': 'big5',
  '1250': 'windows-1250',
  '1251': 'windows-1251',
  '1252': 'windows-1252',
  '1253': 'windows-1253',
  '1254': 'windows-1254',
  '1255': 'windows-1255',
  '1256': 'windows-1256',
  '1257': 'windows-1257',
  '1258': 'windows-1258',
};

/** Returns the TextDecoder label for the file's $DWGCODEPAGE (Shift-JIS if unknown). */
export function dxfFallbackEncoding(bytes: Uint8Array): string {
  const header = new TextDecoder('windows-1252').decode(bytes.subarray(0, 65536));
  const match = /\$DWGCODEPAGE\s*\n\s*3\s*\n\s*(?:ANSI_|DOS)(\d+)/i.exec(header);
  return (match && CODEPAGES[match[1]]) || 'shift_jis';
}

/** Decodes the bytes of a DXF file into text. */
export function decodeDxf(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(dxfFallbackEncoding(bytes)).decode(bytes);
  }
}
