"""Independent wdos raw-DEFLATE/CRC fixtures. Python zlib/zipfile verify valid cases."""
import argparse
import base64
import io
import json
from pathlib import Path
import struct
import zipfile
import zlib

LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
               35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
LENGTH_EXTRA = [0] * 8 + [1] * 4 + [2] * 4 + [3] * 4 + [4] * 4 + [5] * 4 + [0]
DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
             257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193,
             12289, 16385, 24577]
DIST_EXTRA = [0] * 4 + [i for i in range(1, 14) for _ in range(2)]
ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]


class Bits:
    def __init__(self):
        self.bits = []

    def put(self, value, count):
        self.bits.extend((value >> i) & 1 for i in range(count))

    def code(self, value, count):
        self.bits.extend((value >> i) & 1 for i in range(count - 1, -1, -1))

    def align(self):
        self.bits.extend([0] * (-len(self.bits) % 8))

    def finish(self):
        self.align()
        return bytes(sum(self.bits[at + i] << i for i in range(8))
                     for at in range(0, len(self.bits), 8))


def canonical(lengths):
    counts = [lengths.count(i) for i in range(16)]
    counts[0] = 0
    next_code, code = [0] * 16, 0
    for length in range(1, 16):
        code = (code + counts[length - 1]) << 1
        next_code[length] = code
    result = {}
    for symbol, length in enumerate(lengths):
        if length:
            result[symbol] = (next_code[length], length)
            next_code[length] += 1
    return result


FIXED = canonical([8] * 144 + [9] * 112 + [7] * 24 + [8] * 8)
DIST = canonical([5] * 32)


def symbol(bits, codes, value):
    bits.code(*codes[value])


def match(bits, length, distance):
    for index in range(28, -1, -1):
        if length >= LENGTH_BASE[index]:
            symbol(bits, FIXED, index + 257)
            bits.put(length - LENGTH_BASE[index], LENGTH_EXTRA[index])
            break
    for index in range(29, -1, -1):
        if distance >= DIST_BASE[index]:
            symbol(bits, DIST, index)
            bits.put(distance - DIST_BASE[index], DIST_EXTRA[index])
            break


def fixed(payload=b"", matches=()):
    bits = Bits()
    bits.put(1, 1); bits.put(1, 2)
    for byte in payload:
        symbol(bits, FIXED, byte)
    for length, distance in matches:
        match(bits, length, distance)
    symbol(bits, FIXED, 256)
    return bits.finish()


def dynamic(lit, dist, body):
    bits = Bits()
    bits.put(1, 1); bits.put(2, 2)
    bits.put(len(lit) - 257, 5); bits.put(len(dist) - 1, 5)
    codes = [0] * 19
    values = set(lit + dist)
    if values == {0, 1}:
        codes[0] = codes[1] = 1
    else:
        assert values <= {0, 1, 2}
        codes[0], codes[1], codes[2] = 1, 2, 2
    count = max(4, max(ORDER.index(i) + 1 for i, length in enumerate(codes) if length))
    bits.put(count - 4, 4)
    for i in ORDER[:count]:
        bits.put(codes[i], 3)
    code = canonical(codes)
    for length in lit + dist:
        symbol(bits, code, length)
    for kind, value in body:
        symbol(bits, canonical(lit) if kind == "lit" else canonical(dist), value)
    return bits.finish()


def container(raw, expected, method=8, crc=None, size=None):
    name = b"data.bin"
    crc = zlib.crc32(expected) if crc is None else crc
    size = len(expected) if size is None else size
    local = struct.pack("<4s5H3I2H", b"PK\x03\x04", 20, 0, 0, 0, 0, crc,
                        len(raw), size, len(name), 0) + name + raw
    central = struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 20, 20, 0, 0, 0, 0,
                          crc, len(raw), size, len(name), 0, 0, 0, 0, 0, 0) + name
    end = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, 1, 1, len(central), len(local), 0)
    # method lives at local+8 and central+10.
    result = bytearray(local + central + end)
    struct.pack_into("<H", result, 8, method)
    struct.pack_into("<H", result, len(local) + 10, method)
    return bytes(result)


