"""Independent wdos ZIP inventory fixtures: Python zipfile/struct, no network.

Run from any directory. --check verifies committed generated JSON unchanged.
"""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import struct
import zipfile
import zlib


class ForwardOutput(io.BytesIO):
    def seekable(self):
        return False

    def seek(self, *args):
        raise io.UnsupportedOperation("forward-only")


def make(entries, *, descriptor=False, comment=b"", prefix=b""):
    output = ForwardOutput() if descriptor else io.BytesIO()
    output.write(prefix)
    with zipfile.ZipFile(output, "w") as archive:
        for name, payload, method in entries:
            info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = method
            info.create_system = 3
            info.external_attr = (0o40755 if name.endswith("/") else 0o100644) << 16
            if name.endswith("/"):
                info.external_attr |= 16
            archive.writestr(info, payload)
        archive.comment = comment
    return output.getvalue()


def eocd(data):
    # Generated fixtures have no signature in comments unless stated.
    return data.rfind(b"PK\x05\x06")


def central_records(data):
    end = eocd(data)
    at = struct.unpack_from("<I", data, end + 16)[0]
    count = struct.unpack_from("<H", data, end + 10)[0]
    records = []
    for _ in range(count):
        assert data[at:at + 4] == b"PK\x01\x02"
        names, extras, comments = struct.unpack_from("<HHH", data, at + 28)
        length = 46 + names + extras + comments
        records.append((at, length))
        at += length
    return records


def oracle(name, data, *, payload_check=True):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if payload_check:
            infos = archive.infolist()
            if (len(infos) > 4096 or sum(info.file_size for info in infos) > 256 * 1024 * 1024
                    or any(info.file_size > 64 * 1024 * 1024 for info in infos)):
                raise ValueError("Independent oracle metadata limits exceeded")
            assert archive.testzip() is None, name
        infos = sorted(archive.infolist(), key=lambda info: info.header_offset)
        entries = []
        for index, info in enumerate(infos):
            offset = info.header_offset
            names, extras = struct.unpack_from("<HH", data, offset + 26)
            payload = offset + 30 + names + extras
            boundary = infos[index + 1].header_offset if index + 1 < len(infos) else archive.start_dir
            entries.append({
                "name": info.filename, "flags": info.flag_bits, "method": info.compress_type,
                "crc": info.CRC, "compressed": info.compress_size, "size": info.file_size,
                "offset": offset, "data_offset": payload, "end": boundary,
                "descriptor": boundary - payload - info.compress_size,
                "attributes": info.external_attr,
                "made": info.create_system * 256 + info.create_version,
                "needed": info.extract_version,
                "payload": base64.b64encode(
                    archive.read(info) if payload_check else
                    (data[payload:payload + info.compress_size] if info.compress_type == 0 else
                     zlib.decompress(data[payload:payload + info.compress_size], -15))
                ).decode(),
            })
        return {
            "name": name, "archive": base64.b64encode(data).decode(),
            "size": len(data), "central_offset": archive.start_dir,
            "central_size": struct.unpack_from("<I", data, eocd(data) + 12)[0]
            if b"PK\x05\x06" not in archive.comment else len(data) - len(archive.comment) - 22 - archive.start_dir,
            "comment": base64.b64encode(archive.comment).decode(), "entries": entries,
            "payload_checked": payload_check,
        }


