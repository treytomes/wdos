"""Independent wdos safe/unsafe tree ZIPs. No fixture is extracted onto the host."""
import argparse
import base64
import io
import json
from pathlib import Path
import warnings
import zipfile


def archive(entries):
    stream = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # deliberate duplicate entries
        with zipfile.ZipFile(stream, "w") as zipped:
            for name, data, mode in entries:
                info = zipfile.ZipInfo(name, date_time=(2020, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = mode << 16
                if mode & 0xF000 == 0x4000:
                    info.external_attr |= 16
                info.compress_type = zipfile.ZIP_DEFLATED
                zipped.writestr(info, data)
    return stream.getvalue()


def fixtures():
    regular, directory = 0o100644, 0o40755
    good = [
        ("tree", [("dir/", b"", directory), ("dir/a.bin", bytes(range(256)), regular),
                  ("implicit/utf8.txt", "caf\u00e9\n".encode(), regular), ("empty", b"", regular),
                  (".hidden/x", b"hidden", regular), ("~literal", b"literal", regular),
                  ("exec.sh", b"echo not executed\n", 0o100755)]),
        ("late-directory", [("a/b.txt", b"yes", regular), ("a/", b"", directory)]),
        ("attribute-directory", [("folder", b"", directory), ("folder/data", b"data", regular)]),
    ]
    valid = [{"name": name, "archive": base64.b64encode(archive(entries)).decode(),
              "entries": [{"name": path.rstrip("/"), "directory": mode & 0xF000 == 0x4000,
                           "payload": base64.b64encode(data).decode()}
                          for path, data, mode in entries]} for name, entries in good]
    bad = []
    def reject(name, entries, error):
        bad.append({"name": name, "archive": base64.b64encode(archive(entries)).decode(), "error": error})
    for i, path in enumerate(["../outside", "a/../outside", "a/./b", "a//b", "/outside",
                              "C:/outside", "a\\outside", "//server/share", "CON.txt", "nul",
                              "COM1.dat", "LPT9", "trailing.", "trailing ", ".wdos-unzip-incomplete"]):
        reject(f"unsafe-{i}", [(path, b"bad", regular)], "unzip:")
    reject("duplicate", [("same", b"a", regular), ("same", b"b", regular)], "duplicate")
    reject("case-file", [("Same", b"a", regular), ("same", b"b", regular)], "case-alias")
    reject("case-parent", [("A/x", b"a", regular), ("a/y", b"b", regular)], "case-alias")
    reject("file-parent", [("a", b"a", regular), ("a/x", b"b", regular)], "file/directory")
    reject("parent-file", [("a/x", b"a", regular), ("a", b"b", regular)], "file/directory")
    reject("duplicate-directory", [("a/", b"", directory), ("a/", b"", directory)], "duplicate")
    for name, mode in [("symlink", 0o120777), ("fifo", 0o10644), ("socket", 0o140644),
                       ("char-device", 0o20644), ("block-device", 0o60644)]:
        reject(name, [("unsafe", b"target", mode)], "links/special")
    reject("directory-data", [("a/", b"not empty", directory)], "nonempty directory")
    return {"schema": 1, "valid": valid, "invalid": bad}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    path = Path(__file__).with_name("extraction-fixtures.json")
    text = json.dumps(fixtures(), indent=2) + "\n"
    if args.check:
        if not path.exists() or path.read_text() != text:
            raise SystemExit("Extraction fixtures are stale")
        print("ZIP extraction fixtures are current")
    else:
        path.write_text(text)
        print(f"Wrote {path.name}")


if __name__ == "__main__":
    main()