def fixtures():
    valid, invalid = [], []
    def case(name, raw, expected=b"", *, error=None, method=8, crc=None, size=None):
        archive = container(raw, expected, method, crc, size)
        if error is None:
            if method == 8:
                assert zlib.decompress(raw, -15) == expected, name
            with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
                assert zipped.read("data.bin") == expected, name
        record = {"name": name, "archive": base64.b64encode(archive).decode(),
                  "expected": base64.b64encode(expected).decode(),
                  "crc": zlib.crc32(expected), "error": error}
        (invalid if error else valid).append(record)

    case("stored-octets", bytes(range(256)), bytes(range(256)), method=0)
    case("empty-stored", b"", b"", method=0)
    owned = b"\x00" * 4096 + b"\x01" * 4096 + b"\x02" * 808
    case("owned-chunks", owned, owned, method=0)
    case("fixed-literals", fixed(bytes(range(256))), bytes(range(256)))
    padded = bytearray(fixed()); padded[-1] |= 252
    case("nonzero-final-padding", bytes(padded), b"")
    case("fixed-overlap", fixed(b"A", [(258, 1)]), b"A" * 259)
    history = bytes(i % 251 for i in range(32768))
    case("distance-32768", fixed(history, [(3, 32768)]), history + history[:3])
    ring = b"abcde" * 14000
    compressor = zlib.compressobj(6, zlib.DEFLATED, -15)
    case("dynamic-ring-wrap", compressor.compress(ring) + compressor.flush(), ring)
    bits = Bits(); bits.put(1, 1); bits.put(0, 2); bits.align()
    bits.put(65535, 16); bits.put(0, 16)
    for byte in bytes(i % 256 for i in range(65535)):
        bits.put(byte, 8)
    case("deflate-stored-max", bits.finish(), bytes(i % 256 for i in range(65535)))
    bits = Bits(); bits.put(0, 1); bits.put(0, 2); bits.align()
    bits.put(4, 16); bits.put(65531, 16)
    for byte in b"AAAA": bits.put(byte, 8)
    bits.put(1, 1); bits.put(1, 2); match(bits, 64, 1); symbol(bits, FIXED, 256)
    case("mixed-block-history", bits.finish(), b"A" * 68)
    lit = [0] * 257; lit[256] = 1
    case("singleton-empty", dynamic(lit, [0], [("lit", 256)]), b"")
    lit = [0] * 258; lit[65], lit[256], lit[257] = 1, 2, 2
    body = [("lit", 65), ("lit", 257), ("dist", 0), ("lit", 256)]
    case("singleton-distance", dynamic(lit, [1], body), b"AAAA")
    # Explicitly exercise all code-length repeats in a complete dynamic tree.
    bits = Bits(); bits.put(1, 1); bits.put(2, 2)
    bits.put(0, 5); bits.put(0, 5); bits.put(14, 4)
    lengths = [0] * 19
    lengths[0] = lengths[1] = 2
    for i in (3, 16, 17, 18): lengths[i] = 3
    for i in ORDER[:18]: bits.put(lengths[i], 3)
    codes = canonical(lengths)
    symbol(bits, codes, 18); bits.put(54, 7)  # 65 zero lengths
    symbol(bits, codes, 3)
    symbol(bits, codes, 16); bits.put(3, 2)   # six copies of length 3
    symbol(bits, codes, 17); bits.put(7, 3)   # ten zero lengths
    symbol(bits, codes, 18); bits.put(127, 7)
    symbol(bits, codes, 18); bits.put(25, 7)  # 138 + 36 more zeros
    symbol(bits, codes, 3); symbol(bits, codes, 1)
    literals = [0] * 257
    for i in range(65, 72): literals[i] = 3
    literals[256] = 3
    for i in (65, 66, 67, 256): symbol(bits, canonical(literals), i)
    case("dynamic-all-repeats", bits.finish(), b"ABC")

    case("crc-mismatch", bytes(range(256)) * 36, bytes(range(256)) * 36, method=0, crc=1, error="CRC-32 mismatch")
    case("size-small", fixed(b"A"), b"A", size=0, error="exceeds declared")
    case("size-large", fixed(b"A"), b"A", size=2, error="expanded size mismatch")
    case("excess-compressed", fixed() + b"\x00", b"", error="excess bytes")
    case("zlib-wrapper", zlib.compress(b"hello"), b"hello", error="unzip:")
    case("gzip-wrapper", zlib.compress(b"hello", wbits=31), b"hello", error="unzip:")
    bits = Bits(); bits.put(1, 1); bits.put(3, 2)
    case("reserved-block", bits.finish(), error="reserved DEFLATE block")
    bits = Bits(); bits.put(1, 1); bits.put(0, 2); bits.align(); bits.put(5, 16); bits.put(65535, 16)
    case("bad-stored-length", bits.finish(), error="stored DEFLATE length")
    bits = Bits(); bits.put(1, 1); bits.put(1, 2); symbol(bits, FIXED, 65)
    case("truncated-fixed", bits.finish(), b"A", error="truncated DEFLATE")
    bits = Bits(); bits.put(1, 1); bits.put(2, 2)
    case("truncated-dynamic", bits.finish(), error="truncated DEFLATE")
    bits = Bits(); bits.put(1, 1); bits.put(1, 2); symbol(bits, FIXED, 286)
    case("reserved-length", bits.finish(), error="reserved DEFLATE length")
    bits = Bits(); bits.put(1, 1); bits.put(1, 2); symbol(bits, FIXED, 257); symbol(bits, DIST, 30)
    case("reserved-distance", bits.finish(), b"xxx", error="reserved DEFLATE distance")
    case("no-history", fixed(b"", [(3, 1)]), b"xxx", error="invalid DEFLATE distance")
    case("short-history", fixed(b"A", [(3, 2)]), b"AAAA", error="invalid DEFLATE distance")
    case("empty-distance-used", dynamic(lit, [0], [("lit", 65), ("lit", 257)]),
         b"AAAA", error="empty distance tree")
    missing = [0] * 257; missing[0] = 1
    case("missing-end-symbol", dynamic(missing, [1], []), error="missing Huffman end")
    for name, lengths, error in [
        ("oversubscribed-codes", [1, 1, 0, 1], "oversubscribed"),
        ("incomplete-codes", [0, 0, 0, 1], "incomplete"),
    ]:
        bits = Bits(); bits.put(1, 1); bits.put(2, 2)
        bits.put(0, 5); bits.put(0, 5); bits.put(0, 4)
        for length in lengths: bits.put(length, 3)
        case(name, bits.finish(), error=error)
    for name, repeated, extra, error in [
        ("repeat-before-first", 16, 0, "repeat before first"),
        ("repeat-overrun", 18, 127, "repeat overrun"),
    ]:
        bits = Bits(); bits.put(1, 1); bits.put(2, 2)
        bits.put(0, 5); bits.put(0, 5); bits.put(0, 4)
        lengths = [0] * 19; lengths[0] = lengths[repeated] = 1
        for i in ORDER[:4]: bits.put(lengths[i], 3)
        for _ in range(1 if repeated == 16 else 2):
            symbol(bits, canonical(lengths), repeated); bits.put(extra, 2 if repeated == 16 else 7)
        case(name, bits.finish(), error=error)
    bits = Bits(); bits.put(1, 1); bits.put(2, 2); bits.put(31, 5); bits.put(0, 5); bits.put(0, 4)
    case("reserved-alphabet", bits.finish(), error="reserved literal alphabet")
    crc = [{"bytes": base64.b64encode(data).decode(), "crc": zlib.crc32(data)}
           for data in [b"", b"123456789", bytes(range(256)), b"a" * 4097]]
    return {"schema": 1, "valid": valid, "invalid": invalid, "crc": crc}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    target = Path(__file__).with_name("payload-fixtures.json")
    text = json.dumps(fixtures(), indent=2) + "\n"
    if args.check:
        if not target.exists() or target.read_text() != text:
            raise SystemExit("Payload fixtures are stale; run make-payload-fixtures.py")
        print("ZIP payload fixtures are current")
    else:
        target.write_text(text)
        print(f"Wrote {target.name}")


if __name__ == "__main__":
    main()
