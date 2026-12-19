"""Capture one case's tree and screenshot through a single native connection."""

import argparse
import asyncio
import json
import sys
from pathlib import Path

from hylyre.drivers.hypium import HypiumDriver
from hylyre.image_io import image_mime, write_image
from hylyre.ui_dump_filter import DumpFilterSpec, apply_ui_dump_filter
from hylyre.ui_dump_hints import augment_ui_dump_payload


def report_error(part: str, error: Exception) -> None:
    message = " ".join(str(error).splitlines()) or type(error).__name__
    print(f"case facts {part} error: {message}", file=sys.stderr)


async def read_screen(device_sn: str | None):
    driver = HypiumDriver(device_sn=device_sn)
    tree = screenshot = None
    try:
        await driver.connect()
        try:
            tree = await driver.dump_ui()
        except Exception as error:
            report_error("tree", error)
        try:
            screenshot = await driver.screenshot()
        except Exception as error:
            report_error("screenshot", error)
    finally:
        await driver.close()
    return tree, screenshot


def capture(dump: Path, shot: Path, device_sn: str | None) -> int:
    # Publish only after the native connection closes, as the individual CLI commands do.
    try:
        tree, screenshot = asyncio.run(read_screen(device_sn))
    except Exception as error:
        report_error("tree", error)
        return 3

    # The caller admits each part independently: 1 is tree failure, 2 is screenshot failure.
    status = 0
    if tree is None:
        status |= 1
    else:
        try:
            if isinstance(tree, dict):
                tree = apply_ui_dump_filter(augment_ui_dump_payload(tree), DumpFilterSpec(full=False))
            dump.parent.mkdir(parents=True, exist_ok=True)
            dump.write_text(json.dumps(tree, indent=2, ensure_ascii=False), encoding="utf-8")
            print(dump.resolve())
        except Exception as error:
            report_error("tree", error)
            status |= 1

    if screenshot is None:
        status |= 2
    else:
        try:
            image_mime(screenshot)
            print(write_image(screenshot, shot))
        except Exception as error:
            report_error("screenshot", error)
            status |= 2
    return status


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dump-out", type=Path, required=True)
    parser.add_argument("--screenshot-out", type=Path, required=True)
    parser.add_argument("--device-sn")
    args = parser.parse_args(argv)
    return capture(args.dump_out, args.screenshot_out, args.device_sn)


if __name__ == "__main__":
    raise SystemExit(main())