def fixtures():
    valid, invalid = [], []
    def good(name, data, **options):
        valid.append(oracle(name, data, **options))

    def bad(name, data, error):
        invalid.append({"name": name, "archive": base64.b64encode(data).decode(), "error": error})

    stored = make([("binary.bin", bytes(range(256)), zipfile.ZIP_STORED)])
    multiple = make([("dir/", b"", 0), ("dir/text.txt", b"hello\n" * 500, 8),
                     ("second.bin", b"PK\x03\x04PK\x07\x08\x00\x80\xff", 0)])
    signed = make([("stream.bin", bytes(range(256)) * 4, 8)], descriptor=True)
    empty = make([])
    good("empty", empty)
    good("stored-octets", stored)
    good("short-read", stored)
    good("multiple", multiple)
    good("signed-descriptor", signed)
    good("opaque-comment", make([], comment=b"\x00\x80\xffPK\x03\x04\x00"))
    good("long-comment", make([], comment=b"x" * 65535))
    good("long-comment-with-entry", make([("x", b"x", 0)], comment=b"x" * 65535))
    # A false EOCD signature in a real comment must not mask the real directory.
    fake_end = struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, 1, 1, 0, 0, 0)
    # Python's reader itself trusts the last signature in a comment. Obtain
    # independent entry metadata before substituting an equal-length comment.
    fake_case = oracle("false-end-in-comment", make([("x", b"x", 0)], comment=b"x" * len(fake_end)))
    fake_case["archive"] = base64.b64encode(make([("x", b"x", 0)], comment=fake_end)).decode()
    fake_case["comment"] = base64.b64encode(fake_end).decode()
    fake_case["oracle_note"] = "Payload checked before equal-length comment substitution."
    valid.append(fake_case)
    plausible = make([("x", b"x", 0)], comment=b"x" * 22)
    real_end = eocd(plausible)
    directory = struct.unpack_from("<I", plausible, real_end + 16)[0]
    fake = struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, 1, 1,
                       real_end + 22 - directory, directory, 0)
    plausible_case = oracle("plausible-false-end", plausible)
    plausible_case["archive"] = base64.b64encode(plausible[:-22] + fake).decode()
    plausible_case["comment"] = base64.b64encode(fake).decode()
    plausible_case["oracle_note"] = "Payload checked before equal-length comment substitution."
    valid.append(plausible_case)
    data = bytearray(stored)
    struct.pack_into("<H", data, central_records(data)[0][0] + 8, 2048)
    struct.pack_into("<H", data, 6, 2048)
    good("ascii-utf8-flag", bytes(data))

    record = central_records(signed)[0][0]
    compressed = struct.unpack_from("<I", signed, record + 20)[0]
    name_len, extra_len = struct.unpack_from("<HH", signed, 26)
    descriptor = 30 + name_len + extra_len + compressed
    assert signed[descriptor:descriptor + 4] == b"PK\x07\x08"
    unsigned = bytearray(signed[:descriptor] + signed[descriptor + 4:])
    struct.pack_into("<I", unsigned, eocd(unsigned) + 16, record - 4)
    good("unsigned-descriptor", bytes(unsigned))

    # Reverse central order; inventory/extraction ordering must use local offsets.
    records = central_records(multiple)
    reordered = bytearray(multiple)
    directory = b"".join(multiple[at:at + length] for at, length in reversed(records))
    start = records[0][0]
    reordered[start:start + len(directory)] = directory
    good("reverse-central-order", bytes(reordered))

    # CRC equal to the descriptor signature: extent, not magic-byte guessing,
    # distinguishes an unsigned descriptor. Payload CRC checking is phase 3.
    magic = bytearray(unsigned)
    struct.pack_into("<I", magic, central_records(magic)[0][0] + 16, 0x08074B50)
    struct.pack_into("<I", magic, descriptor, 0x08074B50)
    good("unsigned-crc-is-signature", bytes(magic), payload_check=False)

    bad("no-end", stored[:-22], "end-of-central-directory")
    bad("trailing-data", stored + b"junk", "end-of-central-directory")
    bad("prepended-data", make([("x", b"x", 0)], prefix=b"stub"), "prepended")
    data = bytearray(stored); end = eocd(data)
    struct.pack_into("<H", data, end + 4, 1)
    bad("multi-volume", bytes(data), "multi-volume")
    data = bytearray(stored); struct.pack_into("<H", data, eocd(data) + 10, 65535)
    bad("zip64-count", bytes(data), "ZIP64")
    data = bytearray(stored); struct.pack_into("<I", data, eocd(data) + 16, 0xFFFFFFFF)
    bad("zip64-offset", bytes(data), "ZIP64")
    long_end = make([], comment=b"x" * 65535)
    locator = struct.pack("<4sIQI", b"PK\x06\x07", 0, 0, 1)
    bad("zip64-locator-long-comment", locator + long_end, "ZIP64")
    data = bytearray(stored); struct.pack_into("<I", data, eocd(data) + 12, 1)
    bad("directory-extent", bytes(data), "central-directory extent")
    data = bytearray(multiple); struct.pack_into("<H", data, eocd(data) + 8, 1)
    struct.pack_into("<H", data, eocd(data) + 10, 1)
    bad("directory-count", bytes(data), "count/size mismatch")
    cd = central_records(stored)[0][0]
    data = bytearray(stored); data[cd] = 0
    bad("central-signature", bytes(data), "central header signature")
    data = bytearray(stored); data[0] = 0
    bad("local-signature", bytes(data), "local header signature")
    data = bytearray(stored); data[30] = ord("X")
    bad("local-name", bytes(data), "name mismatch")
    data = bytearray(stored); struct.pack_into("<H", data, 8, 8)
    bad("local-method", bytes(data), "header mismatch")
    data = bytearray(stored); struct.pack_into("<I", data, 14, 123)
    bad("local-crc", bytes(data), "size or CRC mismatch")
    data = bytearray(stored); struct.pack_into("<H", data, 6, 2048)
    bad("local-flags", bytes(data), "header mismatch")
    data = bytearray(stored); struct.pack_into("<H", data, 4, 10)
    bad("local-version", bytes(data), "header mismatch")
    data = bytearray(signed)
    struct.pack_into("<H", data, central_records(data)[0][0] + 6, 10)
    struct.pack_into("<H", data, 4, 10)
    bad("deflate-version", bytes(data), "invalid version")
    data = bytearray(stored); struct.pack_into("<I", data, cd + 24, 257)
    struct.pack_into("<I", data, 22, 257)
    bad("stored-sizes", bytes(data), "stored entry sizes")
    data = bytearray(stored); struct.pack_into("<H", data, cd + 34, 1)
    bad("central-disk", bytes(data), "multi-volume")
    data = bytearray(stored); struct.pack_into("<H", data, cd + 30, 65535)
    bad("variable-extent", bytes(data), "outside directory extent")
    data = bytearray(stored); struct.pack_into("<I", data, cd + 20, 999999)
    struct.pack_into("<I", data, 18, 999999)
    struct.pack_into("<I", data, cd + 24, 999999)
    struct.pack_into("<I", data, 22, 999999)
    bad("payload-overlap", bytes(data), "entry payload")
    data = bytearray(multiple); records = central_records(data)
    struct.pack_into("<I", data, records[1][0] + 42, 0)
    bad("duplicate-local-offset", bytes(data), "local entries")
    data = bytearray(signed); data[descriptor] = 0
    bad("descriptor-signature", bytes(data), "descriptor signature")
    data = bytearray(unsigned); struct.pack_into("<I", data, descriptor, 0)
    bad("descriptor-crc", bytes(data), "descriptor metadata")
    data = bytearray(unsigned); struct.pack_into("<I", data, descriptor + 4, 0)
    bad("descriptor-size", bytes(data), "descriptor metadata")
    for name, flags, method, error in [
        ("encrypted", 1, 0, "encrypted"), ("strong-encrypted", 64, 0, "encrypted"),
        ("unsupported-flags", 16, 0, "flags"), ("unsupported-method", 0, 12, "compression method"),
        ("stored-deflate-flags", 2, 0, "deflate flags"),
    ]:
        data = bytearray(stored)
        struct.pack_into("<H", data, cd + 8, flags)
        struct.pack_into("<H", data, cd + 10, method)
        bad(name, bytes(data), error)
    bad("non-ascii-name", make([("caf\u00e9", b"x", 0)]), "non-ASCII")
    bad("name-limit", make([("x" * 1025, b"x", 0)]), "name length")
    data = bytearray(stored); struct.pack_into("<H", data, cd + 28, 0)
    bad("empty-name", bytes(data), "name length")
    crowded = b"".join(struct.pack("<4sHHHHIIH", b"PK\x05\x06", 0, 0, 1, 1, 0, 0,
                                  (8 - i) * 22) for i in range(9))
    bad("candidate-limit", make([("x", b"x", 0)], comment=crowded), "too many end-record candidates")
    # Malformed/unsupported extras, independently generated through ZipInfo.
    for name, extra, error in [
        ("truncated-extra", b"\x34\x12\x05\x00x", "truncated integer field"),
        ("zip64-extra", b"\x01\x00\x00\x00", "ZIP64"),
        ("aes-extra", b"\x01\x99\x00\x00", "AES"),
    ]:
        output = io.BytesIO()
        info = zipfile.ZipInfo("x", date_time=(2020, 1, 1, 0, 0, 0))
        info.extra = extra
        with zipfile.ZipFile(output, "w") as archive:
            archive.writestr(info, b"x")
        bad(name, output.getvalue(), error)
    return {"schema": 1, "valid": valid, "invalid": invalid}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--inspect", type=Path, help="emit an independent oracle for a local archive")
    parser.add_argument("--member", help="wrap one unchanged compressed member for focused codec tests")
    args = parser.parse_args()
    if args.member and not args.inspect:
        parser.error("--member requires --inspect")
    if args.inspect:
        if args.check:
            parser.error("--check and --inspect cannot be combined")
        if args.inspect.stat().st_size > 64 * 1024 * 1024:
            raise SystemExit("Independent oracle archive limit: 64 MiB")
        data = args.inspect.read_bytes()
        original = data
        original_entries = None
        if args.member:
            # Codec-only fixture: preserve the exact compressed bytes/CRC, but
            # replace the container with an ordinary one-member ZIP. This does
            # not claim to validate the original archive's full extraction.
            with zipfile.ZipFile(io.BytesIO(original)) as archive:
                original_entries = len(archive.infolist())
                info = archive.getinfo(args.member)
                archive.read(info)  # independently check this member's CRC
                names, extras = struct.unpack_from("<HH", original, info.header_offset + 26)
                at = info.header_offset + 30 + names + extras
                raw = original[at:at + info.compress_size]
                name = info.filename.encode("utf-8" if info.flag_bits & 2048 else "cp437")
                flags = info.flag_bits & ~8
                local = struct.pack("<4s5H3I2H", b"PK\x03\x04", 20, flags, info.compress_type, 0, 0,
                                    info.CRC, len(raw), info.file_size, len(name), 0) + name + raw
                central = struct.pack("<4s6H3I5H2I", b"PK\x01\x02", 20, 20, flags, info.compress_type, 0, 0,
                                      info.CRC, len(raw), info.file_size, len(name), 0, 0, 0, 0, info.external_attr, 0) + name
                data = local + central + struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, 1, 1,
                                                     len(central), len(local), 0)
        result = oracle("real-archive", data)
        result["sha256"] = hashlib.sha256(original).hexdigest()
        if args.member:
            result["member"] = args.member
            result["original_entries"] = original_entries
        print(json.dumps(result))
        return
    target = Path(__file__).with_name("inventory-fixtures.json")
    text = json.dumps(fixtures(), indent=2, ensure_ascii=True) + "\n"
    if args.check:
        if not target.exists() or target.read_text() != text:
            raise SystemExit("ZIP inventory fixtures are stale; run make-fixtures.py")
        print("ZIP inventory fixtures are current")
    else:
        target.write_text(text)
        print(f"Wrote {target.name}")


if __name__ == "__main__":
    main()
